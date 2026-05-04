import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pLimit from "p-limit";
import type { EvalQuery, EvalRecord } from "./types";
import { runAll } from "./runner";
import { computeMetrics } from "./metrics";
import { judge } from "./judge";
import { writeReport } from "./report";
import { getChatModel, getJudgeModel } from "../lib/llm";
import { loadIndex } from "../lib/retrieval/loader";

const OUT_DIR = join("eval", "results");
const JUDGE_CONCURRENCY = 1;

async function main() {
  const queries: EvalQuery[] = JSON.parse(
    readFileSync("eval/queries.json", "utf8"),
  );
  console.log(`Loaded ${queries.length} queries.`);

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  mkdirSync(OUT_DIR, { recursive: true });

  // Phase 1: run the agent against all queries.
  console.log("Warming index...");
  await loadIndex();
  console.log("Index loaded.");
  const runs = await runAll(queries);

  // Write raw run JSON for debugging.
  const runPath = join(OUT_DIR, `${timestamp}-run.json`);
  writeFileSync(runPath, JSON.stringify(runs, null, 2));
  console.log(`Raw run written: ${runPath}`);

  // Phase 2: compute deterministic metrics.
  const queryMap = new Map(queries.map((q) => [q.id, q]));

  // Phase 3: judge all runs (concurrency-limited).
  console.log(`Running judge (concurrency=${JUDGE_CONCURRENCY})…`);
  const limit = pLimit(JUDGE_CONCURRENCY);
  const judgeResults = await Promise.all(
    runs.map((run) =>
      limit(async () => {
        const q = queryMap.get(run.queryId);
        if (!q || run.error) {
          // Skip judge for errored runs or unknown queries.
          return undefined;
        }
        try {
          process.stderr.write(`  judging ${run.queryId}…\n`);
          return await judge(q, run);
        } catch (e) {
          process.stderr.write(
            `  judge failed for ${run.queryId}: ${(e as Error).message}\n`,
          );
          return undefined;
        }
      }),
    ),
  );

  // Phase 4: assemble EvalRecords.
  const records: EvalRecord[] = runs.map((run, i) => {
    const q = queryMap.get(run.queryId)!;
    const metrics = computeMetrics(q, run);
    return {
      ...run,
      metrics,
      judge: judgeResults[i],
    };
  });

  // Phase 5: write CSV + Markdown report.
  const chatModel = getChatModel();
  const judgeModel = getJudgeModel();

  const { csvPath, mdPath } = writeReport({
    records,
    outDir: OUT_DIR,
    timestamp,
    chatModelId: chatModel.modelId,
    judgeModelId: judgeModel.modelId,
  });

  console.log(`Done.`);
  console.log(`  CSV:      ${csvPath}`);
  console.log(`  Report:   ${mdPath}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
