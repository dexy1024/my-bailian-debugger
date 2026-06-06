"use client";

import { useMemo, type ReactNode } from "react";
import {
  AI_INPUT_HIGHLIGHT_CLASS,
  AI_INPUT_HIGHLIGHT_LABEL,
  parseAiInputDisplaySections,
  resolveAiInputHighlights,
  type AiInputDisplaySection,
  type AiInputHighlightSpan,
} from "@/app/lib/ai-insight-workbench/resolve-ai-input-highlights";
import type { ScoreStatus } from "@/app/lib/ai-insight-workbench/types";

const SECTION_HEADER_CLASS: Record<AiInputDisplaySection["key"], string> = {
  gap: "border-amber-500/35 bg-amber-500/12 text-amber-200",
  plan: "border-sky-500/35 bg-sky-500/12 text-sky-200",
  humanPlan: "border-emerald-500/35 bg-emerald-500/12 text-emerald-200",
};

function renderHighlightedText(text: string, spans: AiInputHighlightSpan[]): ReactNode {
  if (!text) return null;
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
        title={`${AI_INPUT_HIGHLIGHT_LABEL[span.category]}：${span.reason}`}
        className={`${AI_INPUT_HIGHLIGHT_CLASS[span.category]} whitespace-pre-wrap break-words text-inherit`}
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
  spans: AiInputHighlightSpan[],
  bodyStart: number,
  bodyEnd: number
): AiInputHighlightSpan[] {
  return spans
    .filter((s) => s.start < bodyEnd && s.end > bodyStart)
    .map((s) => ({
      ...s,
      start: Math.max(0, s.start - bodyStart),
      end: Math.min(bodyEnd - bodyStart, s.end - bodyStart),
    }));
}

type AiInputHighlightedProps = {
  aiInput: string;
  processDetails: string;
  finalScore: string;
  scoreStatus?: ScoreStatus;
  /** 原表「品类」列，用于区分美妆门店 vs 服饰/季节性等 */
  storeCategory?: string;
};

export function AiInputHighlighted({
  aiInput,
  processDetails,
  finalScore,
  scoreStatus,
  storeCategory,
}: AiInputHighlightedProps) {
  const spans = useMemo(
    () =>
      resolveAiInputHighlights(aiInput, processDetails, finalScore, {
        storeCategory,
        scoreStatus,
      }),
    [aiInput, processDetails, finalScore, scoreStatus, storeCategory]
  );

  const sections = useMemo(() => parseAiInputDisplaySections(aiInput), [aiInput]);

  const legend = useMemo(() => {
    const cats = new Set(spans.map((s) => s.category));
    return [...cats];
  }, [spans]);

  const body =
    sections.length > 0 ? (
      <div className="space-y-5">
        {sections.map((section, index) => {
          const bodyText = aiInput.slice(section.bodyStart, section.bodyEnd);
          const sectionSpans = sliceSpansForSection(spans, section.bodyStart, section.bodyEnd);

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
    ) : aiInput ? (
      <div>{renderHighlightedText(aiInput, spans)}</div>
    ) : (
      <span className="text-slate-600">—</span>
    );

  return (
    <div className="space-y-1.5">
      {legend.length > 0 ? (
        <div className="flex flex-wrap gap-1.5 text-[10px] text-slate-500">
          {legend.map((cat) => (
            <span
              key={cat}
              className={`inline-flex items-center rounded border border-slate-700/80 px-1.5 py-0.5 ${AI_INPUT_HIGHLIGHT_CLASS[cat]}`}
            >
              {AI_INPUT_HIGHLIGHT_LABEL[cat]}
            </span>
          ))}
          <span className="self-center text-slate-600">悬停高亮查看扣分原因</span>
        </div>
      ) : null}
      {body}
    </div>
  );
}
