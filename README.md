# Granola Meetings Agent

A multi-turn AI chat agent that retrieves and selects relevant context across a corpus of ~900 meeting transcripts.

The system is built as a **constrained tool-using RAG agent**: deterministic hybrid retrieval runs automatically on every turn, and the model retains the ability to call follow-up retrieval tools when the initial context isn't enough (lateral and open-ended queries). This trade keeps the common case predictable and inspectable while preserving agency where it actually matters.

## Architecture

```
User message
  │
  ▼
[1] Compress conversation history (rolling summary if > 6 turns / > 4k tokens)
  │
  ▼
[2] Rewrite latest message into standalone retrieval query (utility model)
  │
  ▼
[3] Hybrid retrieval — runs in parallel:
       ├── semanticSearch over chunks         (k=40, cosine)
       ├── keywordSearch over chunks (BM25)   (k=40)
       └── searchMeetingSummaries             (k=20, cosine over summary embeddings)
  │
  ▼
[4] Merge → normalize scores → group by meeting → metadata boosts → token-budget pack
  │
  ▼
[5] streamText with retrieved context in system prompt + tools available:
       ├── searchMeetingSummaries(query, filters)
       ├── listMeetings(filters)
       └── getMeetingContext(meetingId, mode)
  │
  ▼
Streamed answer with [Meeting Title, Date] citations
```

### What's deterministic vs. agentic

- **Deterministic, every turn**: query rewrite, hybrid retrieval, scoring, packing.
- **Agentic, when needed**: the model can call follow-up tools to search more meetings, drill into a specific one, or enumerate by metadata. The system prompt tells it to answer directly when initial context is sufficient.

This split is the central design decision. A fully autonomous loop would let the model choose every retrieval call, including whether to use BM25 or semantic — a real failure mode where it can forget BM25 on a proper-noun query and silently miss results. Forcing hybrid retrieval to run automatically removes that variance. Keeping tools available preserves the ability to iterate on lateral and open-ended queries that one-shot RAG handles poorly.

## Retrieval strategy

**Three retrieval surfaces** because the three query categories have genuinely different shapes:

| Query category | Example | What surfaces it |
|---|---|---|
| Retrieval | "What did Alex say about pricing?" | Keyword (proper noun), semantic |
| Lateral | "How has our relationship with Y evolved?" | Summary search + metadata listing + iteration |
| Open-ended | "What's the unspoken culture?" | Summary search + multiple model-issued queries |

**Scoring** combines normalized scores across surfaces:

```
final = 0.55 · semantic_norm + 0.30 · keyword_norm + 0.15 · summary_norm
        + 0.05 if title matches query
        + 0.05 if participant matches query
        + 0.05 if date prefix matches query
```

Each search's raw scores (cosine vs. BM25) live on different scales, so we min-max normalize within each list before combining. Weights are starting points; with the real dataset I'd tune empirically against held-out queries.

**Grouping by meeting** prevents the failure mode where the top-k chunks all come from one meeting and the second-best meeting is missed. We keep up to 8 meetings, up to 3 chunks per meeting, ordered by chunk index for narrative coherence, capped at 10k context tokens total.

## Chunking

- **Speaker-turn aware** — splits transcripts on speaker turns first, then accumulates ~700 token chunks with ~100 token overlap. Avoids the failure mode of cutting an utterance ("Sarah: I think pricing should be... [boundary] ...more enterprise-focused") in half.
- Falls back to paragraph splits when no speaker labels are detected.
- Long monologues split on sentence boundaries.
- Every chunk carries meeting metadata (id, title, date, participants, speakers in chunk).

## Meeting summaries

Generated once during ingestion via `npm run summarize`. **Structured JSON, not prose**:

```json
{
  "shortSummary": "...",
  "topics": ["...", "..."],
  "decisions": ["..."],
  "actionItems": [{"owner": "...", "task": "..."}],
  "openQuestions": ["..."]
}
```

The structured fields make queries like *"what were the action items?"* answerable directly via `getMeetingContext(mode="summary")` without re-reading the transcript. The prose `shortSummary` (combined with topics and decisions) is what gets embedded for `searchMeetingSummaries`. This is what unlocks lateral queries — you can find meetings whose transcripts don't lexically match the query but whose *topic* matches.

## Context management

**Two layers**, both explicit in the design:

