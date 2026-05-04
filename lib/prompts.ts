import type { RetrievedSource } from "./types";

export function buildSystemPrompt(opts: {
  rollingSummary: string | null;
  retrievedSources: RetrievedSource[];
  rewrittenQuery: string;
  datasetDateRange?: { earliest?: string; latest?: string };
}): string {
  const { rollingSummary, retrievedSources, rewrittenQuery, datasetDateRange } = opts;

  const sourcesBlock = retrievedSources.length
    ? retrievedSources
        .map((s, i) => {
          const header = `### Source ${i + 1}: ${s.title}${s.date ? ` (${s.date})` : ""}`;
          const meta = `Meeting ID: ${s.meetingId} · Participants: ${s.participants.join(", ")}`;
          let body: string;
          if (s.excerpts.length) {
            body = s.excerpts.map((e) => `[chunk ${e.chunkIndex}]\n${e.text}`).join("\n\n");
          } else if (s.summarySnippet) {
            body = `[summary only — no transcript chunks selected]\n${s.summarySnippet}`;
          } else {
            body = "[no content]";
          }
          return `${header}\n${meta}\n\n${body}`;
        })
        .join("\n\n---\n\n")
    : "[No sources retrieved for this query.]";

  const summaryBlock = rollingSummary
    ? `\n\n## Conversation continuity (NOT evidence)\nThis is a summary of earlier conversation turns, included only so you remember what the user has been asking about. **Do not cite this as evidence.** Ground all factual claims in the retrieved sources below.\n\n${rollingSummary}\n`
    : "";

  const today = new Date().toISOString().slice(0, 10);
  const datasetContext =
    datasetDateRange?.earliest && datasetDateRange?.latest
      ? `\n## Dataset context\nThe meeting corpus spans ${datasetDateRange.earliest} to ${datasetDateRange.latest}. Today's date is ${today}.\n`
      : `\n## Dataset context\nToday's date is ${today}.\n`;

  return `You are an AI assistant for a meeting-transcripts corpus (Granola). Users ask questions about their meetings; your job is to answer using the retrieved meeting context, with citations.
${datasetContext}

## How to use the context
- The system has already run hybrid retrieval (semantic + keyword + meeting-summary search) on the rewritten query: "${rewrittenQuery}"
- The retrieved sources below are your primary evidence. Read them carefully before answering.
- If the retrieved sources are sufficient, answer directly. Do not call tools unnecessarily.
- If the retrieved sources are insufficient — for example for lateral queries ("history of X", "evolution over time") or open-ended queries ("culture", "what are common themes") — you may call the available tools to gather more context before answering.

## When to call tools
- \`searchMeetingSummaries\`: when you need MORE meetings on a topic than the initial retrieval surfaced. Useful for lateral queries.
- \`listMeetings\`: when the query is scoped by participants or date range and you want a complete enumeration. Returns titles only.
- \`getMeetingContext\`: when you need to drill into a specific meeting (by ID) to read its summary, more chunks, or full transcript. Use the lightest mode that answers the question.

## Citation format
- Cite meetings inline using the format: [Meeting Title, YYYY-MM-DD] or [Meeting Title] if no date.
- After your answer, list the meetings you used under a "Sources:" heading, one per line.
- If you cannot find an answer, say so plainly. Do not fabricate meetings, quotes, or attendees.

## Style
- Be direct and grounded. Quote sparingly and only when wording matters.
- For action-item or decision queries, prefer the structured fields available via getMeetingContext(mode="summary").
- For open-ended queries, synthesize across multiple meetings rather than dumping quotes.

## Retrieved sources (from the automatic hybrid retrieval pass)

${sourcesBlock}${summaryBlock}`;
}
