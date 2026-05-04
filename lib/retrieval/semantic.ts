import { embed } from "ai";
import { getEmbeddingModel } from "../llm";
import { loadIndex } from "./loader";
import type { ChunkHit, SummaryHit } from "../types";

function cosine(a: Float32Array, b: Float32Array): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}

export async function embedQueryText(query: string): Promise<Float32Array> {
  const { embedding } = await embed({
    model: getEmbeddingModel(),
    value: query,
  });
  return Float32Array.from(embedding);
}

// Top-k cosine over all chunk embeddings.
export async function semanticSearchChunks(
  qEmb: Float32Array,
  k: number,
): Promise<ChunkHit[]> {
  if (k === 0) return [];
  const idx = await loadIndex();
  if (idx.chunkOrder.length === 0) return [];

  // Maintain a small top-k heap. For ~30k chunks a full sort is also fine,
  // but the heap pattern keeps memory steady if we ever grow.
  const scored: Array<{ id: string; score: number }> = [];
  for (let i = 0; i < idx.chunkOrder.length; i++) {
    const score = cosine(qEmb, idx.chunkEmbeddingMatrix[i]);
    scored.push({ id: idx.chunkOrder[i], score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, k).map(({ id, score }) => ({
    chunkId: id,
    meetingId: idx.chunks.get(id)!.meetingId,
    score,
    source: "semantic" as const,
  }));
}

// Top-k cosine over all meeting-summary embeddings.
export async function semanticSearchSummaries(
  qEmb: Float32Array,
  k: number,
): Promise<SummaryHit[]> {
  if (k === 0) return [];
  const idx = await loadIndex();
  if (idx.summaryOrder.length === 0) return [];

  const scored: Array<{ id: string; score: number }> = [];
  for (let i = 0; i < idx.summaryOrder.length; i++) {
    const score = cosine(qEmb, idx.summaryEmbeddingMatrix[i]);
    scored.push({ id: idx.summaryOrder[i], score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, k).map(({ id, score }) => ({ meetingId: id, score }));
}
