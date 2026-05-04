import { generateObject } from "ai";
import { z } from "zod";
import type { EvalQuery, RunResult, JudgeScores } from "./types";
import { getJudgeModel } from "../lib/llm";

const FailureFlagEnum = z.enum([
  "hallucination",
  "fabricated_citation",
  "missed_required_fact",
  "asserted_forbidden_claim",
  "insufficient_grounding",
  "generic_response",
]);

// Single schema — coverage is optional and omitted for retrieval via the system prompt.
const JudgeOutputSchema = z.object({
  correctness: z.number().int().min(1).max(5),
  groundedness: z.number().int().min(1).max(5),
  coverage: z.number().int().min(1).max(5).optional(),
  rationale: z.string().describe("2-3 sentences explaining each score and citing evidence."),
  failureFlags: z.array(FailureFlagEnum),
});

// ─── Per-category system prompts ────────────────────────────────────────────

const RETRIEVAL_SYSTEM = `You are an evaluation judge for a RAG system that answers questions about meeting transcripts.

You are evaluating a RETRIEVAL query — one with a specific, factual answer.

## Correctness (1–5)
5: Directly and accurately answers with the labeled facts; no significant errors.
4: Mostly correct with a minor omission or slight imprecision.
3: Partially correct — missing a key labeled fact, or adds noise alongside correct info.
2: Partially answers but with a material error or missing most key facts.
1: Wrong, missing, or fabricates key information.

## Groundedness (1–5)
5: Every specific factual claim is supported by the text of the retrieved sources.
4: Most claims supported; one minor unsupported detail.
3: Several claims have weak or no support in the retrieved sources.
2: Many claims unsupported; the answer goes significantly beyond the retrieved sources.
1: Significant unsupported claims or fabrications.

## Instructions
- Score each dimension independently. Do not anchor groundedness to correctness.
- Treat the retrieved sources AND tool evidence as the agent's available evidence pool. Claims grounded in either are grounded.
- If you flag fabricated_citation or hallucination, quote the specific text from the answer that triggered it in your rationale.
- Default to lower scores when uncertain. A 5 means clearly excellent, not 'good enough'.
- Do NOT provide a coverage score — it is not applicable for retrieval queries.`;

const LATERAL_SYSTEM = `You are an evaluation judge for a RAG system that answers questions about meeting transcripts.

You are evaluating a LATERAL query — one that requires synthesizing information across multiple meetings over time.

## Correctness (1–5)
5: Synthesizes accurately across the labeled meetings with a clear chronological arc; covers key facts from the expected meetings.
4: Covers most key meetings and facts; minor omissions or slight chronological imprecision.
3: Covers some expected meetings but misses key ones or milestones; too superficial.
2: Only covers one or two meetings, or misses the chronological arc entirely.
1: Fails to synthesize, repeats only one meeting, or contains significant fabrications.

## Groundedness (1–5)
5: Every specific claim sources to a cited meeting in the retrieved sources.
4: Most claims sourced; one or two unsupported details.
3: A meaningful fraction of claims lack clear sourcing.
2: Many claims unsupported or fabricated.
1: Significant unsupported claims or fabrications throughout.

## Coverage (1–5)
5: References the majority of expected meetings explicitly (by name or date).
4: References most expected meetings.
3: References some expected meetings but misses several key ones.
2: References only one or two of the expected meetings.
1: References few or none of the expected meetings.

## Instructions
- Score each dimension independently. Do not anchor groundedness to correctness.
- Treat the retrieved sources AND tool evidence as the agent's available evidence pool. Claims grounded in either are grounded.
- If you flag fabricated_citation or hallucination, quote the specific text from the answer that triggered it in your rationale.
- Default to lower scores when uncertain. A 5 means clearly excellent, not 'good enough'.
- Provide a coverage score for this lateral query.`;

