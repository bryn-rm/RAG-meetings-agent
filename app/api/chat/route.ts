import {
  streamText,
  type CoreMessage,
  convertToCoreMessages,
  createDataStreamResponse,
} from "ai";
import { z } from "zod";
import { getChatModel } from "@/lib/llm";
import { rewriteToStandaloneQuery } from "@/lib/conversation/rewriteQuery";
import { compressHistory } from "@/lib/conversation/summarizeHistory";
import { retrieveContext } from "@/lib/retrieval";
import { buildSystemPrompt } from "@/lib/prompts";
import { agentTools } from "@/lib/agent/tools";
import { loadIndex } from "@/lib/retrieval/loader";

// Computed once per serverless instance — stable for the lifetime of the index.
let _datasetDateRange: { earliest?: string; latest?: string } | null = null;
async function getDatasetDateRange(): Promise<{ earliest?: string; latest?: string }> {
  if (_datasetDateRange) return _datasetDateRange;
  const idx = await loadIndex();
  let earliest: string | undefined;
  let latest: string | undefined;
  for (const s of idx.summaries.values()) {
    if (!s.date) continue;
    if (!earliest || s.date < earliest) earliest = s.date;
    if (!latest || s.date > latest) latest = s.date;
  }
  _datasetDateRange = { earliest, latest };
  return _datasetDateRange;
}

const RequestSchema = z
  .object({
    messages: z
      .array(
        z.object({
          role: z.enum(["user", "assistant"]),
          content: z.string(),
        }),
      )
      .min(1, "at least one message required"),
    rollingSummary: z.string().nullable().optional(),
  })
  .refine(
    (data) => data.messages[data.messages.length - 1].role === "user",
    "last message must be from user",
  );

export const maxDuration = 60;

export async function POST(req: Request) {
  const parsed = RequestSchema.safeParse(await req.json());
  if (!parsed.success) {
    return new Response(
      JSON.stringify({ error: "Invalid request", details: parsed.error.flatten() }),
      { status: 400, headers: { "content-type": "application/json" } },
    );
  }
  const { messages: rawMessages, rollingSummary: prevSummary } = parsed.data;

  const coreMessages: CoreMessage[] = convertToCoreMessages(
    rawMessages.map((m) => ({
      role: m.role as "user" | "assistant",
      content: m.content,
    })),
  );

  return createDataStreamResponse({
    execute: async (dataStream) => {
      // 1. Compress older history if it's getting long.
      const { rollingSummary, recentMessages } = await compressHistory(
        coreMessages,
        prevSummary || null,
      );

      // 2. Rewrite the latest user message into a standalone retrieval query.
      const rewrittenQuery = await rewriteToStandaloneQuery(recentMessages);
      dataStream.writeData({ type: "rewritten-query", query: rewrittenQuery });

      // 3. Run automatic hybrid retrieval BEFORE the model sees anything.
      const sources = await retrieveContext(rewrittenQuery, {
        semanticK: 40,
        keywordK: 40,
        summaryK: 20,
        maxMeetings: 8,
        maxChunksPerMeeting: 3,
        maxTokens: 10_000,
      });

      // Push sources to the client immediately so the side panel can render
      // before the model finishes generating.
      // Strip undefineds — Vercel AI SDK's JSONValue type doesn't allow them.
      dataStream.writeData({
        type: "sources",
        sources: sources.map((s) => {
          const out: Record<string, unknown> = {
            meetingId: s.meetingId,
            title: s.title,
            participants: s.participants,
            score: Number(s.score.toFixed(3)),
            excerpts: s.excerpts.map((e) => ({
              chunkIndex: e.chunkIndex,
              text: e.text,
            })),
            matchedBySummary: s.matchedBySummary,
          };
          if (s.date) out.date = s.date;
          if (s.summarySnippet) out.summarySnippet = s.summarySnippet;
          return out;
        }) as never,
      });

      if (rollingSummary) {
        dataStream.writeData({ type: "rolling-summary", summary: rollingSummary });
      }

      // 4. Build the system prompt with retrieved context baked in.
      const datasetDateRange = await getDatasetDateRange();
      const system = buildSystemPrompt({
        rollingSummary,
        retrievedSources: sources,
        rewrittenQuery,
        datasetDateRange,
      });

      // 5. Stream the response. Tools are available for follow-up retrieval.
      const result = streamText({
        model: getChatModel(),
        system,
        messages: recentMessages,
        tools: agentTools,
        maxSteps: 5,
        temperature: 0.3,
      });

      result.mergeIntoDataStream(dataStream);
    },
    onError: (error) => {
      const msg = error instanceof Error ? error.message : "Unknown error";
      console.error("[/api/chat] error:", msg);
      return `Error: ${msg}`;
    },
  });
}
