import type { EvalQuery, RunResult, Metrics } from "./types";

// Union of meeting titles from initial retrieval and any tool results that returned meetings.
function extractAllEvidenceMeetingTitles(run: RunResult): Set<string> {
  const titles = new Set<string>(run.retrievedSources.map((s) => s.title.toLowerCase()));
  for (const tr of run.toolResults) {
    if (tr.toolName === "searchMeetingSummaries" || tr.toolName === "listMeetings") {
      if (Array.isArray(tr.result)) {
        for (const m of tr.result as Array<{ title?: string }>) {
          if (m.title) titles.add(m.title.toLowerCase());
        }
      }
    }
  }
  return titles;
}

export function computeMetrics(query: EvalQuery, run: RunResult): Metrics {
  const isRetrieval = query.category === "retrieval";
  const isOpenEnded = query.category === "open-ended";

  const retrievedIds = run.retrievedSources.map((s) => s.meetingId);

  // recallAtK: fraction of expected meetings that appear in retrieved sources.
  // Full UUID equality — no prefix matching.
  let recallAtK: number | undefined;
  if (!isOpenEnded && query.expectedMeetingIds.length > 0) {
    const retrievedSet = new Set(retrievedIds);
    const found = query.expectedMeetingIds.filter((id) => retrievedSet.has(id)).length;
    recallAtK = found / query.expectedMeetingIds.length;
  }

  // mrr: reciprocal rank of the first expected meeting in the retrieved list.
  let mrr: number | undefined;
  if (isRetrieval) {
    mrr = 0;
    const expectedSet = new Set(query.expectedMeetingIds);
    for (let i = 0; i < retrievedIds.length; i++) {
      if (expectedSet.has(retrievedIds[i])) {
        mrr = 1 / (i + 1);
        break;
      }
    }
  }

  // keywordCoverage: fraction of expected keywords present (case-insensitive substring) in the answer.
  let keywordCoverage: number | undefined;
  if (isRetrieval && query.expectedAnswerKeywords.length > 0) {
    const answerLower = run.finalAnswer.toLowerCase();
    const covered = query.expectedAnswerKeywords.filter((kw) =>
      answerLower.includes(kw.toLowerCase()),
    ).length;
    keywordCoverage = covered / query.expectedAnswerKeywords.length;
  }

  // citationFabrication: cited titles that don't substring-match any evidence title
  // (initial retrieval OR tool results).
  const allEvidenceTitles = extractAllEvidenceMeetingTitles(run);
  const citationFabrication = run.citedMeetingTitles.filter((cited) => {
    const cl = cited.toLowerCase();
    return ![...allEvidenceTitles].some((et) => et.includes(cl) || cl.includes(et));
  }).length;

  return {
    recallAtK,
    mrr,
    keywordCoverage,
    citationFabrication,
    toolCallCount: run.toolCalls.length,
  };
}
