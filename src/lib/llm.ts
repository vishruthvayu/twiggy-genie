import type { LanguageModel } from "ai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createGroq } from "@ai-sdk/groq";
import { createGoogleGenerativeAI } from "@ai-sdk/google";

export type LlmProvider = "groq" | "openrouter" | "gemini";

export type LlmCandidate = { provider: LlmProvider; model: string };

export const LLM_PROVIDERS: readonly LlmProvider[] = ["groq", "openrouter", "gemini"];

/** OpenAI-compatible base URLs for each supported provider. */
export const LLM_BASE_URLS: Record<Exclude<LlmProvider, "gemini">, string> = {
  groq: "https://api.groq.com/openai/v1",
  openrouter: "https://openrouter.ai/api/v1",
};

/** Default model per provider (only used when LLM_MODEL is not set). */
export const LLM_DEFAULT_MODELS: Record<LlmProvider, string> = {
  groq: "openai/gpt-oss-120b",
  openrouter: "openai/gpt-oss-20b:free",
  gemini: "gemini-3.5-flash-lite",
};

const LLM_KEY_ENV: Record<LlmProvider, string> = {
  groq: "GROQ_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  gemini: "GEMINI_API_KEY",
};

function isProvider(value: string): value is LlmProvider {
  return (LLM_PROVIDERS as readonly string[]).includes(value);
}

export function normalizeProvider(raw?: string): LlmProvider {
  const provider = (raw ?? "groq").trim().toLowerCase() || "groq";
  if (!isProvider(provider)) throw new Error(`Unsupported LLM_PROVIDER=${raw} (expected groq | openrouter | gemini)`);
  return provider;
}

export function getProviderKey(provider: LlmProvider): string | undefined {
  const key = process.env[LLM_KEY_ENV[provider]]?.trim();
  return key || undefined;
}

/**
 * Parse an entry like `groq:openai/gpt-oss-120b` or a plain model id inheriting
 * the default provider. Model ids containing `:` (e.g. OpenRouter `:free`)
 * are treated as plain ids unless the prefix is a known provider.
 */
export function parseLlmCandidate(entry: string | undefined, defaultProvider: LlmProvider): LlmCandidate | null {
  const raw = entry?.trim();
  if (!raw) return null;
  const colon = raw.indexOf(":");
  if (colon > 0) {
    const prefix = raw.slice(0, colon).trim().toLowerCase();
    const rest = raw.slice(colon + 1).trim();
    if (isProvider(prefix) && rest) return { provider: prefix, model: rest };
  }
  return { provider: defaultProvider, model: raw };
}

export function candidateLabel(candidate: LlmCandidate): string {
  return `${candidate.provider}:${candidate.model}`;
}

/** Primary candidate from LLM_PROVIDER / LLM_MODEL without requiring an API key. */
export function primaryLlmCandidate(): LlmCandidate {
  const provider = normalizeProvider(process.env.LLM_PROVIDER);
  const parsed = parseLlmCandidate(process.env.LLM_MODEL, provider);
  return parsed ?? { provider, model: LLM_DEFAULT_MODELS[provider] };
}

/**
 * Build the ordered model candidate list: primary, then any extra overrides,
 * then comma-separated LLM_MODEL_FALLBACK entries. Duplicates are dropped and
 * candidates whose provider API key is missing are skipped. Throws if no
 * candidate has an API key configured.
 */
export function resolveLlmCandidates(extra: Array<string | undefined> = []): LlmCandidate[] {
  const defaultProvider = normalizeProvider(process.env.LLM_PROVIDER);
  const primary = primaryLlmCandidate();
  const extras = extra.map((e) => parseLlmCandidate(e, defaultProvider)).filter((c): c is LlmCandidate => c !== null);
  const fallbacks = (process.env.LLM_MODEL_FALLBACK ?? "")
    .split(",")
    .map((e) => parseLlmCandidate(e, defaultProvider))
    .filter((c): c is LlmCandidate => c !== null);

  const seen = new Set<string>();
  const unique: LlmCandidate[] = [];
  for (const c of [primary, ...extras, ...fallbacks]) {
    const key = candidateLabel(c);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(c);
  }

  const withKey = unique.filter((c) => getProviderKey(c.provider));
  if (withKey.length === 0) {
    const missing = [...new Set(unique.map((c) => LLM_KEY_ENV[c.provider]))].join(", ");
    throw new Error(`Missing API key for LLM_PROVIDER=${defaultProvider}${missing ? ` (checked ${missing})` : ""}`);
  }
  return withKey;
}

/** Instantiate an AI SDK model for a candidate using its provider's key and base URL. */
export function createModel(candidate: LlmCandidate): LanguageModel {
  const apiKey = getProviderKey(candidate.provider);
  if (!apiKey) throw new Error(`Missing API key for LLM_PROVIDER=${candidate.provider}`);
  if (candidate.provider === "groq") {
    const groq = createGroq({ apiKey });
    return groq(candidate.model);
  }
  if (candidate.provider === "gemini") {
    const google = createGoogleGenerativeAI({ apiKey });
    return google(candidate.model);
  }
  const compat = createOpenAICompatible({
    name: candidate.provider,
    baseURL: LLM_BASE_URLS[candidate.provider],
    apiKey,
    includeUsage: true,
  });
  return compat.chatModel(candidate.model);
}
