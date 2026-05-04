import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { Chunk, MeetingSummary } from "../types";
import { type BM25Index, deserializeBM25 } from "./bm25";
import { decodeEmbedding } from "./quantize";

const PROCESSED_DIR = join(process.cwd(), "data", "processed");

export type LoadedIndex = {
  chunks: Map<string, Chunk>;
  chunkEmbeddings: Map<string, Float32Array>;
  chunkOrder: string[];
  chunkEmbeddingMatrix: Float32Array[];
  summaries: Map<string, MeetingSummary>;
  summaryEmbeddings: Map<string, Float32Array>;
  summaryOrder: string[];
  summaryEmbeddingMatrix: Float32Array[];
  bm25Chunks: BM25Index;
};

// We cache the loaded index per serverless instance. The first request
// pays the load cost; subsequent requests are instant. We also cache the
// in-flight Promise so concurrent first requests do not duplicate fetches.
let _cache: LoadedIndex | null = null;
let _loadPromise: Promise<LoadedIndex> | null = null;

async function loadText(filename: string): Promise<string> {
  const blobBase = process.env.BLOB_BASE_URL;
  if (blobBase) {
    const url = `${blobBase.replace(/\/$/, "")}/${filename}`;
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(
        `Failed to fetch ${filename} from Blob: ${res.status} ${res.statusText}`,
      );
    }
    return res.text();
  }

  const path = join(PROCESSED_DIR, filename);
  if (!existsSync(path)) {
    throw new Error(
      `${filename} not found at ${path}, and BLOB_BASE_URL is not set. ` +
        "Either run `npm run ingest` and `npm run summarize` locally, or set BLOB_BASE_URL.",
    );
  }
  return readFileSync(path, "utf8");
}

function parseJsonl<T>(text: string): T[] {
  return text
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as T);
}

async function buildIndex(): Promise<LoadedIndex> {
  const [chunksText, chunkEmbText, sumText, sumEmbText, bm25Text] =
    await Promise.all([
      loadText("chunks.jsonl"),
      loadText("chunk_embeddings.jsonl"),
      loadText("meeting_summaries.jsonl"),
      loadText("summary_embeddings.jsonl"),
      loadText("bm25_chunks.json"),
    ]);

  type RawChunkEmb = { chunkId: string; emb: string };
  type RawSumEmb = { meetingId: string; emb: string };

  const chunkArr = parseJsonl<Chunk>(chunksText);
  const chunkEmbArr = parseJsonl<RawChunkEmb>(chunkEmbText);
  const sumArr = parseJsonl<MeetingSummary>(sumText);
  const sumEmbArr = parseJsonl<RawSumEmb>(sumEmbText);

  const chunks = new Map(chunkArr.map((c) => [c.chunkId, c]));
  const chunkEmbeddings = new Map(
    chunkEmbArr.map((e) => [e.chunkId, decodeEmbedding(e.emb)]),
  );
  const chunkOrder = chunkArr.map((c) => c.chunkId);
  const chunkEmbeddingMatrix = chunkOrder.map(
    (id) => chunkEmbeddings.get(id) || new Float32Array(0),
  );
  const missingChunkEmbs = chunkOrder.filter((id) => !chunkEmbeddings.has(id)).length;
  if (missingChunkEmbs > 0) {
    console.warn(`[loader] ${missingChunkEmbs} chunk(s) have no embedding — they will score 0 in semantic search`);
  }

  const summaries = new Map(sumArr.map((s) => [s.meetingId, s]));
  const summaryEmbeddings = new Map(
    sumEmbArr.map((e) => [e.meetingId, decodeEmbedding(e.emb)]),
  );
  const summaryOrder = sumArr.map((s) => s.meetingId);
  const summaryEmbeddingMatrix = summaryOrder.map(
    (id) => summaryEmbeddings.get(id) || new Float32Array(0),
  );
  const missingSumEmbs = summaryOrder.filter((id) => !summaryEmbeddings.has(id)).length;
  if (missingSumEmbs > 0) {
    console.warn(`[loader] ${missingSumEmbs} meeting summary/summaries have no embedding — they will score 0 in summary search`);
  }

  const bm25Chunks = deserializeBM25(bm25Text);

  return {
    chunks,
    chunkEmbeddings,
    chunkOrder,
    chunkEmbeddingMatrix,
    summaries,
    summaryEmbeddings,
    summaryOrder,
    summaryEmbeddingMatrix,
    bm25Chunks,
  };
}

export async function loadIndex(): Promise<LoadedIndex> {
  if (_cache) return _cache;
  if (_loadPromise) return _loadPromise;
  _loadPromise = buildIndex().then((idx) => {
    _cache = idx;
    return idx;
  });
  return _loadPromise;
}

export function resetIndexCache() {
  _cache = null;
  _loadPromise = null;
}