1. **Per-turn context budget** — retrieval is capped at 8 meetings × 3 chunks × 10k tokens. The agent re-retrieves on every turn rather than carrying retrieved context across turns.
2. **Rolling conversation summary** — when history exceeds 6 turns or 4k tokens, older turns are compressed into a continuity summary. The system prompt is **explicit** that this summary is for continuity only, not evidence: factual claims must be grounded in retrieved sources, never the summary.

## Trade-offs

| Decision | Chose | Why | Alt I'd try with more time |
|---|---|---|---|
| Retrieval mode selection | Hybrid runs automatically | Model can forget to use BM25 on proper-noun queries; auto-hybrid is strictly more reliable | Adaptive weights based on query classification |
| Agent autonomy | Constrained (tools available, but pre-retrieval is fixed) | Take-home demo needs predictability; hardest queries still need iteration | Compare against full Plan-and-Execute on lateral queries |
| Storage | In-memory JSONL index | At ~900 meetings the corpus is ~150MB; saves an hour of pgvector setup | pgvector or Pinecone for >10k meetings or production |
| Storage access mode | Public Vercel Blob | Appropriate for this take-home demo: the dataset is provided by Granola for this purpose, the random Blob subdomain is not discoverable, and the data is already served via the chat UI to anyone with the deployed URL. For a production system serving real customer transcripts this would be private Blob with signed URLs or a fetch-through API route — the loader's fetch path is already the right shape for either approach. | Private Blob + signed URLs or fetch-through API route |
| Embeddings | OpenAI `text-embedding-3-small` | Cheap, fast, good enough; stable across providers | Voyage / Cohere reranking on top |
| Summary format | Structured JSON | Same generation cost as prose, much more useful for filter-style queries | Add per-meeting topic embeddings for finer summary search |
| Chunk size | 700 tokens, 100 overlap, speaker-aware | Empirically reasonable for transcripts | Tune empirically on held-out queries |
| Conversation memory | Rolling summary | Simpler than retrieval-over-history | Retrieve relevant prior turns by embedding similarity |
| Re-ranker | None | Latency + complexity; out of scope for 4 hours | Cross-encoder over top-30 candidates |
| Diversity in retrieval | Group-by-meeting only | Cheap and effective | MMR (maximal marginal relevance) for open-ended queries |

## What I'd improve with more time

These are architectural and production-readiness improvements, not eval-driven priorities (those are in the Evaluation section below).

1. **Cross-encoder reranker** over the top ~30 candidates before packing. Latency cost ~150ms; quality win usually material.
2. **Postgres + pgvector** as the storage backend. Retrieval is already isolated behind an interface; the swap is a single-file change.
3. **Per-meeting topic embeddings** so `searchMeetingSummaries` can match on individual topics instead of one blended embedding.
4. **Streaming citations into the UI** with hover-previews of the source excerpt (currently citations are inline markdown, sources are in the right panel).
5. **Auth and tenant isolation** for production deployment — the current system has no user identity or per-tenant access controls. The retrieval interface is already the right shape for a fetch-through API route with auth checks.
6. **Map-reduce summarization** for transcripts that exceed the context limit — currently long transcripts are truncated before summarization. A map-reduce pass (summarize in chunks, then merge) would fix this for outlier meetings.
7. **Tool: related meetings** — given a meeting ID, return others with shared participants or topics. Useful for "what else has come up around this".
8. **Dataset-shape inspection step** automated — currently `npm run inspect:data` is manual; could auto-detect and warn on adapter mismatches.

## The hardest part

**Open-ended queries** like "what's the unspoken culture of Granola?" — there's no clean retrieval target. The current approach: agent issues multiple semantic searches via `searchMeetingSummaries` with reformulated queries, dedupes by meeting_id. The eval showed this works well when the agent iterates (`open-01`: 6 tool calls, scored 5/5/5), but breaks down when the agent treats initial retrieval as sufficient without iterating (`open-02`: 0 tool calls, hallucination flagged). With more time I'd add topic clustering across the corpus and a "scan-and-summarize" tool that samples meetings broadly to reduce reliance on the agent correctly self-assessing coverage.

## Evaluation

The system is evaluated against 6 hand-labeled queries spanning the three categories the brief calls out: retrieval, lateral, and open-ended. This is a directional smoke test, not a statistically robust benchmark; the goal is to surface concrete failure modes before tuning. The harness in `eval/`:

- Computes recall@k and MRR against labeled expected meeting IDs (retrieval and lateral)
- Uses an LLM-as-judge with per-category rubrics for correctness, groundedness, and coverage (the latest run used chat: GPT-5.5, judge: Claude Sonnet 4.6 via env-configured model settings)
- Tracks specific failure modes: hallucination, fabricated citation, missed required fact, asserted forbidden claim, insufficient grounding, generic response

