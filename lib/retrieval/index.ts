import { loadIndex } from "./loader";
import { embedQueryText, semanticSearchChunks, semanticSearchSummaries } from "./semantic";
import { keywordSearchChunks } from "./keyword";
import { countTokensApprox } from "../tokenCountApprox";
import type { ChunkHit, MeetingSummary, RetrievedSource, SummaryHit } from "../types";

function formatStructuredSummary(meeting: MeetingSummary): string {
  const parts: string[] = [
    `**${meeting.title}**${meeting.date ? ` — ${meeting.date}` : ""}`,
    `Participants: ${meeting.participants.join(", ")}`,
    "",
    meeting.shortSummary,
  ];
  if (meeting.topics.length) parts.push("", `Topics: ${meeting.topics.join(", ")}`);
  if (meeting.decisions.length) {
    parts.push("", "Decisions:");
    for (const d of meeting.decisions) parts.push(`- ${d}`);
  }
  if (meeting.actionItems.length) {
    parts.push("", "Action items:");
    for (const a of meeting.actionItems) parts.push(`- ${a.owner}: ${a.task}`);
  }
  if (meeting.openQuestions.length) {
    parts.push("", "Open questions:");
    for (const q of meeting.openQuestions) parts.push(`- ${q}`);
  }
  return parts.join("\n");
}

export type RetrieveOptions = {
  semanticK?: number;
  keywordK?: number;
  summaryK?: number;
  maxMeetings?: number;
  maxChunksPerMeeting?: number;
  maxTokens?: number;
  filters?: {
    dateFrom?: string;
    dateTo?: string;
    participants?: string[];
    meetingIds?: string[];
  };
};

// Min-max normalize a list of scored items so different score scales (cosine vs BM25)
// can be combined. Returns a Map id -> normalized score in [0, 1].
function normalize<T extends { score: number }>(
  items: T[],
  keyFn: (t: T) => string,
): Map<string, number> {
  if (!items.length) return new Map();
  const scores = items.map((i) => i.score);
  const min = Math.min(...scores);
  const max = Math.max(...scores);
  const out = new Map<string, number>();
  // When all scores are equal (or only one item), the range is 0 and division is undefined.
  // Return 1.0 for all — they are all maximally relevant relative to each other.
  if (max === min) {
    for (const item of items) out.set(keyFn(item), 1.0);
    return out;
  }
  for (const item of items) {
    out.set(keyFn(item), (item.score - min) / (max - min));
  }
  return out;
}

function passesFilters(
  meeting: { date?: string; participants: string[]; meetingId: string },
  filters: RetrieveOptions["filters"],
): boolean {
  if (!filters) return true;
  if (filters.meetingIds && !filters.meetingIds.includes(meeting.meetingId)) return false;
  if (filters.dateFrom && meeting.date && meeting.date < filters.dateFrom) return false;
  if (filters.dateTo && meeting.date && meeting.date > filters.dateTo) return false;
  if (filters.participants?.length) {
    const set = new Set(meeting.participants.map((p) => p.toLowerCase()));
    const ok = filters.participants.some((p) => set.has(p.toLowerCase()));
    if (!ok) return false;
  }
  return true;
}

