import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EvalRecord, QueryCategory } from "./types";

type CategoryStats = {
  n: number;
  recallAtK: number[];
  mrr: number[];
  correctness: number[];
  groundedness: number[];
  coverage: number[];
};

function avg(values: number[]): number | undefined {
  if (!values.length) return undefined;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function fmt(v: number | undefined, digits = 2): string {
  return v === undefined ? "n/a" : v.toFixed(digits);
}

function buildCsvRow(r: EvalRecord): string {
  const m = r.metrics;
  const j = r.judge;
  const fields = [
    r.queryId,
    r.category,
    fmt(m.recallAtK),
    fmt(m.mrr),
    fmt(m.keywordCoverage),
    m.citationFabrication.toString(),
    m.toolCallCount.toString(),
    j?.correctness !== undefined ? j.correctness.toString() : "n/a",
    j?.groundedness !== undefined ? j.groundedness.toString() : "n/a",
    j?.coverage !== undefined ? j.coverage.toString() : "n/a",
    j?.failureFlags.join("|") ?? "n/a",
    r.error ?? "",
  ];
  return fields.map((f) => `"${String(f).replace(/"/g, '""')}"`).join(",");
}

const CSV_HEADER =
  "id,category,recall_at_k,mrr,keyword_coverage,citation_fabrication,tool_calls," +
  "correctness,groundedness,coverage,failure_flags,error";

function collectStats(records: EvalRecord[]): Map<QueryCategory, CategoryStats> {
  const map = new Map<QueryCategory, CategoryStats>();
  for (const r of records) {
    if (!map.has(r.category)) {
      map.set(r.category, {
        n: 0,
        recallAtK: [],
        mrr: [],
        correctness: [],
        groundedness: [],
        coverage: [],
      });
    }
    const s = map.get(r.category)!;
    s.n++;
    if (r.metrics.recallAtK !== undefined) s.recallAtK.push(r.metrics.recallAtK);
    if (r.metrics.mrr !== undefined) s.mrr.push(r.metrics.mrr);
    if (r.judge?.correctness !== undefined) s.correctness.push(r.judge.correctness);
    if (r.judge?.groundedness !== undefined) s.groundedness.push(r.judge.groundedness);
    if (r.judge?.coverage !== undefined) s.coverage.push(r.judge.coverage);
  }
  return map;
}

function countFailureFlags(records: EvalRecord[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const r of records) {
    for (const flag of r.judge?.failureFlags ?? []) {
      counts.set(flag, (counts.get(flag) ?? 0) + 1);
    }
  }
  return counts;
}

function buildMarkdown(
  records: EvalRecord[],
  timestamp: string,
  chatModelId: string,
  judgeModelId: string,
): string {
  const stats = collectStats(records);
  const failureCounts = countFailureFlags(records);

  const categories: QueryCategory[] = ["retrieval", "lateral", "open-ended"];

  // Aggregate table
  const tableRows = categories
    .filter((c) => stats.has(c))
    .map((c) => {
      const s = stats.get(c)!;
      return (
        `| ${c} | ${s.n} | ${fmt(avg(s.recallAtK))} | ${fmt(avg(s.mrr))} | ` +
        `${fmt(avg(s.correctness), 1)} | ${fmt(avg(s.groundedness), 1)} | ${fmt(avg(s.coverage), 1)} |`
      );
    })
    .join("\n");

  // Failure mode counts
  const allFlags = [
    "hallucination",
    "fabricated_citation",
    "missed_required_fact",
    "asserted_forbidden_claim",
    "insufficient_grounding",
    "generic_response",
  ];
  const failureLines = allFlags
    .map((f) => `- ${f}: ${failureCounts.get(f) ?? 0}`)
    .join("\n");

  // Per-query sections
  const perQuerySections = records
    .map((r) => {
      const m = r.metrics;
      const j = r.judge;
      const metricLine = [
        m.recallAtK !== undefined ? `**Recall@k:** ${fmt(m.recallAtK)}` : null,
        m.mrr !== undefined ? `**MRR:** ${fmt(m.mrr)}` : null,
        j?.correctness !== undefined ? `**Correctness:** ${j.correctness}` : null,
        j?.groundedness !== undefined ? `**Groundedness:** ${j.groundedness}` : null,
        j?.coverage !== undefined ? `**Coverage:** ${j.coverage}` : null,
      ]
        .filter(Boolean)
        .join(" · ");

      const flags =
        j?.failureFlags.length ? j.failureFlags.join(", ") : "none";

      const cited =
        r.citedMeetingTitles.length
          ? r.citedMeetingTitles.join(", ")
          : "none";

      return [
        `### ${r.queryId} — ${r.category}`,
        `**Query:** ${r.query}`,
        metricLine || "",
        `**Tool calls:** ${m.toolCallCount}`,
        `**Cited meetings:** ${cited}`,
        r.error ? `**Error:** ${r.error}` : null,
        j?.rationale ? `**Judge rationale:** ${j.rationale}` : null,
        `**Failure flags:** ${flags}`,
      ]
        .filter((l) => l !== null)
        .join("\n");
    })
    .join("\n\n");

  return `# Eval Run — ${timestamp}

**Chat model:** \`${chatModelId}\` · **Judge model:** \`${judgeModelId}\` · **Queries:** ${records.length}

## Aggregate

| Category | n | Recall@k | MRR | Correctness | Groundedness | Coverage |
|---|---|---|---|---|---|---|
${tableRows}

## Failure mode counts

${failureLines}

## Per-query results

${perQuerySections}
`;
}

export function writeReport(opts: {
  records: EvalRecord[];
  outDir: string;
  timestamp: string;
  chatModelId: string;
  judgeModelId: string;
}): { csvPath: string; mdPath: string } {
  const { records, outDir, timestamp, chatModelId, judgeModelId } = opts;
  mkdirSync(outDir, { recursive: true });

  const csvPath = join(outDir, `${timestamp}-results.csv`);
  const csvRows = [CSV_HEADER, ...records.map(buildCsvRow)].join("\n");
  writeFileSync(csvPath, csvRows);

  const mdPath = join(outDir, `${timestamp}-report.md`);
  writeFileSync(mdPath, buildMarkdown(records, timestamp, chatModelId, judgeModelId));

  return { csvPath, mdPath };
}
