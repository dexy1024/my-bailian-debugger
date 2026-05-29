"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  countHanChars,
  STT_CHUNK_HAN_LIMIT,
  type SttChunkAnalysis,
  type SttHighlightSpan,
} from "@/app/lib/stt-reading-assist";

function chunkAnchorId(chunkIndex: number) {
  return `stt-chunk-${chunkIndex}`;
}

function renderHighlightedSlice(slice: string, spans: SttHighlightSpan[]): ReactNode {
  if (!slice) return null;
  if (spans.length === 0) {
    return <span className="whitespace-pre-wrap break-words">{slice}</span>;
  }

  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const nodes: ReactNode[] = [];
  let cursor = 0;

  sorted.forEach((span, i) => {
    if (span.start > cursor) {
      nodes.push(
        <span key={`p-${i}-${cursor}`} className="whitespace-pre-wrap break-words">
          {slice.slice(cursor, span.start)}
        </span>
      );
    }
    const label = span.category === "plan" ? "计划" : "风险";
    nodes.push(
      <mark
        key={`h-${i}-${span.start}`}
        title={`潜在${label}`}
        className="rounded-sm bg-amber-400/35 px-0.5 text-inherit ring-1 ring-amber-500/40"
      >
        {slice.slice(span.start, span.end)}
      </mark>
    );
    cursor = Math.max(cursor, span.end);
  });

  if (cursor < slice.length) {
    nodes.push(
      <span key="tail" className="whitespace-pre-wrap break-words">
        {slice.slice(cursor)}
      </span>
    );
  }

  return nodes;
}

function renderOriginalByChunks(
  text: string,
  chunks: SttChunkAnalysis[],
  highlightSpans: SttHighlightSpan[],
  activeChunkIndex: number | null
) {
  if (chunks.length === 0) {
    return renderHighlightedSlice(text, highlightSpans);
  }

  return chunks.map((chunk) => {
    const slice = text.slice(chunk.start, chunk.end);
    const localSpans = highlightSpans
      .filter((s) => s.end > chunk.start && s.start < chunk.end)
      .map((s) => ({
        start: Math.max(0, s.start - chunk.start),
        end: Math.min(slice.length, s.end - chunk.start),
        category: s.category,
      }));
    const isActive = activeChunkIndex === chunk.chunkIndex;

    return (
      <span
        key={chunk.chunkIndex}
        id={chunkAnchorId(chunk.chunkIndex)}
        data-chunk-index={chunk.chunkIndex}
        className={`block scroll-mt-3 rounded-md transition-colors ${
          isActive
            ? "bg-cyan-500/12 ring-1 ring-cyan-400/55"
            : "hover:bg-slate-800/40"
        }`}
      >
        {renderHighlightedSlice(slice, localSpans)}
      </span>
    );
  });
}

type SttReadingPaneProps = {
  originalText: string;
  chunks: SttChunkAnalysis[];
  highlightSpans: SttHighlightSpan[];
  loading: boolean;
  error: string | null;
  model?: string;
  truncateMessage?: string;
};

