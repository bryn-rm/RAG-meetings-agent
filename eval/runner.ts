import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateText, type CoreMessage } from "ai";
import type { EvalQuery, RunResult, RetrievedSourceLite, ToolInvocation, ToolResult } from "./types";
import { getChatModel } from "../lib/llm";
import { rewriteToStandaloneQuery } from "../lib/conversation/rewriteQuery";
import { retrieveContext } from "../lib/retrieval/index";
import { buildSystemPrompt } from "../lib/prompts";
import { agentTools } from "../lib/agent/tools";

const QUERY_TIMEOUT_MS = 180_000;

// Extract [Title, YYYY-MM-DD] and [Title] patterns from the answer.
function extractCitedTitles(answer: string): string[] {
  const regex = /\[([^\]]+?)(?:,\s*\d{4}-\d{2}-\d{2})?\]/g;
  const titles: string[] = [];
  let match;
  while ((match = regex.exec(answer)) !== null) {
    titles.push(match[1].trim());
  }
  return [...new Set(titles)];
}

async function runQuery(q: EvalQuery): Promise<RunResult> {
  const start = Date.now();
  const messages: CoreMessage[] = [{ role: "user", content: q.query }];

  const t0 = Date.now();
  const rewrittenQuery = await rewriteToStandaloneQuery(messages);
  process.stderr.write(`  rewrite: ${Date.now() - t0}ms\n`);

  const t1 = Date.now();
  const sources = await retrieveContext(rewrittenQuery, {
    semanticK: 40,
    keywordK: 40,
    summaryK: 20,
    maxMeetings: 8,
    maxChunksPerMeeting: 3,
    maxTokens: 10_000,
  });
  process.stderr.write(`  retrieve: ${Date.now() - t1}ms\n`);

  const retrievedSources: RetrievedSourceLite[] = sources.map((s) => ({
    meetingId: s.meetingId,
    title: s.title,
    date: s.date,
    score: s.score,
    chunkCount: s.excerpts.length,
    excerptSnippets: s.excerpts.map((e) => e.text.slice(0, 1500)),
  }));

  const system = buildSystemPrompt({
    rollingSummary: null,
    retrievedSources: sources,
    rewrittenQuery,
  });

  const t2 = Date.now();
  const result = await generateText({
    model: getChatModel(),
    system,
    messages,
    tools: agentTools,
    maxSteps: 5,
    temperature: 0.3,
  });
  process.stderr.write(`  generate: ${Date.now() - t2}ms (${result.steps.length} steps)\n`);

  const finalText = result.text;
  const allSteps = result.steps;

  const toolCalls: ToolInvocation[] = allSteps.flatMap((step) =>
    step.toolCalls.map((tc) => ({
      name: tc.toolName,
      args: tc.args as unknown,
    })),
  );

  // Pair each tool call with its result by matching on toolCallId.
  const toolResults: ToolResult[] = allSteps.flatMap((step) => {
    const resultMap = new Map(
      step.toolResults.map((tr) => [tr.toolCallId, tr.result]),
    );
    return step.toolCalls.map((tc) => ({
      toolName: tc.toolName,
      args: tc.args as unknown,
      result: resultMap.get(tc.toolCallId) ?? null,
    }));
  });

  const citedMeetingTitles = extractCitedTitles(finalText);

  return {
    queryId: q.id,
    category: q.category,
    query: q.query,
    rewrittenQuery,
    retrievedSources,
    finalAnswer: finalText,
    toolCalls,
    toolResults,
    citedMeetingTitles,
    durationMs: Date.now() - start,
  };
}

export async function runAll(queries: EvalQuery[]): Promise<RunResult[]> {
  const results: RunResult[] = [];

  for (let i = 0; i < queries.length; i++) {
    const q = queries[i];
    process.stderr.write(
      `[${i + 1}/${queries.length}] ${q.id} ${q.category} — running...\n`,
    );

    try {
      const timeout = new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error(`Query ${q.id} timed out after ${QUERY_TIMEOUT_MS / 1000}s`)),
          QUERY_TIMEOUT_MS,
        ),
      );
      const run = await Promise.race([runQuery(q), timeout]);
      results.push(run);
      process.stderr.write(
        `  done in ${(run.durationMs / 1000).toFixed(1)}s · ${run.toolCalls.length} tool calls\n`,
      );
    } catch (e) {
      const msg = (e as Error).message;
      process.stderr.write(`  ERROR: ${msg}\n`);
      results.push({
        queryId: q.id,
        category: q.category,
        query: q.query,
        rewrittenQuery: q.query,
        retrievedSources: [],
        finalAnswer: "",
        toolCalls: [],
        toolResults: [],
        citedMeetingTitles: [],
        durationMs: 0,
        error: msg,
      });
    }
  }

  return results;
}

// Standalone entry point: run all queries and write the raw run JSON.
export async function main(queries: EvalQuery[], outDir: string, timestamp: string): Promise<void> {
  const runs = await runAll(queries);
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, `${timestamp}-run.json`);
  writeFileSync(outPath, JSON.stringify(runs, null, 2));
  console.log(`Run complete. Raw results: ${outPath}`);
}
