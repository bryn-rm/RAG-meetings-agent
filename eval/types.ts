export type QueryCategory = "retrieval" | "lateral" | "open-ended";

export type EvalQuery = {
  id: string;
  category: QueryCategory;
  query: string;
  expectedMeetingIds: string[];
  expectedAnswerKeywords: string[];
  rubric: {
    correctness: string;
    requiredFacts: string[];
    forbiddenClaims: string[];
  };
  notes?: string;
};

export type RetrievedSourceLite = {
  meetingId: string;
  title: string;
  date?: string;
  score: number;
  chunkCount: number;
  excerptSnippets?: string[]; // first 200 chars of each excerpt — for judge grounding
};

export type ToolInvocation = {
  name: string;
  args: unknown;
};

export type ToolResult = {
  toolName: string;
  args: unknown;
  result: unknown;
};

export type RunResult = {
  queryId: string;
  category: QueryCategory;
  query: string;
  rewrittenQuery: string;
  retrievedSources: RetrievedSourceLite[];
  finalAnswer: string;
  toolCalls: ToolInvocation[];
  toolResults: ToolResult[];
  citedMeetingTitles: string[];
  durationMs: number;
  error?: string;
};

export type Metrics = {
  recallAtK?: number;
  mrr?: number;
  keywordCoverage?: number;
  citationFabrication: number;
  toolCallCount: number;
};

export type JudgeScores = {
  correctness?: number;
  groundedness?: number;
  coverage?: number;
  rationale: string;
  failureFlags: string[];
};

export type EvalRecord = RunResult & {
  metrics: Metrics;
  judge?: JudgeScores;
};