// The main retrieval entry point. Runs the three searches in parallel,
// normalizes and combines scores, filters, groups by meeting, and packs to budget.
export async function retrieveContext(
  query: string,
  opts: RetrieveOptions = {},
): Promise<RetrievedSource[]> {
  const {
    semanticK = 40,
    keywordK = 40,
    summaryK = 20,
    maxMeetings = 8,
    maxChunksPerMeeting = 3,
    maxTokens = 10_000,
    filters,
  } = opts;

  const [idx, qEmb] = await Promise.all([
    loadIndex(),
    embedQueryText(query),
  ]);

  // Run three searches in parallel. Keyword is sync but Promise.all-friendly.
  const [semanticHits, keywordHits, summaryHits] = await Promise.all([
    semanticSearchChunks(qEmb, semanticK),
    keywordSearchChunks(query, keywordK),
    semanticSearchSummaries(qEmb, summaryK),
  ]);

  // Filter early so we don't waste budget on filtered-out meetings.
  const filterChunkHit = (h: ChunkHit) => {
    const c = idx.chunks.get(h.chunkId);
    if (!c) return false;
    return passesFilters(
      { date: c.date, participants: c.participants, meetingId: c.meetingId },
      filters,
    );
  };
  const filterSummaryHit = (h: SummaryHit) => {
    const s = idx.summaries.get(h.meetingId);
    if (!s) return false;
    return passesFilters(
      { date: s.date, participants: s.participants, meetingId: s.meetingId },
      filters,
    );
  };

  const semFiltered = semanticHits.filter(filterChunkHit);
  const keyFiltered = keywordHits.filter(filterChunkHit);
  const sumFiltered = summaryHits.filter(filterSummaryHit);

  // Normalize each score distribution to [0,1].
  const semNorm = normalize(semFiltered, (h) => h.chunkId);
  const keyNorm = normalize(keyFiltered, (h) => h.chunkId);
  const sumNorm = normalize(sumFiltered, (h) => h.meetingId);

  // Score each chunk: 0.55 semantic + 0.30 keyword. Summary score boosts the
  // meeting-level score (applied after grouping).
  const chunkScores = new Map<string, number>();
  for (const id of new Set([...semNorm.keys(), ...keyNorm.keys()])) {
    const s = semNorm.get(id) ?? 0;
    const k = keyNorm.get(id) ?? 0;
    chunkScores.set(id, 0.55 * s + 0.30 * k);
  }

  // Group chunks under their meetings, then add summary contribution.
  type Bucket = {
    meetingId: string;
    bestChunkScore: number;
    chunkIds: { id: string; score: number }[];
    summaryScore: number;
  };
  const buckets = new Map<string, Bucket>();
  for (const [chunkId, score] of chunkScores) {
    const c = idx.chunks.get(chunkId);
    if (!c) continue;
    if (!buckets.has(c.meetingId)) {
      buckets.set(c.meetingId, {
        meetingId: c.meetingId,
        bestChunkScore: 0,
        chunkIds: [],
        summaryScore: 0,
      });
    }
    const b = buckets.get(c.meetingId)!;
    b.chunkIds.push({ id: chunkId, score });
    if (score > b.bestChunkScore) b.bestChunkScore = score;
  }
  // Layer summary scores in. A meeting may appear ONLY via summary (no lexical
  // match) — that's the lateral-query path. We still want it surfaced.
  for (const [meetingId, normScore] of sumNorm) {
    if (!buckets.has(meetingId)) {
      buckets.set(meetingId, {
        meetingId,
        bestChunkScore: 0,
        chunkIds: [],
        summaryScore: 0,
      });
    }
    buckets.get(meetingId)!.summaryScore = normScore;
  }

  // Final per-meeting score with metadata boosts.
  const qLower = query.toLowerCase();
  const ranked = Array.from(buckets.values())
    .map((b) => {
      const meeting = idx.summaries.get(b.meetingId);
      let boost = 0;
      if (meeting) {
        if (meeting.title && qLower.includes(meeting.title.toLowerCase())) boost += 0.05;
        for (const p of meeting.participants) {
          if (p && qLower.includes(p.toLowerCase())) {
            boost += 0.05;
            break;
          }
        }
        if (meeting.date && qLower.includes(meeting.date.slice(0, 7))) boost += 0.05;
      }
      const finalScore = b.bestChunkScore + 0.15 * b.summaryScore + boost;
      return { ...b, finalScore };
    })
    .sort((a, b) => b.finalScore - a.finalScore)
    .slice(0, maxMeetings);

  // Pack: per meeting, take up to maxChunksPerMeeting top chunks (by chunk score),
  // ordered by chunkIndex for narrative coherence. Budget tokens globally.
  const sources: RetrievedSource[] = [];
  let usedTokens = 0;
  for (const bucket of ranked) {
    const meeting = idx.summaries.get(bucket.meetingId);
    const sortedByScore = [...bucket.chunkIds].sort((a, b) => b.score - a.score);
    const picked: { chunkId: string; chunkIndex: number; text: string }[] = [];
    for (const { id } of sortedByScore.slice(0, maxChunksPerMeeting)) {
      const c = idx.chunks.get(id);
      if (!c) continue;
      if (usedTokens + c.tokenCount > maxTokens) break;
      picked.push({ chunkId: c.chunkId, chunkIndex: c.chunkIndex, text: c.text });
      usedTokens += c.tokenCount;
    }
    picked.sort((a, b) => a.chunkIndex - b.chunkIndex);

    const matchedBySummary = bucket.chunkIds.length === 0 && bucket.summaryScore > 0;
    let summarySnippet: string | undefined;
    if (picked.length === 0 && matchedBySummary && meeting) {
      // Surface the full structured summary (same format as getMeetingContext mode="summary").
      summarySnippet = formatStructuredSummary(meeting);
      const snippetTokens = countTokensApprox(summarySnippet);
      if (usedTokens + snippetTokens > maxTokens) break;
      usedTokens += snippetTokens;
    }

    if (picked.length === 0 && !summarySnippet) continue;

    sources.push({
      meetingId: bucket.meetingId,
      title: meeting?.title || bucket.meetingId,
      date: meeting?.date,
      participants: meeting?.participants || [],
      score: bucket.finalScore,
      excerpts: picked,
      matchedBySummary,
      summarySnippet,
    });
    if (usedTokens >= maxTokens) break;
  }

  return sources;
}

