import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { useAuth } from '../../contexts/AuthContext';
import type { FocusChatMessage, FocusConversation, FocusIssueDraft } from '../../types';
import { readAiNotice } from '../../lib/aiErrors';
import {
  EDIE_MAX_HISTORY_MESSAGES, EDIE_MAX_MESSAGE_CHARS, type EdieCaseContext, type EdiePage, type EdieSkillId,
} from '../../lib/ediePage';

interface UseEdieChatOptions {
  /** Conversations are reloaded whenever this changes (e.g. the case id). */
  scopeKey: string;
  /** Stored on each new conversation (`FocusConversation.caseId`). */
  caseId: string;
  load: () => Promise<FocusConversation[]>;
  save: (conversations: FocusConversation[]) => void;
  /** Case facts sent with every message (allowed fields only); undefined outside a case. */
  getCaseContext: () => EdieCaseContext | undefined;
  /** The page Edie is open on, which picks the user manual module Edie reads (undefined: none). */
  page: EdiePage | undefined;
}

export interface EdieChat {
  conversations: FocusConversation[];
  activeConv?: FocusConversation;
  activeConvId: string | null;
  setActiveConvId: (id: string) => void;
  chatInput: string;
  setChatInput: (value: string) => void;
  isSending: boolean;
  createConversation: () => void;
  /** Sends what's in the chat box. */
  sendMessage: () => Promise<void>;
  /**
   * Sends `text` straight away (Edie's suggestion and skill buttons), leaving the chat box alone.
   * `skill`: the fixed skill that sent it (EDIE_SKILL_PROMPTS), so the server's topic check knows.
   */
  sendText: (text: string, skill?: EdieSkillId) => Promise<void>;
  /** Stops the reply Edie is writing. What's already arrived is kept. */
  stopReply: () => void;
  filingIssueMessageId: string | null;
  confirmIssueDraft: (messageId: string) => Promise<void>;
  cancelIssueDraft: (messageId: string) => void;
  chatEndRef: React.RefObject<HTMLDivElement>;
  /**
   * Set once the server says Edie is switched off (503 `ai_disabled`, the AI_ENABLED / EDIE_ENABLED
   * kill switches): the message to show in place of the chat box. Null while Edie is available.
   * The browser can't know in advance, so it's only set after the first refused message. It
   * clears on its own after UNAVAILABLE_NOTICE_MS, when Edie answers again, when the chat moves to
   * another case or page, or via `dismissUnavailableNotice` (the notice's Try again button).
   */
  unavailableNotice: string | null;
  /** Brings the chat box back so the person can try again. */
  dismissUnavailableNotice: () => void;
}

/** How long the "Edie is switched off" notice replaces the chat box before it's offered again. */
export const UNAVAILABLE_NOTICE_MS = 2 * 60 * 1000;

/** Keeps only the fields the server sends, so nothing else in the event is stored with the chat. */
function pickDraft(d: FocusIssueDraft): FocusIssueDraft {
  return { title: d.title, body: d.body, signature: d.signature, expiresAt: d.expiresAt };
}

/**
 * Edie's chat: conversations, sending to `/api/focus-chat`, and the agentic
 * GitHub issue flow (GitHub issue #15). Shared by the case chat (Case
 * Details, stored per case in `repos.chat`) and the general chat on every
 * other page.
 *
 * A drafted issue is never filed automatically: only `confirmIssueDraft`
 * calls `/api/file-github-issue`, the one endpoint that posts the issue.
 */
