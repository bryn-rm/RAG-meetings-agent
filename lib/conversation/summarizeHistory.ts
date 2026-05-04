import { generateText } from "ai";
import type { CoreMessage } from "ai";
import { getUtilityModel } from "../llm";
import { countTokensApprox } from "../tokenCountApprox";

// Keep the most recent N turns verbatim and summarize everything before that.
// The summary is for continuity only — the system prompt makes clear it's not evidence.

const KEEP_RECENT_TURNS = 6;
const TRIGGER_TOKEN_THRESHOLD = 4000;

export type CompressedHistory = {
  rollingSummary: string | null;
  recentMessages: CoreMessage[];
};

function approxTokens(messages: CoreMessage[]): number {
  let total = 0;
  for (const m of messages) {
    const text =
      typeof m.content === "string"
        ? m.content
        : m.content
            .filter((p) => p.type === "text")
            .map((p: { type: string; text?: string }) => p.text || "")
            .join(" ");
    total += countTokensApprox(text);
  }
  return total;
}

export async function compressHistory(
  messages: CoreMessage[],
  existingSummary: string | null = null,
): Promise<CompressedHistory> {
  // Cheap path: short history, no compression needed.
  if (messages.length <= KEEP_RECENT_TURNS && approxTokens(messages) < TRIGGER_TOKEN_THRESHOLD) {
    return { rollingSummary: existingSummary, recentMessages: messages };
  }

  const olderMessages = messages.slice(0, -KEEP_RECENT_TURNS);
  const recentMessages = messages.slice(-KEEP_RECENT_TURNS);

  if (!olderMessages.length) {
    return { rollingSummary: existingSummary, recentMessages };
  }

  const olderText = olderMessages
    .map((m) => {
      const text =
        typeof m.content === "string"
          ? m.content
          : m.content
              .filter((p) => p.type === "text")
              .map((p: { type: string; text?: string }) => p.text || "")
              .join(" ");
      return `${m.role === "user" ? "User" : "Assistant"}: ${text}`;
    })
    .join("\n\n");

  try {
    const { text } = await generateText({
      model: getUtilityModel(),
      system:
        "You produce a terse summary of an ongoing conversation, intended only " +
        "to preserve user intent across turns. Capture: what topics the user has " +
        "explored, key facts established, and any preferences expressed. " +
        "Do NOT invent information. Keep it under 150 words.",
      prompt:
        (existingSummary ? `Previous summary:\n${existingSummary}\n\n` : "") +
        `New conversation turns to incorporate:\n${olderText}\n\nUpdated summary:`,
      maxTokens: 350,
    });
    return { rollingSummary: text.trim(), recentMessages };
  } catch {
    // Fail open — drop older turns rather than blocking.
    return { rollingSummary: existingSummary, recentMessages };
  }
}
