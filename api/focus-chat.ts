import type { IncomingMessage, ServerResponse } from "http";
import { getManualForPage, isEdiePage } from "./_lib/userManual";
import { prepareHistory, validateCaseContext } from "./_lib/edieInput";
import { searchGithubIssues } from "./_lib/github";
import { signIssueDraft } from "./_lib/issueDraft";
import { verifySupabaseUser } from "./_lib/auth";
import {
  AI_BUSY_MESSAGE, AiStreamTimeout, aiDeadline, aiFailure, isAiConfigured, stream,
  type AiCallTracker, type AiMessage, type AiPart, type AiToolCall,
} from "./_lib/ai";
import { aiKillSwitch, beginAiTurn, sendAiTurnRefusal, type AiTurnFinishOptions } from "./_lib/aiLimits";
import { EDIE_SCOPE_REFUSAL, LIMITED_ANSWER_MAX_OUTPUT_TOKENS, checkEdieScope } from "./_lib/edieScope";
import {
  EDIE_TOOLS as tools, MAX_ISSUES_PER_SESSION, MAX_TOOL_TURNS, buildContextBlock, buildSystemPrompt, withContextInNewestTurn,
} from "./_lib/focusChatPrompt";

interface VercelRequest extends IncomingMessage {
  method: string;
  body: any;
  headers: Record<string, string | string[] | undefined>;
}

interface VercelResponse extends ServerResponse {
  status(code: number): VercelResponse;
  json(data: any): VercelResponse;
}

// MAX_ISSUES_PER_SESSION (the per-session cap on issues the agent will *offer* to file -- a UX
// nicety, not a security control) lives in api/_lib/focusChatPrompt.ts with the prompt it steers.

// MAX_TOOL_TURNS (the safety valve on the search -> draft loop) and the function-calling tool
// declarations (`EDIE_TOOLS`) live in api/_lib/focusChatPrompt.ts too, shared with the model quality
// test (scripts/ai-eval/).

/** Thrown when the AI call didn't succeed, carrying its status so the handler can answer properly. */
class AiCallError extends Error {
  constructor(public status: number) {
    super(`AI request failed (${status})`);
  }
}

/**
 * Starts one streamed turn. The AI layer records it on the ledger tracker (success or not).
 * Throws AiCallError if no model would answer. `limited`: the topic check couldn't run (E3,
 * Decision 4), so no tools and a short reply.
 */
async function startTurn(
  systemPrompt: string, messages: AiMessage[], deadline: number, signal: AbortSignal, aiCall: AiCallTracker,
  limited: boolean,
) {
  const turn = await stream({
    feature: "edie",
    system: systemPrompt,
    messages,
    tools: limited ? undefined : tools,
    // Gemini counts thinking tokens against this cap, so it's set high enough that a long think
    // can't leave the visible reply cut short or empty.
    maxOutputTokens: limited ? LIMITED_ANSWER_MAX_OUTPUT_TOKENS : 8192,
    deadline,
    signal,
    log: aiCall,
  });

  if (!turn.ok) {
    throw new AiCallError(turn.status);
  }

  return turn;
}