// List meetings by metadata only (no relevance ranking). For time/person-scoped queries.
export async function listMeetingsByMetadata(
  filters: RetrieveOptions["filters"] & { titleContains?: string; limit?: number },
): Promise<
  Array<{ meetingId: string; title: string; date?: string; participants: string[] }>
> {
  const idx = await loadIndex();
  const limit = filters?.limit ?? 50;
  const out: Array<{ meetingId: string; title: string; date?: string; participants: string[] }> = [];
  for (const s of idx.summaries.values()) {
    if (
      !passesFilters(
        { date: s.date, participants: s.participants, meetingId: s.meetingId },
        filters,
      )
    ) {
      continue;
    }
    if (
      filters?.titleContains &&
      !s.title.toLowerCase().includes(filters.titleContains.toLowerCase())
    ) {
      continue;
    }
    out.push({
      meetingId: s.meetingId,
      title: s.title,
      date: s.date,
      participants: s.participants,
    });
  }
  // Sort newest first, then take the top `limit` entries.
  out.sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  return out.slice(0, limit);
}

// Get a specific meeting in different detail modes.
export async function getMeetingContext(
  meetingId: string,
  mode: "summary" | "relevant_chunks" | "full_transcript",
  query?: string,
): Promise<{
  meetingId: string;
  title: string;
  date?: string;
  participants: string[];
  content: string;
  mode: string;
} | null> {
  const idx = await loadIndex();
  const summary = idx.summaries.get(meetingId);
  if (!summary) return null;

  if (mode === "summary") {
    return {
      meetingId,
      title: summary.title,
      date: summary.date,
      participants: summary.participants,
      content: formatStructuredSummary(summary),
      mode,
    };
  }

  // Collect all chunks for this meeting.
  const chunks = Array.from(idx.chunks.values())
    .filter((c) => c.meetingId === meetingId)
    .sort((a, b) => a.chunkIndex - b.chunkIndex);

  if (mode === "full_transcript") {
    return {
      meetingId,
      title: summary.title,
      date: summary.date,
      participants: summary.participants,
      content: chunks.map((c) => c.text).join("\n\n"),
      mode,
    };
  }

  // relevant_chunks — if a query is provided, score chunks by overlap; otherwise return all.
  // For simplicity here we keyword-score against this meeting's chunks only.
  if (query) {
    // Cheap reuse: BM25 over the global index, then filter to this meeting.
    // Avoids rebuilding a per-meeting index.
    // But we keep this lightweight: just take top-5 chunks by token-overlap proxy.
    // For higher quality we could embed the query and cosine against this meeting's chunks.
    const qTokens = new Set(
      query
        .toLowerCase()
        .split(/\s+/)
        .filter((t) => t.length > 2),
    );
    const scored = chunks.map((c) => {
      const text = c.text.toLowerCase();
      let s = 0;
      for (const t of qTokens) if (text.includes(t)) s++;
      return { c, s };
    });
    const top = scored
      .sort((a, b) => b.s - a.s)
      .slice(0, 5)
      .map((x) => x.c)
      .sort((a, b) => a.chunkIndex - b.chunkIndex);
    return {
      meetingId,
      title: summary.title,
      date: summary.date,
      participants: summary.participants,
      content: top.map((c) => c.text).join("\n\n"),
      mode,
    };
  }
  return {
    meetingId,
    title: summary.title,
    date: summary.date,
    participants: summary.participants,
    content: chunks
      .slice(0, 10)
      .map((c) => c.text)
      .join("\n\n"),
    mode,
  };
}
