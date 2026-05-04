import { anthropic } from "@ai-sdk/anthropic";
import { openai } from "@ai-sdk/openai";
import type { LanguageModel, EmbeddingModel } from "ai";

// Single entry point for picking the chat model.
// LLM_PROVIDER=claude (default) | openai
// Embeddings always go through OpenAI (Anthropic doesn't ship an embeddings model),
// which is fine and keeps the embedding space stable across providers.

export function getChatModel(): LanguageModel {
  const provider = (process.env.LLM_PROVIDER || "claude").toLowerCase();
  if (provider === "openai") {
    const model = process.env.OPENAI_CHAT_MODEL || "gpt-4o";
    return openai(model, { structuredOutputs: false });
  }
  // default: claude
  const model = process.env.CLAUDE_MODEL || "claude-sonnet-4-5";
  return anthropic(model);
}

// A smaller/faster model for query rewriting and history summarization.
// Same provider as the main chat to avoid cross-provider env burden.
export function getUtilityModel(): LanguageModel {
  const provider = (process.env.LLM_PROVIDER || "claude").toLowerCase();
  if (provider === "openai") {
    return openai(process.env.OPENAI_UTILITY_MODEL || "gpt-4o-mini");
  }
  return anthropic(process.env.CLAUDE_UTILITY_MODEL || "claude-haiku-4-5-20251001");
}

export function getEmbeddingModel(): EmbeddingModel<string> {
  const model = process.env.OPENAI_EMBEDDING_MODEL || "text-embedding-3-small";
  return openai.embedding(model);
}

export const EMBEDDING_DIMS = 1536; // text-embedding-3-small default

// Judge model for eval — always Anthropic when available, OpenAI fallback otherwise.
// JUDGE_MODEL env var overrides the default.
export function getJudgeModel(): LanguageModel {
  const model = process.env.JUDGE_MODEL || "claude-opus-4-7";
  if (process.env.ANTHROPIC_API_KEY) {
    return anthropic(model);
  }
  return openai(process.env.OPENAI_UTILITY_MODEL || "gpt-4o-mini");
}