Run with `npm run eval`. Results land in `eval/results/<timestamp>-report.md` and `.csv`.

### Latest results

Most recent local run, 2026-05-04T14:29:07Z:

| Category | n | Recall@k | MRR | Correctness | Groundedness | Coverage |
|---|---|---|---|---|---|---|
| retrieval | 2 | 1.00 | 0.60 | 4.5 | 4.5 | n/a |
| lateral | 2 | 0.00 | n/a | 4.5 | 4.0 | 4.5 |
| open-ended | 2 | n/a | n/a | 4.5 | 4.0 | 5.0 |

### What the eval revealed

Three findings worth flagging explicitly, because the eval was built to surface this kind of thing:

**1. Lateral retrieval misses on multi-meeting topics, and tool-use partially recovers.** On both lateral queries, the deterministic pre-retrieval pass returned Recall@k = 0 against the labeled meeting set. The agent then called `searchMeetingSummaries` six times each: it recovered the Deepgram arc well, but only partially recovered the SOC 2 arc. This is the constrained-tool-using design mostly working as intended — pre-retrieval is conservative, tools are the recovery path — but ideally pre-retrieval would surface obvious title matches like "Deepgram" without needing the model to iterate. The likely fix is a stronger title-and-topic boost in the meeting-level scoring; this is the kind of weight tuning the harness was built to validate.

**2. `open-02` shows tool underuse leading to hallucination.** When the agent decided initial retrieval was sufficient, it answered from those 8 meetings without iterating — even though the query ("common enterprise customer concerns") would benefit from broader sampling. The judge flagged hallucinated attributions. By contrast, `open-01` triggered six tool calls and scored well. The pattern suggests the system prompt should push harder for tool use on broad/synthesis queries.

**3. The SOC 2 lateral query (`lat-02`) mixed relevant security meetings with weaker sales-mention evidence.** The answer covered several useful internal/security meetings, but it also cited customer/sales calls where SOC 2 came up in passing and missed expected parts of the arc around Tradecraft, HackerOne, and the Workstreet pentest selection. The fix is either better metadata to distinguish internal-strategy meetings from sales-mention meetings (e.g. a meeting-type field), or a system-prompt instruction about preferring internal meetings for "story of X" queries.

### Methodology notes

The harness itself went through two iterations during development:
- An early run revealed a `streamText` hanging issue in the runner. Fixed by switching to `generateText` — the eval has no UI consumer and doesn't need streaming.
- The judge prompt was tuned to receive larger source excerpts (1500 chars vs. the initial 200) after the first complete run showed groundedness scores were artificially low due to evidence truncation. Anthropic rate limits then required dropping judge concurrency from 3 to 1.

These iterations are part of why the eval matters — building it surfaced bugs that pure manual testing would have missed.

### What the eval surfaced as next-fix priorities

These are concrete and evidence-backed by the run above — not aspirational:

- **Stronger title and topic boosts in pre-retrieval scoring.** The `lat-01` Deepgram query had four meetings whose titles contain "Deepgram"; none made the top 8 in initial retrieval (Recall@k = 0). The current title boost only fires when the full meeting title is a substring of the query, which almost never happens. Match the other direction (any distinctive title token appearing in the query) and weight it higher.
- **System-prompt nudge to iterate on broad queries.** `open-02` got 0 tool calls and hallucinated; `open-01` got 6 tool calls and scored 5/4/5. The agent isn't reliably recognizing when initial retrieval is insufficient for category-level questions. A prompt instruction like "for broad questions spanning many meetings, search for additional meetings before answering" would likely close that gap.
- **Meeting-type metadata to distinguish internal-strategy from sales-mention meetings.** `lat-02` mixed relevant security meetings with sales calls that mention SOC 2 in passing because nothing in the index distinguishes internal SOC 2 work meetings from customer calls where SOC 2 came up. A meeting-type field added during summary generation would let lateral queries about internal work filter out weaker sales mentions.
- **Larger eval set with held-out splits.** Six queries surfaces direction but isn't enough to tune retrieval weights without overfitting. Twelve to twenty queries with a 50/50 dev/holdout split would let retrieval changes be validated on unseen queries.
- **Variance estimation.** At n=6, single noisy runs skew the aggregate. Running each query 3x and reporting a mean with confidence interval would make week-over-week comparisons meaningful.

## Setup

