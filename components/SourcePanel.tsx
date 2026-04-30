"use client";

import { useState } from "react";

export type UISource = {
  meetingId: string;
  title: string;
  date?: string;
  participants: string[];
  score: number;
  excerpts: { chunkIndex: number; text: string }[];
  matchedBySummary: boolean;
  summarySnippet?: string;
};

export function SourcePanel({
  sources,
  rewrittenQuery,
}: {
  sources: UISource[];
  rewrittenQuery: string | null;
}) {
  return (
    <aside className="hidden lg:flex flex-col w-[380px] shrink-0 border-l border-rule h-full">
      <div className="px-6 py-5 border-b border-rule">
        <div className="text-[11px] uppercase tracking-[0.18em] text-muted font-medium">
          Retrieved context
        </div>
        {rewrittenQuery && (
          <div className="mt-2 text-[13px] text-muted">
            Query:{" "}
            <span className="font-mono text-ink">"{rewrittenQuery}"</span>
          </div>
        )}
      </div>
      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
        {sources.length === 0 ? (
          <div className="text-sm text-muted italic">
            Sources will appear here after your first message.
          </div>
        ) : (
          sources.map((s, i) => <SourceCard key={s.meetingId} source={s} index={i} />)
        )}
      </div>
    </aside>
  );
}

function SourceCard({ source, index }: { source: UISource; index: number }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="border-b border-rule pb-4 last:border-b-0">
      <div className="flex items-baseline gap-2">
        <span className="font-mono text-[11px] text-accent">
          {String(index + 1).padStart(2, "0")}
        </span>
        <h3 className="font-serif font-medium text-[15px] leading-snug text-ink flex-1">
          {source.title}
        </h3>
        <span className="font-mono text-[10px] text-muted shrink-0">
          {source.score.toFixed(2)}
        </span>
      </div>
      <div className="mt-1 flex items-center gap-2 text-[11px] text-muted font-mono">
        {source.date && <span>{source.date}</span>}
        {source.date && source.participants.length > 0 && <span>·</span>}
        <span className="truncate">{source.participants.join(", ")}</span>
        {source.matchedBySummary && (
          <span className="ml-auto px-1.5 py-0.5 bg-soft rounded text-[10px] uppercase tracking-wider">
            summary
          </span>
        )}
      </div>
      <div className="mt-2 space-y-2">
        {source.summarySnippet && !source.excerpts.length && (
          <p className="text-[13px] leading-relaxed text-ink italic">
            {source.summarySnippet}
          </p>
        )}
        {source.excerpts.slice(0, expanded ? undefined : 1).map((e, i) => (
          <p
            key={i}
            className="text-[13px] leading-relaxed text-ink whitespace-pre-wrap"
          >
            {truncate(e.text, expanded ? 1200 : 220)}
          </p>
        ))}
        {(source.excerpts.length > 1 ||
          (source.excerpts[0] && source.excerpts[0].text.length > 220)) && (
          <button
            onClick={() => setExpanded(!expanded)}
            className="text-[11px] font-mono text-accent hover:underline"
          >
            {expanded ? "− collapse" : "+ expand"}
          </button>
        )}
      </div>
    </div>
  );
}

function truncate(s: string, n: number) {
  if (s.length <= n) return s;
  return s.slice(0, n).trimEnd() + "…";
}
