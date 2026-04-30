"use client";

import ReactMarkdown from "react-markdown";

export function MessageBubble({
  role,
  content,
  isStreaming,
}: {
  role: "user" | "assistant" | "data" | "system";
  content: string;
  isStreaming?: boolean;
}) {
  if (role === "user") {
    return (
      <div className="flex gap-4 py-5 border-b border-rule">
        <div className="w-8 shrink-0 font-mono text-[11px] uppercase tracking-wider text-muted pt-1">
          You
        </div>
        <div className="flex-1 text-[15px] leading-relaxed text-ink whitespace-pre-wrap">
          {content}
        </div>
      </div>
    );
  }
  if (role === "assistant") {
    return (
      <div className="flex gap-4 py-5 border-b border-rule">
        <div className="w-8 shrink-0 font-mono text-[11px] uppercase tracking-wider text-accent pt-1">
          AI
        </div>
        <div className={`flex-1 prose-meeting ${isStreaming ? "caret" : ""}`}>
          <ReactMarkdown>{content}</ReactMarkdown>
        </div>
      </div>
    );
  }
  return null;
}

export function ToolCallIndicator({ name }: { name: string }) {
  return (
    <div className="flex gap-4 py-2">
      <div className="w-8 shrink-0" />
      <div className="text-[12px] font-mono text-muted italic">
        ↳ {name}…
      </div>
    </div>
  );
}
