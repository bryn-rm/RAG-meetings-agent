import { tool } from "ai";
import { z } from "zod";
import {
  retrieveContext,
  listMeetingsByMetadata,
  getMeetingContext,
} from "../retrieval";

// Tools exposed to the model for follow-up retrieval after the automatic pass.
// Note: semanticSearch and keywordSearch are intentionally NOT exposed —
// they run automatically pre-turn so the model can't forget either one.

export const agentTools = {
  searchMeetingSummaries: tool({
    description:
      "Search across meeting-level summaries for additional meetings on a topic. " +
      "Use this when the initial retrieval didn't surface enough meetings, especially " +
      "for lateral queries about a topic, project, or relationship over time. " +
      "Returns meeting summaries with their IDs.",
    parameters: z.object({
      query: z.string().describe("Topic or theme to search summaries for"),
      k: z.number().int().min(1).max(20).default(8),
      dateFrom: z.string().optional().describe("ISO date (YYYY-MM-DD)"),
      dateTo: z.string().optional().describe("ISO date (YYYY-MM-DD)"),
      participants: z.array(z.string()).optional(),
    }),
    execute: async ({ query, k, dateFrom, dateTo, participants }) => {
      const sources = await retrieveContext(query, {
        semanticK: 0, // skip chunk semantic — we want summary-level breadth
        keywordK: 0,
        summaryK: k,
        maxMeetings: k,
        maxChunksPerMeeting: 0,
        maxTokens: 4000,
        filters: { dateFrom, dateTo, participants },
      });
      // Re-fetch summaries directly so we always return the structured info.
      return sources.map((s) => ({
        meetingId: s.meetingId,
        title: s.title,
        date: s.date,
        participants: s.participants,
        summary: s.summarySnippet,
      }));
    },
  }),

  listMeetings: tool({
    description:
      "List meetings filtered by metadata only — participants, date range, or title substring. " +
      "No relevance ranking. Useful for time-scoped or person-scoped enumeration like " +
      '"all meetings with Alex in Q1" or "all GTM weekly meetings". Returns titles, dates, and IDs.',
    parameters: z.object({
      participants: z.array(z.string()).optional(),
      dateFrom: z.string().optional(),
      dateTo: z.string().optional(),
      titleContains: z.string().optional(),
      limit: z.number().int().min(1).max(50).default(20),
    }),
    execute: async (args) => {
      return listMeetingsByMetadata(args);
    },
  }),

  getMeetingContext: tool({
    description:
      "Fetch a specific meeting's content. Modes: " +
      "'summary' returns the structured summary (topics, decisions, action items, open questions); " +
      "'relevant_chunks' returns chunks scored against an optional query within that meeting; " +
      "'full_transcript' returns the entire transcript (use only for short meetings or when truly needed).",
    parameters: z.object({
      meetingId: z.string(),
      mode: z.enum(["summary", "relevant_chunks", "full_transcript"]),
      query: z
        .string()
        .optional()
        .describe("Required for 'relevant_chunks' mode to score against"),
    }),
    execute: async ({ meetingId, mode, query }) => {
      const result = getMeetingContext(meetingId, mode, query);
      if (!result) return { error: `Meeting ${meetingId} not found` };
      return result;
    },
  }),
};
