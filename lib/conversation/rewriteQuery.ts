import { generateText } from "ai";
import { getUtilityModel } from "../llm";
import type { CoreMessage } from "ai";

// Turn "did anyone push back on that?" into a standalone retrieval query
// by resolving pronouns and references against recent history.
// Returns the rewritten query, or the original if rewriting fails.
export async function rewriteToStandaloneQuery(
  messages: CoreMessage[],
): Promise<string> {
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  if (!lastUser) return "";
  const lastUserText =
    typeof lastUser.content === "string"
      ? lastUser.content
      : lastUser.content
          .map((p) => (p.type === "text" ? p.text : ""))
          .filter(Boolean)
          .join(" ");

  // If there's no prior history, no rewriting needed.
  if (messages.length <= 1) return lastUserText;

  // Take last few turns as context for resolution.
  const history = messages
    .slice(-6, -1)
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
    .join("\n");

  try {
    const { text } = await generateText({
      model: getUtilityModel(),
      system:
        "You rewrite a follow-up question into a standalone search query " +
        "by resolving pronouns and references against the conversation history. " +
        "Output ONLY the rewritten query, no preamble or explanation. " +
        "If the question is already standalone, output it unchanged.",
      prompt: `Conversation history:\n${history}\n\nFollow-up question: ${lastUserText}\n\nStandalone query:`,
      maxTokens: 200,
    });
    const cleaned = text.trim().replace(/^["']|["']$/g, "");
    return cleaned || lastUserText;
  } catch {
    // On failure, fall back to the raw question — the system still works.
    return lastUserText;
  }
}