export function SttReadingPane({
  originalText,
  chunks,
  highlightSpans,
  loading,
  error,
  model,
  truncateMessage,
}: SttReadingPaneProps) {
  const leftScrollRef = useRef<HTMLDivElement>(null);
  const [activeChunkIndex, setActiveChunkIndex] = useState<number | null>(null);

  const scrollToChunk = useCallback((chunkIndex: number) => {
    setActiveChunkIndex(chunkIndex);
    const anchor = leftScrollRef.current?.querySelector(`#${chunkAnchorId(chunkIndex)}`);
    anchor?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  useEffect(() => {
    setActiveChunkIndex(null);
  }, [originalText, chunks.length]);

  const planCount = highlightSpans.filter((s) => s.category === "plan").length;
  const riskCount = highlightSpans.filter((s) => s.category === "risk").length;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
        {model ? <span className="font-mono text-slate-400">模型 {model}</span> : null}
        {originalText ? (
          <span>
            原文 {countHanChars(originalText)} 汉字（{originalText.length} 字符）· {chunks.length || "—"} 段（每段约{" "}
            {STT_CHUNK_HAN_LIMIT} 汉字）
          </span>
        ) : null}
        {highlightSpans.length > 0 ? (
          <span className="text-amber-300/90">
            高亮 {highlightSpans.length} 处（计划 {planCount} · 风险 {riskCount}）
          </span>
        ) : null}
        {chunks.length > 0 ? (
          <span className="text-slate-600">· 点击右侧段标可定位左侧原文</span>
        ) : null}
        {truncateMessage ? (
          <span className="text-amber-300/90">{truncateMessage}</span>
        ) : null}
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-2 gap-3">
        <div className="flex min-h-0 flex-col rounded-xl border border-slate-700 bg-[#0a0f1a]">
          <div className="border-b border-slate-700/80 px-3 py-2 text-xs font-medium text-slate-400">
            原始 STT（一字不差 · 黄底为计划/风险原话）
          </div>
          <div ref={leftScrollRef} className="debug-scroll min-h-0 flex-1 overflow-auto p-4">
            {loading ? (
              <p className="text-sm text-slate-500">正在分段解读…</p>
            ) : error ? (
              <p className="text-sm text-rose-300">{error}</p>
            ) : !originalText ? (
              <p className="text-sm text-slate-500">等待输入并发送…</p>
            ) : (
              <div className="font-mono text-sm leading-6 text-slate-200">
                {renderOriginalByChunks(
                  originalText,
                  chunks,
                  highlightSpans,
                  activeChunkIndex
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex min-h-0 flex-col rounded-xl border border-slate-700 bg-[#0a0f1a]">
          <div className="border-b border-slate-700/80 px-3 py-2 text-xs font-medium text-slate-400">
            AI 解读（大意总结 · 隐晦指代消解）
          </div>
          <div className="debug-scroll min-h-0 flex-1 overflow-auto p-3">
            {loading ? (
              <p className="text-sm text-slate-500">各段解读生成中…</p>
            ) : error ? (
              <p className="text-sm text-rose-300">{error}</p>
            ) : chunks.length === 0 ? (
              <p className="text-sm text-slate-500">等待输入并发送…</p>
            ) : (
              <div className="space-y-3">
                {chunks.map((chunk) => {
                  const isActive = activeChunkIndex === chunk.chunkIndex;
                  return (
                    <article
                      key={chunk.chunkIndex}
                      className={`rounded-lg border p-3 transition-colors ${
                        isActive
                          ? "border-cyan-500/50 bg-cyan-950/30"
                          : "border-slate-700/80 bg-slate-950/50"
                      }`}
                    >
                      <header className="mb-2 flex flex-wrap items-baseline gap-2 font-mono text-xs">
                        <button
                          type="button"
                          onClick={() => scrollToChunk(chunk.chunkIndex)}
                          title="在左侧原文定位到本段"
                          className={`inline-flex flex-wrap items-baseline gap-2 rounded-md px-1.5 py-0.5 text-left transition hover:bg-slate-800/80 ${
                            isActive ? "text-cyan-200" : "text-slate-500 hover:text-emerald-300"
                          }`}
                        >
                          <span className={isActive ? "text-cyan-300" : "text-emerald-400/90"}>
                            段 {chunk.chunkIndex + 1}
                          </span>
                          <span className={isActive ? "text-cyan-400/80" : ""}>
                            字 {chunk.start + 1}–{chunk.end}
                          </span>
                          <span className="text-slate-600">↗ 定位</span>
                        </button>
                      </header>
                      {chunk.error ? (
                        <p className="text-sm text-rose-300">{chunk.error}</p>
                      ) : (
                        <>
                          <section className="mb-2">
                            <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-cyan-400/80">
                              大意总结
                            </h3>
                            <p className="text-sm leading-6 text-slate-200">
                              {chunk.summary || "（无）"}
                            </p>
                          </section>
                          {chunk.referenceResolution ? (
                            <section className="mb-2">
                              <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-violet-400/80">
                                隐晦指代消解
                              </h3>
                              <p className="text-sm leading-6 text-slate-300">
                                {chunk.referenceResolution}
                              </p>
                            </section>
                          ) : null}
                          {chunk.highlights.length > 0 ? (
                            <section>
                              <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-amber-400/80">
                                左侧已高亮原话
                              </h3>
                              <ul className="space-y-1 text-xs text-slate-400">
                                {chunk.highlights.map((h, idx) => (
                                  <li key={`${chunk.chunkIndex}-${idx}`}>
                                    <span
                                      className={
                                        h.category === "risk"
                                          ? "text-amber-300"
                                          : "text-amber-200/80"
                                      }
                                    >
                                      [{h.category === "plan" ? "计划" : "风险"}]
                                    </span>{" "}
                                    「{h.quote}」
                                  </li>
                                ))}
                              </ul>
                            </section>
                          ) : null}
                        </>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
