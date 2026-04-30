import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type {
  Chunk,
  ChunkEmbedding,
  MeetingSummary,
  MeetingSummaryEmbedding,
} from "../types";
import { type BM25Index, deserializeBM25 } from "./bm25";

const PROCESSED_DIR = join(process.cwd(), "data", "processed");

export type LoadedIndex = {
  chunks: Map<string, Chunk>;
  chunkEmbeddings: Map<string, Float32Array>;
  // chunkIds in stable order for matrix-style scans
  chunkOrder: string[];
  // Parallel array of embeddings for fast batched cosine
  chunkEmbeddingMatrix: Float32Array[];
  summaries: Map<string, MeetingSummary>;
  summaryEmbeddings: Map<string, Float32Array>;
  summaryOrder: string[];
  summaryEmbeddingMatrix: Float32Array[];
  bm25Chunks: BM25Index;
};

let _cache: LoadedIndex | null = null;

function readJsonl<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  const raw = readFileSync(path, "utf8");
  return raw
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as T);
}

export function loadIndex(): LoadedIndex {
  if (_cache) return _cache;

  const chunkArr = readJsonl<Chunk>(join(PROCESSED_DIR, "chunks.jsonl"));
  const chunkEmbArr = readJsonl<ChunkEmbedding>(
    join(PROCESSED_DIR, "chunk_embeddings.jsonl"),
  );
  const sumArr = readJsonl<MeetingSummary>(
    join(PROCESSED_DIR, "meeting_summaries.jsonl"),
  );
  const sumEmbArr = readJsonl<MeetingSummaryEmbedding>(
    join(PROCESSED_DIR, "summary_embeddings.jsonl"),
  );

  const chunks = new Map(chunkArr.map((c) => [c.chunkId, c]));
  const chunkEmbeddings = new Map(
    chunkEmbArr.map((e) => [e.chunkId, Float32Array.from(e.embedding)]),
  );
  const chunkOrder = chunkArr.map((c) => c.chunkId);
  const chunkEmbeddingMatrix = chunkOrder.map(
    (id) => chunkEmbeddings.get(id) || new Float32Array(0),
  );

  const summaries = new Map(sumArr.map((s) => [s.meetingId, s]));
  const summaryEmbeddings = new Map(
    sumEmbArr.map((e) => [e.meetingId, Float32Array.from(e.embedding)]),
  );
  const summaryOrder = sumArr.map((s) => s.meetingId);
  const summaryEmbeddingMatrix = summaryOrder.map(
    (id) => summaryEmbeddings.get(id) || new Float32Array(0),
  );

  // BM25 over chunks. Built at ingest time; we just deserialize here.
  const bm25Path = join(PROCESSED_DIR, "bm25_chunks.json");
  if (!existsSync(bm25Path)) {
    throw new Error(
      `BM25 index not found at ${bm25Path}. Run \`npm run ingest\` first.`,
    );
  }
  const bm25Chunks = deserializeBM25(readFileSync(bm25Path, "utf8"));

  _cache = {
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
  return _cache;
}

export function resetIndexCache() {
  _cache = null;
}