export function useEdieChat({ scopeKey, caseId, load, save, getCaseContext, page }: UseEdieChatOptions): EdieChat {
  const { session } = useAuth();
  const [conversations, setConversations] = useState<FocusConversation[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [chatInput, setChatInput] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [filingIssueMessageId, setFilingIssueMessageId] = useState<string | null>(null);
  const [unavailableNotice, setUnavailableNotice] = useState<string | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  // The reply being written, so Stop (or leaving the page) can cancel it.
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);
  const dismissUnavailableNotice = useCallback(() => setUnavailableNotice(null), []);
  // The switch may be turned back on at any time, so the notice never stays for good.
  useEffect(() => {
    if (!unavailableNotice) return;
    const t = setTimeout(() => setUnavailableNotice(null), UNAVAILABLE_NOTICE_MS);
    return () => clearTimeout(t);
  }, [unavailableNotice]);
  useEffect(() => { setUnavailableNotice(null); }, [scopeKey]);

  // Callers pass fresh closures every render; read them through refs so the
  // handlers below don't go stale and don't need them as dependencies.
  const loadRef = useRef(load);
  const saveRef = useRef(save);
  const contextRef = useRef(getCaseContext);
  loadRef.current = load;
  saveRef.current = save;
  contextRef.current = getCaseContext;

  const activeConv = conversations.find(c => c.id === activeConvId);

  useEffect(() => {
    let cancelled = false;
    loadRef.current().then(convs => {
      if (cancelled) return;
      setConversations(convs);
      setActiveConvId(convs[0]?.id ?? null);
    }).catch(() => {
      if (!cancelled) { setConversations([]); setActiveConvId(null); }
    });
    return () => { cancelled = true; };
  }, [scopeKey]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeConv?.messages]);

  /** Applies `update` to the conversation list and persists the result. */
  const updateConvs = useCallback((update: (prev: FocusConversation[]) => FocusConversation[]) => {
    setConversations(prev => {
      const next = update(prev);
      saveRef.current(next);
      return next;
    });
  }, []);

  const appendMessage = useCallback((convId: string, message: FocusChatMessage) => {
    updateConvs(prev => prev.map(c => (c.id === convId ? { ...c, messages: [...c.messages, message] } : c)));
  }, [updateConvs]);

  const createConversation = useCallback(() => {
    const conv: FocusConversation = {
      id: uuidv4(),
      caseId,
      title: `Chat ${conversations.length + 1}`,
      messages: [],
      createdAt: new Date().toISOString(),
    };
    updateConvs(prev => [conv, ...prev]);
    setActiveConvId(conv.id);
  }, [caseId, conversations.length, updateConvs]);

  const authHeaders = useCallback((): Record<string, string> => ({
    'Content-Type': 'application/json',
    ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
  }), [session]);

  const send = useCallback(async (raw: string, fromInput: boolean, skill?: EdieSkillId) => {
    const text = raw.trim();
    // Over-long messages aren't sent: the chat box says so (EdiePanel) and keeps the text to edit.
    if (!text || isSending || text.length > EDIE_MAX_MESSAGE_CHARS) return;

    let convId = activeConvId;
    let history = conversations.find(c => c.id === convId)?.messages ?? [];
    if (!convId) {
      convId = uuidv4();
      const conv: FocusConversation = { id: convId, caseId, title: text.slice(0, 40), messages: [], createdAt: new Date().toISOString() };
      updateConvs(prev => [conv, ...prev]);
      setActiveConvId(convId);
      history = [];
    }

    const userMsg: FocusChatMessage = { id: uuidv4(), role: 'user', content: text, createdAt: new Date().toISOString() };
    const targetId = convId;
    updateConvs(prev => prev.map(c => {
      if (c.id !== targetId) return c;
      return { ...c, title: c.messages.length === 0 ? text.slice(0, 40) : c.title, messages: [...c.messages, userMsg] };
    }));
    if (fromInput) setChatInput('');
    setIsSending(true);
    const controller = new AbortController();
    abortRef.current = controller;

    const assistantId = uuidv4();
    const assistantCreatedAt = new Date().toISOString();
    let replyText = '';
    let issueDraft: FocusIssueDraft | null = null;
    let streamError: string | null = null;

    const buildAssistantMsg = (): FocusChatMessage =>
      issueDraft
        ? {
            id: assistantId,
            role: 'assistant',
            content: "I think this is worth tracking. Here's a drafted GitHub issue for you to review.",
            createdAt: assistantCreatedAt,
            kind: 'issue-draft',
            issueDraft,
          }
        : {
            id: assistantId,
            role: 'assistant',
            content: replyText,
            createdAt: assistantCreatedAt,
            kind: 'text',
          };

    // Adds Edie's reply bubble, or updates it as more arrives. Only the final version is saved,
    // not every chunk.
    const showReply = (persist: boolean) => {
      const msg = buildAssistantMsg();
      const apply = (prev: FocusConversation[]) => prev.map(c => {
        if (c.id !== targetId) return c;
        const exists = c.messages.some(m => m.id === assistantId);
        return {
          ...c,
          messages: exists ? c.messages.map(m => (m.id === assistantId ? msg : m)) : [...c.messages, msg],
        };
      });
      if (persist) updateConvs(apply);
      else setConversations(apply);
    };

    try {
      const historyMessages = [...history, userMsg];
      // Per-conversation cap on agent-filed issues (see api/focus-chat.ts).
      const issuesFiledInSession = historyMessages.filter(m => m.kind === 'issue-filed').length;
      const response = await fetch('/api/focus-chat', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          // Only the newest messages: the server ignores anything older anyway.
          messages: historyMessages.slice(-EDIE_MAX_HISTORY_MESSAGES).map(m => ({ role: m.role, content: m.content })),
          caseContext: contextRef.current(),
          page,
          issuesFiledInSession,
          // Only for a fixed skill's own text; the server checks the id and the text both match.
          ...(skill ? { skill } : {}),
        }),
        // Aborting also closes the connection, which tells the server to stop asking Gemini.
        signal: controller.signal,
      });
      if (!response.ok) {
        // 413 (message too long) and 400 carry a message written to be shown as-is. So do the AI
        // notices: busy (503 ai_busy) and a limit reached (429 ai_limit, "You've reached Edie's
        // hourly limit. Try again in 12 minutes."), shown as Edie's reply. Switched off (503
        // ai_disabled) also replaces the chat box with the notice.
        let shown: string | null;
        if (response.status === 413 || response.status === 400) {
          shown = await response.json().then(b => (typeof b?.error === 'string' ? b.error : null), () => null);
        } else {
          const notice = await readAiNotice(response);
          if (notice?.code === 'ai_disabled') setUnavailableNotice(notice.message);
          shown = notice?.message ?? null;
        }
        appendMessage(targetId, {
          id: uuidv4(),
          role: 'assistant',
          content: shown ?? 'Sorry, I could not generate a response. Please try again.',
          createdAt: new Date().toISOString(),
          kind: 'text',
        });
        return;
      }
      // Answered, so Edie is (back) on: a skill button can still send while the notice shows.
      setUnavailableNotice(null);

      const applyEvent = (event: any) => {
        if (event?.type === 'text' && typeof event.delta === 'string') {
          replyText += event.delta;
        } else if (event?.type === 'issue-draft' && event.draft) {
          issueDraft = pickDraft(event.draft);
        } else if (event?.type === 'error') {
          streamError = typeof event.error === 'string' && event.error ? event.error : 'Something went wrong.';
        }
        // Legacy one-shot reply ({ kind, reply | draft }), in case an older server answers.
        else if (event?.kind === 'issue-draft' && event.draft) {
          issueDraft = pickDraft(event.draft);
        } else if (event?.kind === 'text' && typeof event.reply === 'string') {
          replyText = event.reply;
        }
      };

      // /api/focus-chat streams newline-delimited JSON events (see the comment in that file).
      if (response.body && (response.headers.get('Content-Type') || '').includes('ndjson')) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (value) buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = done ? '' : lines.pop() ?? '';
          let changed = false;
          for (const line of lines) {
            if (!line.trim()) continue;
            try {
              applyEvent(JSON.parse(line));
              changed = true;
            } catch {
              // A malformed line is skipped rather than ending the reply.
            }
          }
          if (changed && (replyText || issueDraft)) showReply(false);
          if (done) break;
        }
      } else {
        applyEvent(await response.json());
      }

      if (streamError) {
        replyText = replyText
          ? `${replyText}\n\n_The reply was cut off: ${streamError}_`
          : streamError;
      }
      if (!replyText && !issueDraft) replyText = 'Sorry, I could not generate a response.';
      showReply(true);
    } catch {
      if (controller.signal.aborted) {
        // Stopped by the person: keep what had arrived and say it was stopped. A drafted issue
        // that already arrived stays as it is. The note also keeps the history alternating
        // user/assistant for the next message.
        if (!issueDraft) replyText = replyText ? `${replyText}\n\n_Stopped._` : '_Stopped._';
        showReply(true);
        return;
      }
      appendMessage(targetId, {
        id: uuidv4(),
        role: 'assistant',
        content: 'Connection error. Please check your internet connection and try again.',
        createdAt: new Date().toISOString(),
      });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setIsSending(false);
    }
  }, [isSending, activeConvId, conversations, caseId, page, updateConvs, appendMessage, authHeaders]);

  const sendMessage = useCallback(() => send(chatInput, true), [send, chatInput]);
  const sendText = useCallback((text: string, skill?: EdieSkillId) => send(text, false, skill), [send]);
  const stopReply = useCallback(() => abortRef.current?.abort(), []);

  const patchMessage = useCallback((convId: string, messageId: string, patch: Partial<FocusChatMessage>) => {
    updateConvs(prev => prev.map(c => (
      c.id !== convId ? c : { ...c, messages: c.messages.map(m => (m.id === messageId ? { ...m, ...patch } : m)) }
    )));
  }, [updateConvs]);

  const cancelIssueDraft = useCallback((messageId: string) => {
    if (activeConvId) patchMessage(activeConvId, messageId, { issueDraftResolved: 'cancelled' });
  }, [activeConvId, patchMessage]);

  const confirmIssueDraft = useCallback(async (messageId: string) => {
    const convId = activeConvId;
    const conv = conversations.find(c => c.id === convId);
    const message = conv?.messages.find(m => m.id === messageId);
    if (!convId || !message?.issueDraft || filingIssueMessageId) return;

    const issuesFiledInSession = conv!.messages.filter(m => m.kind === 'issue-filed').length;
    setFilingIssueMessageId(messageId);
    try {
      const response = await fetch('/api/file-github-issue', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ ...message.issueDraft, issuesFiledInSession }),
      });
      const data = await response.json();
      if (!response.ok) {
        patchMessage(convId, messageId, { issueDraftResolved: 'cancelled' });
        appendMessage(convId, {
          id: uuidv4(),
          role: 'assistant',
          content: data.error || 'Failed to file the GitHub issue. Please try again or file it manually.',
          createdAt: new Date().toISOString(),
          kind: 'text',
        });
        return;
      }
      patchMessage(convId, messageId, { issueDraftResolved: 'filed' });
      appendMessage(convId, {
        id: uuidv4(),
        role: 'assistant',
        content: `Done. Filed [#${data.number}](${data.url}).`,
        createdAt: new Date().toISOString(),
        kind: 'issue-filed',
        issueUrl: data.url,
        issueNumber: data.number,
      });
    } catch {
      patchMessage(convId, messageId, { issueDraftResolved: 'cancelled' });
    } finally {
      setFilingIssueMessageId(null);
    }
  }, [activeConvId, conversations, filingIssueMessageId, authHeaders, patchMessage, appendMessage]);

  return {
    conversations,
    activeConv,
    activeConvId,
    setActiveConvId,
    chatInput,
    setChatInput,
    isSending,
    createConversation,
    sendMessage,
    sendText,
    stopReply,
    filingIssueMessageId,
    confirmIssueDraft,
    cancelIssueDraft,
    chatEndRef,
    unavailableNotice,
    dismissUnavailableNotice,
  };
}