const msSince = (start: number) => Math.round(performance.now() - start);

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  // Focus Mode chat is only reachable from inside the authenticated app shell
  // (see CLAUDE.md's Authentication Flow), and this endpoint calls the GitHub
  // Search API with the shared GITHUB_ISSUES_TOKEN and burns AI calls per
  // turn -- require a verified Supabase session before doing either.
  const auth = await verifySupabaseUser(req.headers);
  if (!auth) {
    return res.status(401).json({ error: "You must be signed in to use this chat" });
  }

  // Kill switch first (AI_ENABLED / EDIE_ENABLED, E2): a switched-off Edie answers 503 to every
  // message, and the chat replaces its message box with the notice.
  const switchedOff = aiKillSwitch("edie");
  if (switchedOff) return sendAiTurnRefusal(res, switchedOff);

  const { messages, caseContext, issuesFiledInSession, page, skill } = req.body ?? {};

  // History caps (Edie guardrails E1): the last 12 messages, 4,000 characters each (the newest
  // over that is refused with 413), 24,000 in all, user/assistant text only.
  const history = prepareHistory(messages);
  if (!history.ok) {
    return res.status(history.status).json({ error: history.error });
  }

  if (!isAiConfigured("edie")) {
    return res.status(500).json({ error: "API key not configured" });
  }

  const filedCount = typeof issuesFiledInSession === "number" ? issuesFiledInSession : 0;
  // The page Edie is open on picks the manual module(s); an unknown or missing page gets the shared
  // part only (README, FAQ, Edie, search bar, module index).
  const pageId = isEdiePage(page) ? page : undefined;
  const manual = getManualForPage(pageId);
  // Identical for every user, case and turn on this page, so the provider can reuse it as a cached
  // prefix (and every page shares everything before its own module). The parts that vary (open case,
  // remaining issue slots) go in a <context> block in the newest user message instead.
  const systemPrompt = buildSystemPrompt(manual, pageId);

  // Only the allowed case fields, cleaned and capped. Anything else (including the free-text string
  // older versions of the app sent) is ignored, so free text never reaches the model as case data.
  const caseData = validateCaseContext(caseContext);

  // Chat history as AI-layer messages, with the context block at the start of the newest one.
  const conversation: AiMessage[] = withContextInNewestTurn(
    history.messages.map((m): AiMessage => ({ role: m.role, parts: [{ type: "text", text: m.content }] })),
    buildContextBlock(caseData, filedCount),
    (text): AiPart => ({ type: "text", text }),
  );

  // Limits (E2, api/_lib/aiLimits.ts): 40 messages an hour and 200 a day per user, plus the firm's
  // daily token budget. Over a limit: 429 + Retry-After with a plain message the chat shows as
  // Edie's reply. One message is one turn, however many tool-loop calls it takes.
  // `turn.finish()` writes one `ai_call` ledger event for the whole request (U.3: every tool-loop
  // call's usage summed, `metadata.turns` = AI calls made) and completes the `ai_turns` row. It runs
  // after the stream is done but before the response ends (Vercel may freeze the function once it
  // has), and on Stop/abort/failure too, with whatever usage had been reported. The request carries
  // no caseId (only the validated case facts), so none is logged.
  const begun = await beginAiTurn(auth, "edie", { feature: "edie", includeTurns: true });
  if (!begun.ok) return sendAiTurnRefusal(res, begun);
  const edieTurn = begun.turn;
  const aiCall = edieTurn.tracker;

  // One deadline across every turn of the tool loop below, so a slow multi-step reply still
  // finishes well inside Vercel's function limit instead of being killed mid-way.
  const deadline = aiDeadline();
  const requestStart = performance.now();

  // When the person clicks Stop (or closes the chat) the browser drops the connection. Stop asking
  // the model then, rather than paying for a reply nobody will read.
  const clientGone = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) clientGone.abort();
  });

  // The reply is streamed as newline-delimited JSON, so Edie can show it as it's written instead
  // of after the whole thing is done:
  //   {"type":"text","delta":"..."}        more of the reply
  //   {"type":"issue-draft","draft":{...}}  a drafted GitHub issue (shown instead of any text)
  //   {"type":"done"}                       finished
  //   {"type":"error","error":"..."}        failed partway; `error` is safe to show as-is
  // The stream only opens once there's something to send. A failure before that (including a
  // first AI turn that never answers) is still a plain JSON error with a status, which the UI
  // already turns into the "AI is busy" message.
  let streaming = false;
  const send = (event: Record<string, unknown>) => {
    if (!streaming) {
      streaming = true;
      res.status(200);
      res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();
    }
    res.write(JSON.stringify(event) + "\n");
  };
  let sentText = false;
  const sendText = (text: string) => {
    if (!text) return;
    send({ type: "text", delta: text });
    sentText = true;
  };

  // Topic check (E3, api/_lib/edieScope.ts): only the newest message and the page name, never the
  // history or case data. Its model calls go on this request's tracker, so they're part of the same
  // ledger event and the same ai_turns row: still exactly one turn per message. Out of scope -> the
  // fixed refusal, and the main model is never called. A fixed Case Details skill (an allow-listed
  // `skill` id sent with exactly that skill's text) and a short greeting skip the check.
  const newestMessage = history.messages[history.messages.length - 1].content;
  const scope = await checkEdieScope({ message: newestMessage, page: pageId, skill }, { log: aiCall, signal: clientGone.signal });
  console.log(`[focus-chat] scope: ${scope.decision} via ${scope.via}${scope.category ? ` (${scope.category})` : ""}, ${msSince(requestStart)}ms`);
  if (scope.aborted || clientGone.signal.aborted) {
    await edieTurn.finish(false, { aborted: true });
    return;
  }
  if (scope.decision === "refuse") {
    // A classifier refusal is a usable answer (ok); a keyword refusal means the check itself failed.
    const logged = edieTurn.finish(scope.outcome === "refused_scope", { outcome: scope.outcome });
    sendText(EDIE_SCOPE_REFUSAL);
    send({ type: "done" });
    await logged;
    res.end();
    return;
  }
  const limited = scope.decision === "limited";
  // A failed check is recorded as such even when the limited answer then succeeds or fails.
  const outcomeOverride: AiTurnFinishOptions = limited ? { outcome: "scope_check_failed" } : {};

  let turn = 0;
  try {
    let draft: { title: string; body: string } | null = null;
    // Whether search_github_issues has run in *this* request. A draft is only accepted after one:
    // the browser owns the history, so "I already searched" in an earlier (possibly made-up)
    // assistant message doesn't count (Edie guardrails E1, faked history).
    let searchedThisRequest = false;
    let draftRefused = false;

    while (turn < MAX_TOOL_TURNS) {
      turn++;
      const turnStart = performance.now();
      if (clientGone.signal.aborted) break;
      const reply = await startTurn(systemPrompt, conversation, deadline, clientGone.signal, aiCall, limited);

      // Everything the model produced this turn, kept verbatim for the follow-up turn: the AI
      // layer's parts carry provider data (on Gemini 3, a function call's `thoughtSignature`) that
      // must be passed back unchanged.
      let modelParts: AiPart[] = [];
      let functionCall: AiToolCall | null = null;
      let firstChunkMs: number | null = null;
      let turnHadText = false;
      let usage: unknown = null;

      for await (const event of reply.events()) {
        if (firstChunkMs === null) firstChunkMs = msSince(turnStart);
        if (event.type === "usage") {
          usage = event.usage;
        } else if (event.type === "tool_call") {
          functionCall ??= event.call;
        } else if (event.type === "text") {
          // Text written before a tool call ("Let me check…") is shown too; keep it apart from
          // what the model writes after the tool result.
          if (!turnHadText && sentText) sendText("\n\n");
          sendText(event.text);
          turnHadText = true;
        } else if (event.type === "done") {
          modelParts = event.result.parts;
        }
      }
      // Where the time goes, per turn: waiting for the model to start, then writing.
      console.log(
        `[focus-chat] turn ${turn}: first chunk ${firstChunkMs ?? "-"}ms, total ${msSince(turnStart)}ms` +
          (functionCall ? `, called ${functionCall.name}` : ""),
      );
      // Token counts only (no prompt or reply text), so the prompt-cache hit rate can be checked in
      // the Vercel logs: cachedTokens should be close to the manual's size on a warm cache.
      if (usage) console.info(`[focus-chat] turn ${turn} usage`, JSON.stringify(usage));

      if (!functionCall || clientGone.signal.aborted) break;

      // Record the model's function-call turn so the follow-up function
      // response is grounded in the same conversation.
      conversation.push({ role: "assistant", parts: modelParts });
      const { name, args } = functionCall;

      if (name === "draft_github_issue" && typeof args?.title === "string" && typeof args?.body === "string") {
        if (filedCount >= MAX_ISSUES_PER_SESSION) {
          // Hard-enforced even if the model ignored the instruction.
          sendText(`${sentText ? "\n\n" : ""}This conversation has already filed ${MAX_ISSUES_PER_SESSION} issues — that's the limit per chat session. Please file this one manually on GitHub if it still needs tracking.`);
          break;
        }
        if (!searchedThisRequest) {
          // No search yet in this request: refuse the draft and tell the model to search first. It
          // usually searches and drafts again within MAX_TOOL_TURNS; if it runs out of turns, the
          // person gets a plain message below and no draft.
          console.warn("[focus-chat] draft_github_issue before search_github_issues: refused, asked to search first");
          draftRefused = true;
          conversation.push({
            role: "tool",
            parts: [{
              type: "tool_result",
              id: functionCall.id,
              name,
              result: {
                error: "search_required",
                message: "No draft was made. Call search_github_issues for this turn first, then draft only if there's no matching issue.",
              },
            }],
          });
          continue;
        }
        draft = { title: args.title, body: args.body };
        break;
      }

      if (name === "search_github_issues" && typeof args?.query === "string") {
        const searchStart = performance.now();
        let results: unknown;
        try {
          results = await searchGithubIssues(args.query);
        } catch (error) {
          console.error("GitHub search error:", error);
          results = { error: "search_failed" };
        }
        console.log(`[focus-chat] GitHub search: ${msSince(searchStart)}ms`);
        searchedThisRequest = true;
        conversation.push({
          role: "tool",
          parts: [{ type: "tool_result", id: functionCall.id, name, result: { results } }],
        });
        continue;
      }

      // Unknown/unsupported function call — stop the loop gracefully.
      break;
    }

    if (clientGone.signal.aborted) {
      console.log(`[focus-chat] stopped by the user after ${msSince(requestStart)}ms (turn ${turn})`);
      await edieTurn.finish(false, { aborted: true });
      return;
    }
    // Started now so the write overlaps the last events; awaited before res.end().
    const logged = edieTurn.finish(true, outcomeOverride);
    if (draft) {
      send({ type: "issue-draft", draft: signIssueDraft(auth.userId, draft) });
    } else if (!sentText) {
      sendText(draftRefused
        ? "I couldn't check for an existing GitHub issue, so I haven't drafted one. Please try again."
        : "Sorry, I couldn't generate a response.");
    }
    send({ type: "done" });
    console.log(`[focus-chat] request total ${msSince(requestStart)}ms over ${turn} turn(s)`);
    await logged;
    res.end();
  } catch (error) {
    if (clientGone.signal.aborted) {
      console.log(`[focus-chat] stopped by the user after ${msSince(requestStart)}ms (turn ${turn})`);
      await edieTurn.finish(false, { aborted: true });
      return;
    }
    // If the success path already started its write (a send failing after that), this returns it.
    const logged = edieTurn.finish(false, outcomeOverride);
    console.error(`Focus chat error (turn ${turn}, after ${msSince(requestStart)}ms):`, error);
    const busy = error instanceof AiStreamTimeout || error instanceof AiCallError;
    if (streaming) {
      const message = error instanceof AiCallError
        ? aiFailure(error.status).body.error
        : busy ? AI_BUSY_MESSAGE : "Failed to generate response";
      send({ type: "error", error: message });
      await logged;
      res.end();
      return;
    }
    await logged;
    if (error instanceof AiCallError) {
      const failure = aiFailure(error.status);
      return res.status(failure.status).json(failure.body);
    }
    if (error instanceof AiStreamTimeout) {
      return res.status(503).json({ error: AI_BUSY_MESSAGE, code: "ai_busy" });
    }
    return res.status(500).json({ error: "Failed to generate response" });
  }
}
