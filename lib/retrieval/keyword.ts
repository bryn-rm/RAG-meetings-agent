import { bm25Search } from "./bm25";
import { loadIndex } from "./loader";
import type { ChunkHit } from "../types";

export async function keywordSearchChunks(
  query: string,
  k: number,
): Promise<ChunkHit[]> {
  const idx = await loadIndex();
  const hits = bm25Search(idx.bm25Chunks, query, k);
  const out: ChunkHit[] = [];
  for (const h of hits) {
    const chunk = idx.chunks.get(h.id);
    if (!chunk) continue;
    out.push({
      chunkId: h.id,
      meetingId: chunk.meetingId,
      score: h.score,
      source: "keyword",
    });
  }
  return out;
}
