// Generate one structured summary per meeting using the utility model,
// then embed each summary's prose for searchMeetingSummaries.
//
// Resumable: skips meetings already present in meeting_summaries.jsonl.
// Concurrency-limited so we don't blow rate limits on the ~900 calls.

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import pLimit from "p-limit";
import { generateObject, embedMany } from "ai";
import { z } from "zod";
import { loadRawMeetings } from "./datasetAdapter";
import { getUtilityModel, getEmbeddingModel } from "../lib/llm";
import { countTokens } from "../lib/chunking";
import { encodeEmbedding } from "../lib/retrieval/quantize";
import type { MeetingSummary } from "../lib/types";

const PROCESSED_DIR = join(process.cwd(), "data", "processed");
const SUMMARIES_PATH = join(PROCESSED_DIR, "meeting_summaries.jsonl");
const SUMMARY_EMB_PATH = join(PROCESSED_DIR, "summary_embeddings.jsonl");

const SUMMARY_CONCURRENCY = 8;
const MAX_TRANSCRIPT_TOKENS = 12_000; // truncate very long transcripts to stay cheap

const SummarySchema = z.object({
  shortSummary: z
    .string()
    .describe("2-3 sentence overview of what was discussed."),
  topics: z.array(z.string()).describe("3-7 concise topic tags."),
  decisions: z
    .array(z.string())
    .describe("Concrete decisions made. Empty array if none."),
  actionItems: z
    .array(z.object({ owner: z.string(), task: z.string() }))
    .describe("Action items with owner and task. Empty if none."),
  openQuestions: z
    .array(z.string())
    .describe("Unresolved questions raised. Empty if none."),
});

function ensureDir() {
  if (!existsSync(PROCESSED_DIR)) mkdirSync(PROCESSED_DIR, { recursive: true });
}

function readExisting<T>(path: string, idKey: keyof T): Set<string> {
  if (!existsSync(path)) return new Set();
  const raw = readFileSync(path, "utf8");
  const ids = new Set<string>();
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as Record<string, unknown>;
      const id = r[idKey as string];
      if (typeof id === "string") ids.add(id);
    } catch {
      // ignore
    }
  }
  return ids;
}

function truncateToTokens(text: string, maxTokens: number): string {
  if (countTokens(text) <= maxTokens) return text;
  // Binary search by character index — rough but bounded and fast.
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (countTokens(text.slice(0, mid)) <= maxTokens) lo = mid + 1;
    else hi = mid;
  }
  return text.slice(0, lo - 1) + "\n\n[…truncated…]";
}

async function main() {
  ensureDir();

  const meetings = Array.from(loadRawMeetings());
  console.log(`→ ${meetings.length} meetings`);

  const existing = readExisting<MeetingSummary>(SUMMARIES_PATH, "meetingId");
  const todo = meetings.filter((m) => !existing.has(m.meetingId));
  console.log(`  ${existing.size} already summarized, ${todo.length} to do`);

  const limit = pLimit(SUMMARY_CONCURRENCY);
  let done = existing.size;
  const failures: string[] = [];

  await Promise.all(
    todo.map((m) =>
      limit(async () => {
        try {
          const transcript = truncateToTokens(
            m.transcript || m.notes || "",
            MAX_TRANSCRIPT_TOKENS,
          );
          const { object } = await generateObject({
            model: getUtilityModel(),
            schema: SummarySchema,
            system:
              "Produce a structured summary of a meeting transcript. Be precise and factual. " +
              "If a section has no content (e.g. no decisions were made), return an empty array. " +
              "Do not invent details.",
            prompt: `Title: ${m.title}\nDate: ${m.date || "unknown"}\nParticipants: ${m.participants.join(", ") || "unknown"}\n\nTranscript:\n${transcript}`,
            maxTokens: 1200,
          });
          const summary: MeetingSummary = {
            meetingId: m.meetingId,
            title: m.title,
            date: m.date,
            participants: m.participants,
            ...object,
          };
          appendFileSync(SUMMARIES_PATH, JSON.stringify(summary) + "\n");
          done++;
          process.stdout.write(`\r  summarized ${done}/${meetings.length}     `);
        } catch (e) {
          failures.push(`${m.meetingId}: ${(e as Error).message}`);
        }
      }),
    ),
  );
  console.log("");
  if (failures.length) {
    console.warn(`  ${failures.length} failures (run again to retry):`);
    for (const f of failures.slice(0, 5)) console.warn(`    ${f}`);
  }

  // Embed summaries. Re-read summaries file in case some were just appended.
  console.log("→ Embedding summaries…");
  const summaryLines = readFileSync(SUMMARIES_PATH, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as MeetingSummary);
  const embExisting = readExisting<{ meetingId: string }>(
    SUMMARY_EMB_PATH,
    "meetingId",
  );
  const toEmbed = summaryLines.filter((s) => !embExisting.has(s.meetingId));
  console.log(`  ${embExisting.size} already embedded, ${toEmbed.length} to embed`);

  // Compose embedding text from the structured fields — embedding shortSummary
  // alone misses topical signal from topics/decisions, so we concatenate.
  const embedText = (s: MeetingSummary) =>
    [
      s.title,
      s.shortSummary,
      s.topics.length ? `Topics: ${s.topics.join(", ")}` : "",
      s.decisions.length ? `Decisions: ${s.decisions.join("; ")}` : "",
    ]
      .filter(Boolean)
      .join("\n");

  const BATCH = 100;
  let failedEmbeddings = 0;
  for (let i = 0; i < toEmbed.length; i += BATCH) {
    const batch = toEmbed.slice(i, i + BATCH);
    try {
      const { embeddings } = await embedMany({
        model: getEmbeddingModel(),
        values: batch.map(embedText),
      });
      const lines = batch
        .map((s, j) =>
          JSON.stringify({ meetingId: s.meetingId, emb: encodeEmbedding(embeddings[j]) }),
        )
        .join("\n");
      appendFileSync(SUMMARY_EMB_PATH, lines + "\n");
      process.stdout.write(`\r  embedded ${i + batch.length}/${toEmbed.length}     `);
    } catch (e) {
      failedEmbeddings += batch.length;
      console.error(`\n  batch failed: ${(e as Error).message}`);
    }
  }
  console.log("");

  if (failures.length > 0) {
    console.warn(`\n⚠ WARNING: ${failures.length} summaries failed to generate.`);
    console.warn(`  Re-run \`npm run summarize\` to retry. Do not deploy until all succeed.`);
  }
  if (failedEmbeddings > 0) {
    console.warn(`\n⚠ WARNING: ${failedEmbeddings} summaries failed to embed.`);
    console.warn(`  Re-run \`npm run summarize\` to retry. Do not deploy until all succeed.`);
  }

  // Final BM25 index over chunks already exists from ingest.ts; nothing to do here.
  console.log("");
  console.log("Done. Run `npm run dev` to start the chat.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

// Touch — also write the file but only if needed.
function touch(path: string) {
  if (!existsSync(path)) writeFileSync(path, "");
}
touch(SUMMARIES_PATH);
touch(SUMMARY_EMB_PATH);
