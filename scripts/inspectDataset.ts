// Print a summary of the raw dataset: count, fields, length distribution.
// Run this first on a new dataset to spot adapter issues.

import { loadRawMeetings } from "./datasetAdapter";

function main() {
  const counts: Record<string, number> = {
    total: 0,
    withDate: 0,
    withParticipants: 0,
    withNotes: 0,
  };
  const transcriptLens: number[] = [];
  const participantCount: number[] = [];
  const titleSamples: string[] = [];

  for (const m of loadRawMeetings()) {
    counts.total++;
    if (m.date) counts.withDate++;
    if (m.participants.length) counts.withParticipants++;
    if (m.notes) counts.withNotes++;
    transcriptLens.push(m.transcript.length);
    participantCount.push(m.participants.length);
    if (titleSamples.length < 5) titleSamples.push(m.title);
  }

  const avg = (arr: number[]) =>
    arr.length ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : 0;
  const median = (arr: number[]) => {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  };

  console.log("Dataset summary");
  console.log("===============");
  console.log(`Total meetings:        ${counts.total}`);
  console.log(`With date:             ${counts.withDate}`);
  console.log(`With participants:     ${counts.withParticipants}`);
  console.log(`With notes:            ${counts.withNotes}`);
  console.log("");
  console.log(
    `Transcript length (chars): avg=${avg(transcriptLens)}, median=${median(transcriptLens)}, max=${Math.max(...transcriptLens, 0)}`,
  );
  console.log(
    `Participant count: avg=${avg(participantCount)}, median=${median(participantCount)}, max=${Math.max(...participantCount, 0)}`,
  );
  console.log("");
  console.log("Sample titles:");
  for (const t of titleSamples) console.log(`  - ${t}`);
}

main();
