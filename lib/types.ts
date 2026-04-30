// Core domain types. The retrieval layer and agent both depend on these.

export type Meeting = {
  meetingId: string;
  title: string;
  date?: string; // ISO 8601
  participants: string[];
  transcript: string;
  notes?: string;
};

// Speaker-turn-aware chunk with all metadata needed to reconstruct citations.
export type Chunk = {
  chunkId: string;
  meetingId: string;
  title: string;
  date?: string;
  participants: string[];
  chunkIndex: number;
  text: string;
  tokenCount: number;
  // Speakers who appear in this chunk (extracted from speaker turns when available)
  speakerNames?: string[];
};

// Persisted alongside chunks; embedding stored separately as a flat Float32-friendly array.
export type ChunkEmbedding = {
  chunkId: string;
  embedding: number[];
};

// Structured per-meeting summary. Generated once during ingestion.
// Embed `shortSummary` for searchMeetingSummaries.
export type MeetingSummary = {
  meetingId: string;
  title: string;
  date?: string;
  participants: string[];
  shortSummary: string;
  topics: string[];
  decisions: string[];
  actionItems: { owner: string; task: string }[];
  openQuestions: string[];
};

export type MeetingSummaryEmbedding = {
  meetingId: string;
  embedding: number[];
};

// A chunk-level retrieval hit before merging.
export type ChunkHit = {
  chunkId: string;
  meetingId: string;
  score: number;
  source: "semantic" | "keyword";
};

// A summary-level hit from searchMeetingSummaries.
export type SummaryHit = {
  meetingId: string;
  score: number;
};

// Final aggregated, meeting-grouped retrieval result that gets packed into context.
export type RetrievedSource = {
  meetingId: string;
  title: string;
  date?: string;
  participants: string[];
  score: number;
  // The specific chunks selected for this meeting, with text, ordered by chunkIndex.
  excerpts: Array<{
    chunkId: string;
    chunkIndex: number;
    text: string;
  }>;
  // Whether we matched via summary search (i.e. topical match, not lexical)
  matchedBySummary: boolean;
  // Optional: structured summary fields surfaced when no chunks were retrieved
  summarySnippet?: string;
};

// Citation shape exposed to the UI.
export type Citation = {
  meetingId: string;
  title: string;
  date?: string;
  excerpt: string;
};
