"use client";

import { useChat } from "@ai-sdk/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { SourcePanel, type UISource } from "./SourcePanel";
import { MessageBubble, ToolCallIndicator } from "./Message";

export function Chat() {
  // We track rolling summary on the client so we can pass it back on each turn.
  const [rollingSummary, setRollingSummary] = useState<string | null>(null);
  const [sources, setSources] = useState<UISource[]>([]);
  const [rewrittenQuery, setRewrittenQuery] = useState<string | null>(null);
  // chatId lets us reset the conversation by remounting useChat state.
  const [chatId, setChatId] = useState(() => crypto.randomUUID());

  const {
    messages,
    input,
    handleInputChange,
    handleSubmit,
    isLoading,
    data,
    stop,
  } = useChat({
    id: chatId,
    api: "/api/chat",
    body: { rollingSummary },
    // Persist rolling summary updates from server-side stream data.
    onFinish: () => {
      // The rolling summary is captured via the data stream below; nothing else here.
    },
  });

  // Process the streamed `data` channel to extract sources + rolling summary updates.
  // Only iterate newly-arrived events using a ref offset to avoid O(n²) re-processing.
  useEffect(() => {
    if (!data) return;
    for (let i = dataOffsetRef.current; i < data.length; i++) {
      const chunk = data[i];
      if (
        chunk &&
        typeof chunk === "object" &&
        "type" in chunk &&
        typeof (chunk as { type: unknown }).type === "string"
      ) {
        const c = chunk as { type: string; [k: string]: unknown };
        if (c.type === "sources" && Array.isArray(c.sources)) {
          setSources(c.sources as UISource[]);
        } else if (c.type === "rolling-summary" && typeof c.summary === "string") {
          setRollingSummary(c.summary);
        } else if (c.type === "rewritten-query" && typeof c.query === "string") {
          setRewrittenQuery(c.query);
        }
      }
    }
    dataOffsetRef.current = data.length;
  }, [data]);

  const newChat = () => {
    if (isLoading) stop();
    setChatId(crypto.randomUUID());
    setSources([]);
    setRewrittenQuery(null);
    setRollingSummary(null);
    dataOffsetRef.current = 0;
  };

  // Tracks how many data stream events have already been processed.
  const dataOffsetRef = useRef(0);

  // Auto-scroll on new content.
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages]);

  // Render assistant tool-calls inline.
  type RenderItem =
    | { kind: "msg"; id: string; role: "user" | "assistant"; content: string }
    | { kind: "tool"; id: string; name: string };

  const renderedMessages: RenderItem[] = useMemo(() => {
    const result: RenderItem[] = [];
    for (const m of messages) {
      if (m.role !== "assistant") {
        if (m.role === "user") {
          result.push({
            kind: "msg",
            id: m.id,
            role: "user",
            content: m.content,
          });
        }
        continue;
      }
      // Walk parts to interleave tool indicators with text.
      let textBuf = "";
      let textIdx = 0;
      const flushText = () => {
        if (textBuf.trim()) {
          result.push({
            kind: "msg",
            id: `${m.id}-text-${textIdx++}`,
            role: "assistant",
            content: textBuf,
          });
        }
        textBuf = "";
      };
      const parts = (m.parts || []) as Array<{
        type: string;
        text?: string;
        toolInvocation?: { toolName: string };
      }>;
      if (parts.length === 0) {
        result.push({
          kind: "msg",
          id: m.id,
          role: "assistant",
          content: m.content,
        });
        continue;
      }
      for (const part of parts) {
        if (part.type === "text" && part.text) {
          textBuf += part.text;
        } else if (part.type === "tool-invocation" && part.toolInvocation) {
          flushText();
          result.push({
            kind: "tool",
            id: `${m.id}-tool-${result.length}`,
            name: part.toolInvocation.toolName,
          });
        }
      }
      flushText();
    }
    return result;
  }, [messages]);

  return (
    <div className="flex h-screen">
      <main className="flex-1 flex flex-col min-w-0">
        {/* Header */}
        <header className="px-8 py-5 border-b border-rule flex items-baseline justify-between">
          <div>
            <h1 className="font-serif text-2xl font-medium tracking-tight">
              Granola Meetings
            </h1>
            <p className="text-[12px] text-muted mt-0.5 font-mono">
              ~900 transcripts · hybrid retrieval · multi-turn
            </p>
          </div>
          <button
            onClick={newChat}
            className="font-mono text-[11px] uppercase tracking-[0.15em] text-muted hover:text-accent transition-colors border border-rule rounded px-3 py-1.5 hover:border-accent"
          >
            + new chat
          </button>
        </header>

        {/* Messages */}
        <div ref={scrollRef} className="flex-1 overflow-y-auto px-8">
          <div className="max-w-3xl mx-auto py-2">
            {messages.length === 0 && <EmptyState />}
            {renderedMessages.map((item, idx) => {
              if (item.kind === "tool") {
                return <ToolCallIndicator key={item.id} name={item.name} />;
              }
              const isLast = idx === renderedMessages.length - 1;
              const streaming =
                isLoading && isLast && item.role === "assistant";
              return (
                <MessageBubble
                  key={item.id}
                  role={item.role}
                  content={item.content}
                  isStreaming={streaming}
                />
              );
            })}
          </div>
        </div>

        {/* Composer */}
        <form
          onSubmit={handleSubmit}
          className="border-t border-rule px-8 py-4 bg-paper"
        >
          <div className="max-w-3xl mx-auto flex gap-3 items-end">
            <textarea
              value={input}
              onChange={handleInputChange}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSubmit(e as unknown as React.FormEvent);
                }
              }}
              placeholder="Ask anything about your meetings…"
              rows={1}
              className="flex-1 resize-none bg-transparent text-[15px] py-2.5 px-3 border border-rule rounded-md focus:outline-none focus:border-accent placeholder:text-muted/60"
              disabled={isLoading}
            />
            {isLoading ? (
              <button
                type="button"
                onClick={() => stop()}
                className="font-mono text-[12px] uppercase tracking-wider px-4 py-2.5 border border-accent text-accent rounded-md hover:bg-accent hover:text-paper transition-colors"
              >
                stop
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim()}
                className="font-mono text-[12px] uppercase tracking-wider px-4 py-2.5 bg-ink text-paper rounded-md hover:bg-accent transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                send
              </button>
            )}
          </div>
        </form>
      </main>
      <SourcePanel sources={sources} rewrittenQuery={rewrittenQuery} />
    </div>
  );
}

function EmptyState() {
  const examples = [
    "What were the action items from our last GTM weekly?",
    "What did Alex say about pricing?",
    "How has our relationship with Acme evolved this year?",
    "What are common themes across our hiring syncs?",
  ];
  return (
    <div className="py-16 max-w-2xl">
      <p className="font-serif text-xl text-ink leading-relaxed">
        A chat agent that retrieves and selects relevant context across a corpus
        of meeting transcripts.
      </p>
      <p className="text-[13px] text-muted mt-4 leading-relaxed">
        Each turn runs hybrid retrieval (semantic + BM25 + meeting summaries)
        before the model sees anything. The model can then call follow-up tools
        for lateral or open-ended queries.
      </p>
      <div className="mt-8 space-y-1.5">
        <div className="text-[11px] uppercase tracking-[0.18em] text-muted font-mono">
          Try asking
        </div>
        {examples.map((e) => (
          <div
            key={e}
            className="text-[14px] text-ink/80 font-serif italic"
          >
            — {e}
          </div>
        ))}
      </div>
    </div>
  );
}
