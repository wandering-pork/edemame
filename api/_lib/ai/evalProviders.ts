// Opt-in registration of the evaluation-only provider adapters (Usage tracking U.8).
//
// Production never calls this: no api/ endpoint imports this file (or ./anthropic / ./openai), so on
// Vercel only Gemini is registered and AI_MODEL_<FEATURE>=claude-... or gpt-... fails closed with an
// AiConfigError, exactly as in U.7. The model quality test (scripts/ai-eval/run.ts) calls
// `registerEvalProviders()`, which registers only the providers named in AI_EVAL_PROVIDERS
// (comma-separated: "anthropic", "openai"), a variable that belongs in a developer's local
// src/.env.local for an eval run and never in the Vercel project. As a second guard it refuses to
// register anything when running on Vercel (VERCEL is set there).
//
// No client data may be sent to these providers until the lawyer answers Legal 2: anonymised
// fixtures only (scripts/ai-eval/fixtures/).
import { anthropicProvider } from './anthropic';
import { registerAiProvider } from './index';
import { openAiProvider } from './openai';
import type { AiProvider } from './types';

export const EVAL_PROVIDERS: Readonly<Record<string, AiProvider>> = {
  anthropic: anthropicProvider,
  openai: openAiProvider,
};

/**
 * Registers the providers AI_EVAL_PROVIDERS names and returns their ids. Unknown names throw, so a
 * typo doesn't silently leave a provider off. Returns [] (registers nothing) on Vercel.
 */
export function registerEvalProviders(env: NodeJS.ProcessEnv = process.env): string[] {
  const names = (env.AI_EVAL_PROVIDERS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (names.length === 0) return [];
  if (env.VERCEL) {
    console.error('AI_EVAL_PROVIDERS is ignored on Vercel: the eval adapters are for local runs only.');
    return [];
  }
  for (const name of names) {
    if (!EVAL_PROVIDERS[name]) {
      throw new Error(`AI_EVAL_PROVIDERS: unknown provider "${name}" (known: ${Object.keys(EVAL_PROVIDERS).join(', ')})`);
    }
  }
  for (const name of names) registerAiProvider(EVAL_PROVIDERS[name]);
  return names;
}
