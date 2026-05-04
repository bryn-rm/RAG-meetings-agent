// Ingest the raw dataset:
//   1. Chunk transcripts (speaker-turn aware)
//   2. Embed chunks (OpenAI text-embedding-3-small) with concurrency limit
//   3. Build BM25 index
//   4. Write everything to data/processed/*.jsonl
//
// Resumable: writes chunk embeddings as it goes, skips already-embedded chunks
// on restart.

import { existsSync, mkdirSync, appendFileSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pLimit from "p-limit";
import { embedMany } from "ai";
import { loadRawMeetings } from "./datasetAdapter";
import { chunkMeeting } from "../lib/chunking";
import { getEmbeddingModel } from "../lib/llm";
import { tokenize, buildBM25, serializeBM25, type BM25Doc } from "../lib/retrieval/bm25";
import { encodeEmbedding } from "../lib/retrieval/quantize";
import type { Chunk } from "../lib/types";

const PROCESSED_DIR = join(process.cwd(), "data", "processed");
const CHUNKS_PATH = join(PROCESSED_DIR, "chunks.jsonl");
const CHUNK_EMB_PATH = join(PROCESSED_DIR, "chunk_embeddings.jsonl");
const MEETINGS_PATH = join(PROCESSED_DIR, "meetings.jsonl");
const BM25_PATH = join(PROCESSED_DIR, "bm25_chunks.json");

const EMBED_BATCH_SIZE = 100; // openai accepts up to 2048 inputs but we keep latency low
const EMBED_CONCURRENCY = 4;

function ensureDir() {
  if (!existsSync(PROCESSED_DIR)) mkdirSync(PROCESSED_DIR, { recursive: true });
}

function readExistingChunkIds(): Set<string> {
  if (!existsSync(CHUNK_EMB_PATH)) return new Set();
  const raw = readFileSync(CHUNK_EMB_PATH, "utf8");
  const ids = new Set<string>();
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (r.chunkId) ids.add(r.chunkId);
    } catch {
      // ignore malformed line
    }
  }
  return ids;
}

async function main() {
  ensureDir();

  console.log("→ Loading raw meetings…");
  const meetings = Array.from(loadRawMeetings());
  console.log(`  ${meetings.length} meetings loaded`);

  // Step 1: chunk all meetings (cheap, in-process).
  console.log("→ Chunking transcripts…");
  const allChunks: Chunk[] = [];
  for (const m of meetings) {
    const cs = chunkMeeting(m);
    for (const c of cs) allChunks.push(c);
  }
  console.log(`  ${allChunks.length} chunks produced`);

  // Persist meetings (lightweight metadata index; useful for debugging).
  writeFileSync(
    MEETINGS_PATH,
    meetings
      .map((m) =>
        JSON.stringify({
          meetingId: m.meetingId,
          title: m.title,
          date: m.date,
          participants: m.participants,
        }),
      )
      .join("\n") + "\n",
  );

  // Persist chunks (overwrite — they're deterministic from the raw data).
  writeFileSync(
    CHUNKS_PATH,
    allChunks.map((c) => JSON.stringify(c)).join("\n") + "\n",
  );

  // Step 2: embed chunks. Resumable.
  console.log("→ Embedding chunks…");
  const existingIds = readExistingChunkIds();
  const todo = allChunks.filter((c) => !existingIds.has(c.chunkId));
  console.log(`  ${existingIds.size} already embedded, ${todo.length} to embed`);

  const limit = pLimit(EMBED_CONCURRENCY);
  const batches: Chunk[][] = [];
  for (let i = 0; i < todo.length; i += EMBED_BATCH_SIZE) {
    batches.push(todo.slice(i, i + EMBED_BATCH_SIZE));
  }

  let done = existingIds.size;
  let failedChunks = 0;
  await Promise.all(
    batches.map((batch) =>
      limit(async () => {
        try {
          const { embeddings } = await embedMany({
            model: getEmbeddingModel(),
            values: batch.map((c) => c.text),
          });
          // Append to JSONL — appendFileSync is atomic per call.
          const lines = batch
            .map((c, i) =>
              JSON.stringify({ chunkId: c.chunkId, emb: encodeEmbedding(embeddings[i]) }),
            )
            .join("\n");
          appendFileSync(CHUNK_EMB_PATH, lines + "\n");
          done += batch.length;
          process.stdout.write(`\r  embedded ${done}/${allChunks.length}     `);
        } catch (e) {
          failedChunks += batch.length;
          console.error(`\n  batch failed: ${(e as Error).message}`);
        }
      }),
    ),
  );
  console.log("");
  if (failedChunks > 0) {
    console.warn(`\n⚠ WARNING: ${failedChunks} chunks failed to embed.`);
    console.warn(`  Re-run \`npm run ingest\` to retry. Do not deploy until all succeed.`);
  }

  // Step 3: build BM25 index.
  console.log("→ Building BM25 index…");
  const docs: BM25Doc[] = allChunks.map((c) => ({
    id: c.chunkId,
    // Boost title and participants by inclusion in the bag of words.
    tokens: [
      ...tokenize(c.title),
      ...tokenize(c.participants.join(" ")),
      ...tokenize(c.text),
    ],
  }));
  const idx = buildBM25(docs);
  writeFileSync(BM25_PATH, serializeBM25(idx));
  console.log(`  BM25 written: ${docs.length} docs, vocab=${idx.df.size}`);

  console.log("");
  console.log("Done. Next: `npm run summarize` to generate meeting-level summaries.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
