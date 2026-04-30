import { encoding_for_model } from "tiktoken";
import type { Chunk, Meeting } from "./types";

// We use cl100k_base via gpt-4 encoding for token counting. This is approximate
// across providers but consistent — the goal is bounded chunks, not exact accounting.
let _enc: ReturnType<typeof encoding_for_model> | null = null;
function enc() {
  if (!_enc) _enc = encoding_for_model("gpt-4");
  return _enc;
}

export function countTokens(text: string): number {
  return enc().encode(text).length;
}

const TARGET_TOKENS = 700;
const OVERLAP_TOKENS = 100;
const MIN_CHUNK_TOKENS = 50; // don't emit pathologically tiny chunks

// Speaker patterns Claude has observed in the Granola corpus:
//   "Speaker A:" / "Speaker B:" / "Speaker 1:" — assemblyai multi-speaker output
//   "Me:" / "Them:" — Granola's two-party shorthand
// We DO NOT match arbitrary "Capitalized:" patterns because mid-sentence colons
// (e.g. "Q4: revenue", "Note: ...", "He said:") would generate false splits
// and shred chunks. If your dataset uses real names as speaker labels (e.g.
// "Sarah:") and they appear consistently at sentence starts, you can extend
// the alternation below to include `[A-Z][a-z]+`. We've intentionally kept it
// narrow for the Granola corpus.
const INLINE_SPEAKER_RE = /(?:^|\s)(Speaker [A-Z0-9]+|Me|Them):\s+/g;

type Turn = { speaker: string | null; text: string };

// Split a transcript into speaker turns. Handles three cases:
//   1. Inline labels: "Me: hi  Them: hey  Me: nice"
//   2. Line-based labels: "Speaker A: ...\nSpeaker B: ..."
//   3. No labels at all: falls back to paragraph splits, then a single block.
export function splitIntoTurns(transcript: string): Turn[] {
  if (!transcript.trim()) return [];

  const matches: Array<{ speaker: string; index: number; matchLen: number }> = [];
  INLINE_SPEAKER_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INLINE_SPEAKER_RE.exec(transcript)) !== null) {
    const fullMatch = m[0];
    // The match may include leading whitespace; align index to the speaker name.
    const lead = fullMatch.length - fullMatch.trimStart().length;
    matches.push({
      speaker: m[1].trim(),
      index: m.index + lead,
      matchLen: fullMatch.length - lead,
    });
  }

  if (matches.length >= 2) {
    const turns: Turn[] = [];
    if (matches[0].index > 0) {
      const preamble = transcript.slice(0, matches[0].index).trim();
      if (preamble) turns.push({ speaker: null, text: preamble });
    }
    for (let i = 0; i < matches.length; i++) {
      const startIdx = matches[i].index + matches[i].matchLen;
      const endIdx = i + 1 < matches.length ? matches[i + 1].index : transcript.length;
      const text = transcript.slice(startIdx, endIdx).trim();
      if (text) turns.push({ speaker: matches[i].speaker, text });
    }
    if (turns.length) return turns;
  }

  // Fall back to paragraph splits for transcripts without speaker labels
  // (e.g. notes-only meetings).
  const paragraphs = transcript
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (paragraphs.length > 1) {
    return paragraphs.map((p) => ({ speaker: null, text: p }));
  }
  return [{ speaker: null, text: transcript.trim() }];
}

function turnToText(turn: Turn): string {
  return turn.speaker ? `${turn.speaker}: ${turn.text.trim()}` : turn.text.trim();
}

// Given a meeting, produce token-bounded chunks that respect speaker boundaries.
// We accumulate turns into a buffer, emitting when the buffer exceeds TARGET_TOKENS,
// and we carry OVERLAP_TOKENS worth of trailing content into the next chunk.
export function chunkMeeting(meeting: Meeting): Chunk[] {
  const turns = splitIntoTurns(meeting.transcript);
  const chunks: Chunk[] = [];
  let buffer: Turn[] = [];
  let bufferTokens = 0;
  let chunkIndex = 0;

  const emit = (next: Turn[]) => {
    const text = next.map(turnToText).join("\n");
    const tokens = countTokens(text);
    if (tokens < MIN_CHUNK_TOKENS && chunks.length > 0) {
      // tail too small — append to previous chunk
      const prev = chunks[chunks.length - 1];
      prev.text = `${prev.text}\n${text}`;
      prev.tokenCount = countTokens(prev.text);
      const speakers = next.map((t) => t.speaker).filter((s): s is string => !!s);
      prev.speakerNames = Array.from(new Set([...(prev.speakerNames || []), ...speakers]));
      return;
    }
    const speakers = next.map((t) => t.speaker).filter((s): s is string => !!s);
    chunks.push({
      chunkId: `${meeting.meetingId}::${chunkIndex}`,
      meetingId: meeting.meetingId,
      title: meeting.title,
      date: meeting.date,
      participants: meeting.participants,
      chunkIndex,
      text,
      tokenCount: tokens,
      speakerNames: speakers.length ? Array.from(new Set(speakers)) : undefined,
    });
    chunkIndex++;
  };

  for (const turn of turns) {
    const turnTokens = countTokens(turnToText(turn));
    // If a single turn exceeds the target, split it on sentence boundaries.
    // We use TARGET_TOKENS rather than TARGET_TOKENS * 1.5 because the data
    // contains long unbroken monologues (sparse speaker labels) that produce
    // chunks well over the budget if we wait too long.
    if (turnTokens > TARGET_TOKENS) {
      // Flush current buffer first
      if (buffer.length) {
        emit(buffer);
        buffer = [];
        bufferTokens = 0;
      }
      const sentences = turn.text.split(/(?<=[.!?])\s+/);
      let sentBuf: string[] = [];
      let sentTokens = 0;
      for (const s of sentences) {
        const t = countTokens(s);
        if (sentTokens + t > TARGET_TOKENS && sentBuf.length) {
          emit([{ speaker: turn.speaker, text: sentBuf.join(" ") }]);
          sentBuf = [];
          sentTokens = 0;
        }
        sentBuf.push(s);
        sentTokens += t;
      }
      if (sentBuf.length) emit([{ speaker: turn.speaker, text: sentBuf.join(" ") }]);
      continue;
    }

    if (bufferTokens + turnTokens > TARGET_TOKENS && buffer.length) {
      emit(buffer);
      // Build overlap: carry tail turns whose total tokens are <= OVERLAP_TOKENS
      const overlap: Turn[] = [];
      let overlapTokens = 0;
      for (let i = buffer.length - 1; i >= 0; i--) {
        const t = countTokens(turnToText(buffer[i]));
        if (overlapTokens + t > OVERLAP_TOKENS) break;
        overlap.unshift(buffer[i]);
        overlapTokens += t;
      }
      buffer = overlap;
      bufferTokens = overlapTokens;
    }
    buffer.push(turn);
    bufferTokens += turnTokens;
  }
  if (buffer.length) emit(buffer);

  return chunks;
}