```bash
# 1. Install
npm install

# 2. Configure
cp .env.example .env
# Set ANTHROPIC_API_KEY (and/or OPENAI_API_KEY).
# OPENAI_API_KEY is required for embeddings either way.
# Set LLM_PROVIDER=claude (default) or openai.

# 3. Place dataset
# The repo expects the Granola export shape:
#   data/raw/data.json         (dict of meetings keyed by string indices)
#   data/raw/transcripts.json  (array of {meeting_id, transcript})
# Joined on data['*'].id ↔ transcripts[*].meeting_id.
# If your dataset uses a different shape, update scripts/datasetAdapter.ts —
# it's the single point of change.

# 4. Validate the adapter & chunker without making any API calls (recommended)
npm run validate
# Should report ~897 meetings, ~8000 chunks, no chunking errors.

# 5. Ingest — chunks, embeds, builds BM25 (resumable, ~$0.10 for embeddings)
npm run ingest

# 6. Generate meeting summaries (resumable, ~900 utility-model calls)
npm run summarize

# 7. Run
npm run dev
```

## Verified against the real dataset

The deterministic parts of the pipeline (adapter → chunking → BM25 tokenization) are validated against the actual ~900-meeting Granola export. Reported statistics:

- **897 meetings** yielded from the export (1 sentinel `_metadata` entry skipped, plus a tiny number of empty-content records).
- **~8,000 chunks** total at 700-token target. Median chunk size 679 tokens, p90 701, max 787 — clean distribution after speaker-aware splitting.
- **Speaker turns detected** in ~80% of transcripts. Common labels: `Me:` / `Them:` (Granola's two-party shorthand, ~14k each), `Speaker A/B/C:` (assemblyai multi-speaker output).
- **Embedding cost** projection: ~$0.10 at OpenAI `text-embedding-3-small` rates.


## Stack

- **Frontend**: Next.js 15 (App Router), React 19, Tailwind, Vercel AI SDK `useChat`
- **Backend**: Next.js API route, AI SDK `streamText` + `createDataStreamResponse` for in-stream source delivery
- **LLM**: env-switchable chat and judge models via `LLM_PROVIDER` / model settings; the latest eval used GPT-5.5 for chat and Claude Sonnet 4.6 for judging
- **Embeddings**: OpenAI `text-embedding-3-small`
- **Indexing**: in-memory JSONL + hand-rolled BM25
- **Deployment**: Vercel (the JSONL files live in the repo; total size depends on dataset)

## Project layout

```
app/
  api/chat/route.ts        # orchestrates rewrite → retrieve → stream
  page.tsx                 # entry
  layout.tsx
  globals.css
components/
  Chat.tsx                 # main chat component, useChat
  Message.tsx              # bubbles + tool-call indicators
  SourcePanel.tsx          # right-side retrieved-context panel
lib/
  types.ts                 # core domain types
  llm.ts                   # provider abstraction (Claude | OpenAI)
  prompts.ts               # system prompt builder
  chunking.ts              # speaker-turn-aware chunking
  conversation/
    rewriteQuery.ts        # standalone-query rewriter
    summarizeHistory.ts    # rolling conversation summary
  retrieval/
    bm25.ts                # in-memory BM25
    loader.ts              # in-memory index loader (singleton)
    semantic.ts            # cosine over embeddings
    keyword.ts             # BM25 wrapper
    index.ts               # retrieveContext, listMeetingsByMetadata, getMeetingContext
  agent/
    tools.ts               # AI SDK tool defs for follow-up retrieval
scripts/
  datasetAdapter.ts        # the ONE place to update for a new dataset shape
  inspectDataset.ts        # `npm run inspect:data`
  ingest.ts                # `npm run ingest`  — chunks, embeds, BM25
  generateSummaries.ts     # `npm run summarize` — structured summaries + embeddings
data/
  raw/                     # your dataset goes here
  processed/               # chunks.jsonl, embeddings, BM25 index
```

## Notes on AI-assisted development

This project was built with substantial AI assistance (Claude Code). Notable patterns:
- The architectural framing (constrained tool-using RAG vs. fully autonomous loop) was a back-and-forth with another model (ChatGPT) acting as a critic on an earlier plan. The final design pulls the best from both: automatic hybrid retrieval (deterministic) + tools available for follow-up (agentic when it helps).
- I implemented the BM25, the chunking heuristics, and the merge/score/pack logic with line-by-line review — those are the components that most affect quality and are hardest to debug if generated quickly.
- The dataset adapter is intentionally hand-friendly: one function, clearly commented, designed to be the single point of change when the real Granola dataset is wired up.
