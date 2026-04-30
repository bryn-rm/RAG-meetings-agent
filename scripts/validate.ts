// Sanity-check the adapter and chunker against the real dataset BEFORE running
// the (paid) embedding/summary pipeline. No LLM calls.
//
// Run: tsx scripts/validate.ts

import { loadRawMeetings } from "./datasetAdapter";
import { chunkMeeting, splitIntoTurns, countTokens } from "../lib/chunking";
import { tokenize } from "../lib/retrieval/bm25";

function pct(arr: number[], p: number): number {
  if (!arr.length) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.floor((sorted.length - 1) * p);
  return sorted[idx];
}

function main() {
  console.log("=== Loading meetings ===");
  const meetings = Array.from(loadRawMeetings());
  console.log(`  yielded ${meetings.length} meetings`);
  if (!meetings.length) {
    console.error("No meetings — aborting.");
    process.exit(1);
  }

  // Participant statistics
  const partCounts = meetings.map((m) => m.participants.length);
  const noParts = meetings.filter((m) => m.participants.length === 0).length;
  console.log(
    `  participants: median=${pct(partCounts, 0.5)}, p90=${pct(partCounts, 0.9)}, max=${Math.max(...partCounts)}, missing=${noParts}`,
  );

  // Date stats
  const withDate = meetings.filter((m) => m.date).length;
  console.log(`  with date: ${withDate}/${meetings.length}`);

  // === Speaker turn detection ===
  console.log("\n=== Speaker turn detection on first 200 meetings ===");
  let withSpeakerTurns = 0;
  let totalTurns = 0;
  let zeroTurns = 0;
  const speakerLabels = new Map<string, number>();
  for (const m of meetings.slice(0, 200)) {
    const turns = splitIntoTurns(m.transcript);
    totalTurns += turns.length;
    if (turns.length === 0) zeroTurns++;
    if (turns.some((t) => t.speaker !== null)) withSpeakerTurns++;
    for (const t of turns) {
      if (t.speaker) speakerLabels.set(t.speaker, (speakerLabels.get(t.speaker) || 0) + 1);
    }
  }
  console.log(
    `  with speaker turns: ${withSpeakerTurns}/200, avg turns/transcript: ${Math.round(totalTurns / 200)}, zero-turn transcripts: ${zeroTurns}`,
  );
  console.log("  top speaker labels:");
  for (const [k, v] of [...speakerLabels.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)) {
    console.log(`    ${JSON.stringify(k)}: ${v}`);
  }

  // === Chunking ===
  console.log("\n=== Chunking statistics ===");
  let totalChunks = 0;
  const chunkTokens: number[] = [];
  const chunksPerMeeting: number[] = [];
  let chunkingErrors = 0;
  let timer = Date.now();
  for (const m of meetings) {
    try {
      const cs = chunkMeeting(m);
      totalChunks += cs.length;
      chunksPerMeeting.push(cs.length);
      for (const c of cs) chunkTokens.push(c.tokenCount);
    } catch (e) {
      chunkingErrors++;
      console.warn(`  chunking error on ${m.meetingId}: ${(e as Error).message}`);
    }
  }
  const elapsed = Date.now() - timer;
  console.log(`  chunked ${meetings.length} meetings in ${elapsed}ms`);
  console.log(`  total chunks: ${totalChunks}, errors: ${chunkingErrors}`);
  console.log(
    `  chunks/meeting: median=${pct(chunksPerMeeting, 0.5)}, p90=${pct(chunksPerMeeting, 0.9)}, max=${Math.max(...chunksPerMeeting)}`,
  );
  console.log(
    `  tokens/chunk: median=${pct(chunkTokens, 0.5)}, p90=${pct(chunkTokens, 0.9)}, max=${Math.max(...chunkTokens)}, min=${Math.min(...chunkTokens)}`,
  );

  // Empty / tiny chunks
  const tiny = chunkTokens.filter((t) => t < 50).length;
  const huge = chunkTokens.filter((t) => t > 1100).length;
  console.log(`  tiny (<50 tok): ${tiny}, huge (>1100 tok): ${huge}`);

  // === Tokenization sanity check ===
  console.log("\n=== Tokenization (BM25 input) ===");
  const sample = meetings[0];
  const tokens = tokenize(sample.transcript.slice(0, 500));
  console.log(`  sample meeting: "${sample.title}"`);
  console.log(`  first 500 chars → ${tokens.length} tokens after stopword filter`);
  console.log(`  sample tokens: ${tokens.slice(0, 15).join(", ")}`);

  // === First chunk preview ===
  console.log("\n=== First chunk of first meeting ===");
  const firstChunks = chunkMeeting(meetings[0]);
  if (firstChunks.length) {
    const c = firstChunks[0];
    console.log(`  meetingId: ${c.meetingId}`);
    console.log(`  title: ${c.title}`);
    console.log(`  tokenCount: ${c.tokenCount}`);
    console.log(`  speakerNames: ${c.speakerNames?.join(", ") || "—"}`);
    console.log(`  text preview:\n  ${c.text.slice(0, 400).replace(/\n/g, "\n  ")}…`);
  }

  console.log("\n=== Token budget projection ===");
  const totalTokens = chunkTokens.reduce((a, b) => a + b, 0);
  console.log(`  total chunk tokens: ${totalTokens.toLocaleString()}`);
  console.log(
    `  estimated embedding cost (text-embedding-3-small @ $0.02/M): $${((totalTokens / 1_000_000) * 0.02).toFixed(4)}`,
  );

  // === Suppress unused import warning ===
  void countTokens;

  console.log("\nValidation complete. If the numbers look reasonable, run `npm run ingest`.");
}

main();
