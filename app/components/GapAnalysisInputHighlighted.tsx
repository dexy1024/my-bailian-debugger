"use client";

import { useMemo, type ReactNode } from "react";
import {
  GAP_HIGHLIGHT_CLASS,
  GAP_HIGHLIGHT_LABEL,
  parseGapInputSections,
  resolveGapHighlights,
  type GapHighlightSpan,
  type GapInputSection,
} from "@/app/lib/ai-gap-analysis-referee/resolve-gap-highlights";
import type { ScoreStatus } from "@/app/lib/ai-gap-analysis-referee/types";

const SECTION_HEADER_CLASS: Record<GapInputSection["key"], string> = {
  human_gap: "border-violet-500/35 bg-violet-500/12 text-violet-200",
  human_plan: "border-sky-500/35 bg-sky-500/12 text-sky-200",
  ai_gap: "border-amber-500/35 bg-amber-500/12 text-amber-200",
};

function renderHighlightedText(text: string, spans: GapHighlightSpan[]): ReactNode {
  if (!text) return <span className="text-slate-600">（空）</span>;
  if (spans.length === 0) {
    return <span className="whitespace-pre-wrap break-words">{text}</span>;
  }

  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const nodes: ReactNode[] = [];
  let cursor = 0;

  sorted.forEach((span, i) => {
    if (span.start > cursor) {
      nodes.push(
        <span key={`plain-${i}`} className="whitespace-pre-wrap break-words">
          {text.slice(cursor, span.start)}
        </span>
      );
    }
    nodes.push(
      <mark
        key={`hl-${i}-${span.start}`}
        title={`${GAP_HIGHLIGHT_LABEL[span.category]}：${span.reason}`}
        className={`${GAP_HIGHLIGHT_CLASS[span.category]} whitespace-pre-wrap break-words text-inherit`}
      >
        {text.slice(span.start, span.end)}
      </mark>
    );
    cursor = Math.max(cursor, span.end);
  });

  if (cursor < text.length) {
    nodes.push(
      <span key="tail" className="whitespace-pre-wrap break-words">
        {text.slice(cursor)}
      </span>
    );
  }

  return nodes;
}

function sliceSpansForSection(
  spans: GapHighlightSpan[],
  bodyStart: number,
  bodyEnd: number
): GapHighlightSpan[] {
  return spans
    .filter((s) => s.start < bodyEnd && s.end > bodyStart)
    .map((s) => ({
      ...s,
      start: Math.max(0, s.start - bodyStart),
      end: Math.min(bodyEnd - bodyStart, s.end - bodyStart),
    }));
}

type GapAnalysisInputHighlightedProps = {
  aiInput: string;
  processDetails: string;
  scoreStatus?: ScoreStatus;
};

export function GapAnalysisInputHighlighted({
  aiInput,
  processDetails,
  scoreStatus,
}: GapAnalysisInputHighlightedProps) {
  const spans = useMemo(
    () => resolveGapHighlights(aiInput, processDetails, { scoreStatus }),
    [aiInput, processDetails, scoreStatus]
  );

  const sections = useMemo(() => parseGapInputSections(aiInput), [aiInput]);

  const legend = useMemo(() => {
    const cats = new Set(spans.map((s) => s.category));
    return [...cats];
  }, [spans]);

  if (!aiInput.trim()) {
    return <span className="text-slate-600">—</span>;
  }

  const body =
    sections.length > 0 ? (
      <div className="space-y-5">
        {sections.map((section, index) => {
          const rawBody = aiInput.slice(section.bodyStart, section.bodyEnd);
          const leadingTrim = rawBody.length - rawBody.trimStart().length;
          const bodyText = rawBody.trimStart();
          const sectionSpans = sliceSpansForSection(
            spans,
            section.bodyStart + leadingTrim,
            section.bodyEnd
          );

          return (
            <div key={section.key}>
              {index > 0 ? <div className="mb-4 border-t border-slate-700/80" aria-hidden /> : null}
              <div
                className={`mb-2.5 inline-flex items-center rounded-md border px-2.5 py-1 text-xs font-semibold tracking-wide ${SECTION_HEADER_CLASS[section.key]}`}
              >
                {section.title}
              </div>
              <div className="text-slate-300">{renderHighlightedText(bodyText, sectionSpans)}</div>
            </div>
          );
        })}
      </div>
    ) : (
      <div>{renderHighlightedText(aiInput, spans)}</div>
    );

  return (
    <div className="space-y-1.5">
      {legend.length > 0 ? (
        <div className="flex flex-wrap gap-1.5 text-[10px] text-slate-500">
          {legend.map((cat) => (
            <span
              key={cat}
              className={`inline-flex items-center rounded border border-slate-700/80 px-1.5 py-0.5 ${GAP_HIGHLIGHT_CLASS[cat]}`}
            >
              {GAP_HIGHLIGHT_LABEL[cat]}
            </span>
          ))}
          <span className="self-center text-slate-600">悬停高亮查看未命中原因</span>
        </div>
      ) : null}
      {body}
    </div>
  );
}
