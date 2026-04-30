// =============================================================================
// DATASET ADAPTER — Granola export shape
// =============================================================================
// The Granola export is two files:
//   data/raw/data.json         — dict keyed by string indices, values are meetings
//                                 with id, title, people {creator, attendees},
//                                 created_at, content (markdown notes), list_titles.
//                                 Also includes a "_metadata" sentinel key (skipped).
//   data/raw/transcripts.json  — array of {meeting_id, transcript} where transcript
//                                 is a string with inline speaker labels
//                                 (assemblyai: Speaker A: / Me: / Them:).
//
// We join the two on id ↔ meeting_id. Meetings without transcripts (~22 of 898)
// fall back to the `content` markdown notes.
//
// If you have a different dataset shape, this is the only file to update.
// =============================================================================

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Meeting } from "../lib/types";

const RAW_DIR = join(process.cwd(), "data", "raw");

type GranolaPersonDetails = {
  person?: {
    name?: { fullName?: string; givenName?: string; familyName?: string };
  };
  company?: { name?: string };
};
type GranolaPerson = {
  name?: string;
  email?: string;
  details?: GranolaPersonDetails;
};
type GranolaMeeting = {
  id: string;
  title?: string | null;
  people?: { creator?: GranolaPerson | null; attendees?: GranolaPerson[] | null };
  created_at?: string | null;
  content?: string | null;
  list_titles?: string[] | null;
};
type GranolaTranscript = { meeting_id: string; transcript: string };

// Priority: details.person.name.fullName > person.name > email local-part.
function personName(p: GranolaPerson | null | undefined): string | null {
  if (!p) return null;
  const full = p.details?.person?.name?.fullName?.trim();
  if (full) return full;
  if (p.name?.trim()) return p.name.trim();
  if (p.email) {
    const local = p.email.split("@")[0];
    // Skip purely-noisy emails (long hex IDs).
    if (local && !/^[a-f0-9-]{20,}$/.test(local)) {
      return local
        .replace(/[._-]+/g, " ")
        .replace(/\b\w/g, (c) => c.toUpperCase());
    }
  }
  return null;
}

function extractParticipants(m: GranolaMeeting): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (n: string | null) => {
    if (!n) return;
    const norm = n.trim();
    const key = norm.toLowerCase();
    if (norm && !seen.has(key)) {
      seen.add(key);
      out.push(norm);
    }
  };
  push(personName(m.people?.creator));
  for (const a of m.people?.attendees || []) push(personName(a));
  return out;
}

// Strip transcription-service prefixes ("assemblyai:", "deepgram:") from the
// front of the transcript. They're a one-time prefix, not a per-turn label.
function stripServicePrefix(text: string): string {
  return text.replace(/^\s*(assemblyai|deepgram|whisper|otter)\s*:\s*/i, "");
}

export function* loadRawMeetings(): Generator<Meeting> {
  const dataPath = join(RAW_DIR, "data.json");
  const transcriptsPath = join(RAW_DIR, "transcripts.json");
  if (!existsSync(dataPath) || !existsSync(transcriptsPath)) {
    throw new Error(
      `Expected Granola export files at:\n` +
        `  ${dataPath}\n` +
        `  ${transcriptsPath}\n` +
        `If your dataset uses a different shape, update scripts/datasetAdapter.ts.`,
    );
  }

  const dataRaw = JSON.parse(readFileSync(dataPath, "utf8")) as Record<
    string,
    GranolaMeeting | unknown
  >;
  const transcriptArr = JSON.parse(
    readFileSync(transcriptsPath, "utf8"),
  ) as GranolaTranscript[];

  const transcriptById = new Map<string, string>();
  for (const t of transcriptArr) {
    if (t && t.meeting_id && typeof t.transcript === "string") {
      transcriptById.set(t.meeting_id, t.transcript);
    }
  }

  let yielded = 0;
  let skipped = 0;
  for (const [key, raw] of Object.entries(dataRaw)) {
    if (key === "_metadata") continue;
    const m = raw as GranolaMeeting;
    if (!m || typeof m !== "object" || !m.id) {
      skipped++;
      continue;
    }
    const transcript = transcriptById.get(m.id) || "";
    const cleanedTranscript = stripServicePrefix(transcript);
    const notes = typeof m.content === "string" ? m.content : "";

    // Fallback: if no transcript, use notes. If neither, skip.
    const body = cleanedTranscript || notes;
    if (!body.trim()) {
      skipped++;
      continue;
    }

    const meeting: Meeting = {
      meetingId: m.id,
      title: (m.title || "Untitled meeting").trim(),
      date:
        typeof m.created_at === "string" ? m.created_at.slice(0, 10) : undefined,
      participants: extractParticipants(m),
      transcript: cleanedTranscript || notes,
      notes: notes || undefined,
    };
    yielded++;
    yield meeting;
  }
  console.warn(`[adapter] yielded ${yielded} meetings, skipped ${skipped}`);
}