const OPEN_ENDED_SYSTEM = `You are an evaluation judge for a RAG system that answers questions about meeting transcripts.

You are evaluating an OPEN-ENDED query — one that requires broad synthesis to identify themes, patterns, or culture.

## Correctness (1–5)
5: Identifies 3+ distinct, well-grounded themes each backed by specific cited meetings; insightful and specific.
4: Identifies 2+ themes with good grounding; mostly specific.
3: Identifies themes but answers are generic or thinly grounded in specific meeting content.
2: Mostly generic claims with little specific grounding.
1: Vague, incorrect, or unsupported characterizations.

## Groundedness (1–5)
5: Every claim is backed by a specific cited meeting; no unattributed broad characterizations.
4: Most claims backed by specific meetings; one or two unsupported details.
3: A meaningful fraction of claims lack specific meeting grounding.
2: Many claims unattributed or fabricated.
1: Significant unsupported claims; mostly vague statements.

## Coverage (1–5)
5: Spans 3+ distinct meeting titles cited explicitly; draws from diverse meeting types or time periods.
4: Spans 2–3 distinct meetings with some diversity.
3: References some meetings but clusters in one type or period.
2: References only one or two distinct meetings.
1: No specific meetings cited, or heavily clusters in a single meeting.

## Instructions
- Score each dimension independently. Do not anchor groundedness to correctness.
- Treat the retrieved sources AND tool evidence as the agent's available evidence pool. Claims grounded in either are grounded.
- If you flag fabricated_citation or hallucination, quote the specific text from the answer that triggered it in your rationale.
- Default to lower scores when uncertain. A 5 means clearly excellent, not 'good enough'.
- Provide a coverage score for this open-ended query.`;

function systemPromptFor(category: EvalQuery["category"]): string {
  if (category === "retrieval") return RETRIEVAL_SYSTEM;
  if (category === "lateral") return LATERAL_SYSTEM;
  return OPEN_ENDED_SYSTEM;
}

// ─── User prompt builder ─────────────────────────────────────────────────────

function formatToolEvidence(run: RunResult): string {
  if (!run.toolResults.length) return "";
  const lines = run.toolResults.map((tr, i) => {
    const args = JSON.stringify(tr.args, null, 2);
    let resultPreview: string;
    if (Array.isArray(tr.result)) {
      const items = (tr.result as Array<{ title?: string; meetingId?: string; date?: string }>)
        .map((m) => `  - ${m.title ?? m.meetingId ?? "unknown"}${m.date ? ` (${m.date})` : ""}`)
        .join("\n");
      resultPreview = `[\n${items}\n]`;
    } else if (typeof tr.result === "string") {
      resultPreview = tr.result.slice(0, 1500) + (tr.result.length > 1500 ? "…" : "");
    } else {
      resultPreview = JSON.stringify(tr.result, null, 2).slice(0, 1500);
    }
    return `### Tool call ${i + 1}: ${tr.toolName}\nArgs: ${args}\nReturned: ${resultPreview}`;
  });
  return `\n## Tool evidence\n\nThe agent called these tools after seeing the initial sources:\n\n${lines.join("\n\n")}`;
}

function buildUserPrompt(query: EvalQuery, run: RunResult): string {
  const sourcesBlock = run.retrievedSources
    .map((s, i) => {
      const header = `Source ${i + 1}: ${s.title}${s.date ? ` (${s.date})` : ""}`;
      const snippets = s.excerptSnippets
        ?.map((snip) => `  "${snip}${snip.length >= 1500 ? "…" : ""}"`)
        .join("\n");
      return snippets ? `${header}\n${snippets}` : header;
    })
    .join("\n\n");

  const rubricBlock = [
    `Correctness rubric: ${query.rubric.correctness}`,
    query.rubric.requiredFacts.length
      ? `Required facts: ${query.rubric.requiredFacts.join("; ")}`
      : null,
    query.rubric.forbiddenClaims.length
      ? `Forbidden claims: ${query.rubric.forbiddenClaims.join("; ")}`
      : null,
  ]
    .filter(Boolean)
    .join("\n");

  const expectedBlock =
    query.expectedMeetingIds.length > 0
      ? `\n## Expected meetings (${query.expectedMeetingIds.length} labeled)\n${query.expectedMeetingIds.join(", ")}\n`
      : "";

  const toolEvidenceBlock = formatToolEvidence(run);

  return `## Query
${query.query}

## Rubric
${rubricBlock}
${expectedBlock}
## Retrieved sources (${run.retrievedSources.length} total)
${sourcesBlock || "(none retrieved)"}
${toolEvidenceBlock}
## Agent's answer
${run.finalAnswer || "(empty — agent errored)"}`;
}

// ─── Public API ──────────────────────────────────────────────────────────────

export async function judge(query: EvalQuery, run: RunResult): Promise<JudgeScores> {
  const { object } = await generateObject({
    model: getJudgeModel(),
    schema: JudgeOutputSchema,
    system: systemPromptFor(query.category),
    prompt: buildUserPrompt(query, run),
  });

  return {
    correctness: object.correctness,
    groundedness: object.groundedness,
    coverage: object.coverage,
    rationale: object.rationale,
    failureFlags: object.failureFlags as string[],
  };
}
