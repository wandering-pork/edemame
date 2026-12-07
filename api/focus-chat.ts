import type { IncomingMessage, ServerResponse } from "http";
import { getUserManualContext } from "./_lib/userManual";
import { searchGithubIssues } from "./_lib/github";
import { verifySupabaseUser } from "./_lib/auth";
import {
  AI_BUSY_MESSAGE, AiStreamTimeout, aiDeadline, aiFailure, isAiConfigured, stream, trackAiCall,
  type AiCallTracker, type AiMessage, type AiPart, type AiTool, type AiToolCall,
} from "./_lib/ai";
import { MAX_ISSUES_PER_SESSION, buildContextBlock, buildSystemPrompt, withContextBlock } from "./_lib/focusChatPrompt";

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

// Safety valve on the search -> draft function-calling loop so a confused
// model can't spin forever burning AI calls on one chat turn.
const MAX_TOOL_TURNS = 4;

// ---------------------------------------------------------------------------
// Function-calling tool declarations. The model decides for itself (per the
// system prompt) when a chat turn looks like a defect or feature request rather
// than a normal product question, and calls these tools accordingly. The
// backend executes them; `draft_github_issue` never results in an actual GitHub
// write here — filing only happens from the separate, user-confirmed
// api/file-github-issue.ts endpoint.
// ---------------------------------------------------------------------------
const tools: AiTool[] = [
  {
    name: "search_github_issues",
    description:
      "Search existing GitHub issues in this project's repo for a possible duplicate of the defect or feature request the user just described. Call this BEFORE drafting a new issue, using a few keywords from the user's description.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Short keyword search query describing the defect or feature (e.g. 'passport scanner crash upload').",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "draft_github_issue",
    description:
      "Draft a new GitHub issue for a defect or feature request that was NOT found by search_github_issues. This does not file the issue — it only prepares a draft for the user to review and confirm.",
    parameters: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "Issue title, formatted as 'Potential defect: [summary]' or 'New feature request: [summary]'.",
        },
        body: {
          type: "string",
          description: "Issue body in markdown: what the user described, why it looks like a defect/feature gap against the User Manual, and any relevant case-context details (no client-identifying details).",
        },
      },
      required: ["title", "body"],
    },
  },
];

/** Thrown when the AI call didn't succeed, carrying its status so the handler can answer properly. */
class AiCallError extends Error {
  constructor(public status: number) {
    super(`AI request failed (${status})`);
  }
}

/**
 * Starts one streamed turn. The AI layer records it on the ledger tracker (success or not).
 * Throws AiCallError if no model would answer.
 */
async function startTurn(
  systemPrompt: string, messages: AiMessage[], deadline: number, signal: AbortSignal, aiCall: AiCallTracker,
) {
  const turn = await stream({
    feature: "edie",
    system: systemPrompt,
    messages,
    tools,
    // Gemini counts thinking tokens against this cap, so it's set high enough that a long think
    // can't leave the visible reply cut short or empty.
    maxOutputTokens: 8192,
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

  const { messages, caseContext, issuesFiledInSession } = req.body;

  if (!messages || !Array.isArray(messages)) {
    return res.status(400).json({ error: "Missing messages array" });
  }

  if (!isAiConfigured("edie")) {
    return res.status(500).json({ error: "API key not configured" });
  }

  const filedCount = typeof issuesFiledInSession === "number" ? issuesFiledInSession : 0;
  const userManualContext = getUserManualContext();
  // Identical for every user, case and turn, so the provider can reuse it as a cached prefix. The parts
  // that vary (open case, remaining issue slots) go in a <context> block at the start of the
  // conversation instead.
  const systemPrompt = buildSystemPrompt(userManualContext);

  // Chat history as AI-layer messages, with the context block ahead of it.
  const history: AiMessage[] = messages.map((m: { role: string; content: string }) => ({
    role: m.role === "assistant" ? "assistant" : "user",
    parts: [{ type: "text", text: m.content }],
  }));
  const conversation: AiMessage[] = withContextBlock(
    history, buildContextBlock(caseContext, filedCount), (text): AiPart => ({ type: "text", text }),
  );

  // One deadline across every turn of the tool loop below, so a slow multi-step reply still
  // finishes well inside Vercel's function limit instead of being killed mid-way.
  const deadline = aiDeadline();
  const requestStart = performance.now();

  // One `ai_call` ledger event for the whole request (U.3): every tool-loop turn's usage summed,
  // `metadata.turns` = AI calls made. Written after the stream is done but before the response
  // ends (Vercel may freeze the function once it has), and on Stop/abort/failure too, with whatever
  // usage had been reported. The request carries no caseId (only free-text case context), so none
  // is logged.
  const aiCall = trackAiCall(auth.userId, "edie", { includeTurns: true });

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

  let turn = 0;
  try {
    let draft: { title: string; body: string } | null = null;

    while (turn < MAX_TOOL_TURNS) {
      turn++;
      const turnStart = performance.now();
      if (clientGone.signal.aborted) break;
      const reply = await startTurn(systemPrompt, conversation, deadline, clientGone.signal, aiCall);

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
        } else {
          draft = { title: args.title, body: args.body };
        }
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
        conversation.push({
          role: "tool",
          parts: [{ type: "tool_result", name, result: { results } }],
        });
        continue;
      }

      // Unknown/unsupported function call — stop the loop gracefully.
      break;
    }

    if (clientGone.signal.aborted) {
      console.log(`[focus-chat] stopped by the user after ${msSince(requestStart)}ms (turn ${turn})`);
      await aiCall.finish(false, { aborted: true });
      return;
    }
    // Started now so the write overlaps the last events; awaited before res.end().
    const logged = aiCall.finish(true);
    if (draft) {
      send({ type: "issue-draft", draft });
    } else if (!sentText) {
      sendText("Sorry, I couldn't generate a response.");
    }
    send({ type: "done" });
    console.log(`[focus-chat] request total ${msSince(requestStart)}ms over ${turn} turn(s)`);
    await logged;
    res.end();
  } catch (error) {
    if (clientGone.signal.aborted) {
      console.log(`[focus-chat] stopped by the user after ${msSince(requestStart)}ms (turn ${turn})`);
      await aiCall.finish(false, { aborted: true });
      return;
    }
    // If the success path already started its write (a send failing after that), this returns it.
    const logged = aiCall.finish(false);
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
