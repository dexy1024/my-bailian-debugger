"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { SttReadingPane } from "@/app/components/stt-reading-pane";
import type { SttChunkAnalysis, SttHighlightSpan } from "@/app/lib/stt-reading-assist";
import { preprocessSTTData } from "@/app/lib/stt-processor";

type ChatApiResponse = {
  success: boolean;
  data?: unknown;
  error?: string;
  processedText?: string;
};

type ResultState = {
  loading: boolean;
  error: string | null;
  data: unknown;
  /** 请求失败时的 HTTP 状态码（成功请求不填） */
  httpStatus?: number;
  /** 失败时服务端返回的完整 JSON（便于 golden 与排错） */
  errorBody?: unknown;
};

type DiffLine = {
  type: "same" | "changed" | "rawOnly" | "processedOnly";
  raw: string;
  processed: string;
};

const EMPTY_RESULT: ResultState = {
  loading: false,
  error: null,
  data: null,
};

type ReadingAssistState = {
  loading: boolean;
  error: string | null;
  originalText: string;
  chunks: SttChunkAnalysis[];
  highlightSpans: SttHighlightSpan[];
  model?: string;
  truncateMessage?: string;
};

const EMPTY_READING: ReadingAssistState = {
  loading: false,
  error: null,
  originalText: "",
  chunks: [],
  highlightSpans: [],
};

export default function Page() {
  const [text, setText] = useState("");
  const [processedText, setProcessedText] = useState("");
  const [readingAssist, setReadingAssist] = useState<ReadingAssistState>(EMPTY_READING);
  const [rawResult, setRawResult] = useState<ResultState>(EMPTY_RESULT);
  const [processedResult, setProcessedResult] = useState<ResultState>(EMPTY_RESULT);
  const [goldenSlug, setGoldenSlug] = useState("");
  const [goldenSaving, setGoldenSaving] = useState(false);
  const [goldenHint, setGoldenHint] = useState<string | null>(null);

  type ChatCallOk = { ok: true; data: unknown; processedText?: string };
  type ChatCallErr = {
    ok: false;
    httpStatus: number;
    errorMessage: string;
    errorBody: unknown;
  };

  const callChatApi = async (inputText: string, skipPreprocess: boolean): Promise<ChatCallOk | ChatCallErr> => {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text: inputText, skipPreprocess }),
    });
    let payload: ChatApiResponse;
    try {
      payload = (await response.json()) as ChatApiResponse;
    } catch {
      return {
        ok: false,
        httpStatus: response.status,
        errorMessage: `响应非 JSON（HTTP ${response.status}）`,
        errorBody: null,
      };
    }
    if (!response.ok || !payload.success) {
      return {
        ok: false,
        httpStatus: response.status,
        errorMessage: payload.error ?? `请求失败（HTTP ${response.status}）`,
        errorBody: payload as unknown,
      };
    }
    return { ok: true, data: payload.data ?? null, processedText: payload.processedText };
  };

  const callReadingAssistApi = async (inputText: string) => {
    const response = await fetch("/api/stt-reading-assist", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: inputText }),
    });
    type Payload = {
      success: boolean;
      error?: string;
      originalText?: string;
      chunks?: SttChunkAnalysis[];
      highlightSpans?: SttHighlightSpan[];
      model?: string;
      truncateMessage?: string;
    };
    let payload: Payload;
    try {
      payload = (await response.json()) as Payload;
    } catch {
      return { ok: false as const, errorMessage: `响应非 JSON（HTTP ${response.status}）` };
    }
    if (!response.ok || !payload.success) {
      return {
        ok: false as const,
        errorMessage: payload.error ?? `请求失败（HTTP ${response.status}）`,
      };
    }
    return {
      ok: true as const,
      originalText: payload.originalText ?? inputText,
      chunks: payload.chunks ?? [],
      highlightSpans: payload.highlightSpans ?? [],
      model: payload.model,
      truncateMessage: payload.truncateMessage,
    };
  };

  const handleSend = async () => {
    if (!text.trim() || rawResult.loading || processedResult.loading || readingAssist.loading) return;
    const rawInput = text.trim();
    const localProcessedText = preprocessSTTData(rawInput).trim() || rawInput;

    setProcessedText(localProcessedText);
    setReadingAssist({
      loading: true,
      error: null,
      originalText: rawInput,
      chunks: [],
      highlightSpans: [],
    });
    setRawResult({ loading: true, error: null, data: null, httpStatus: undefined, errorBody: undefined });
    setProcessedResult({
      loading: false,
      error: null,
      data: { tip: "已暂停调用（预处理链路）", mode: "processed_disabled" },
    });

    const [raw, reading] = await Promise.all([
      callChatApi(rawInput, true),
      callReadingAssistApi(rawInput),
    ]);

    if (raw.ok) {
      setRawResult({ loading: false, error: null, data: raw.data });
    } else {
      setRawResult({
        loading: false,
        error: raw.errorMessage,
        data: null,
        httpStatus: raw.httpStatus,
        errorBody: raw.errorBody,
      });
    }

    if (reading.ok) {
      setReadingAssist({
        loading: false,
        error: null,
        originalText: reading.originalText,
        chunks: reading.chunks,
        highlightSpans: reading.highlightSpans,
        model: reading.model,
        truncateMessage: reading.truncateMessage,
      });
    } else {
      setReadingAssist({
        loading: false,
        error: reading.errorMessage,
        originalText: rawInput,
        chunks: [],
        highlightSpans: [],
      });
    }
  };

  const rawJsonText = JSON.stringify(rawResult.data ?? { tip: "等待请求结果..." }, null, 2);
  const processedJsonText = JSON.stringify(
    processedResult.data ?? { tip: "等待请求结果..." },
    null,
    2
  );
  const diffLines = useMemo(
    () => buildLineDiffLCS(rawJsonText, processedJsonText),
    [rawJsonText, processedJsonText]
  );

  const buildExportPayload = () => ({
    version: 2,
    exportedAt: new Date().toISOString(),
    sttRawText: text,
    preprocessedText: processedText,
    sttReadingAssist: readingAssist,
    bailianRawChain: {
      loading: rawResult.loading,
      error: rawResult.error,
      data: rawResult.data,
      ...(rawResult.httpStatus != null ? { httpStatus: rawResult.httpStatus } : {}),
      ...(rawResult.errorBody !== undefined ? { errorBody: rawResult.errorBody } : {}),
    },
  });

  const handleSaveOneTwoThree = () => {
    const payload = buildExportPayload();
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `stt-bailian-export-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSaveToGolden = async () => {
    setGoldenHint(null);
    setGoldenSaving(true);
    try {
      const res = await fetch("/api/save-golden", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...buildExportPayload(),
          ...(goldenSlug.trim() ? { slug: goldenSlug.trim() } : {}),
        }),
      });
      const payload = (await res.json()) as { success?: boolean; error?: string; relativePath?: string };
      if (!res.ok || !payload.success) {
        throw new Error(payload.error ?? `HTTP ${res.status}`);
      }
      setGoldenHint(`已写入仓库: ${payload.relativePath ?? "golden/*.json"}`);
    } catch (err) {
      setGoldenHint(err instanceof Error ? err.message : "保存失败");
    } finally {
      setGoldenSaving(false);
    }
  };

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100">
      <div className="flex gap-4 border-b border-slate-800/80 bg-slate-900/50 px-6 py-2 text-sm">
        <Link href="/ai-insight-workbench" className="text-violet-400 underline-offset-4 hover:text-violet-300 hover:underline">
          AI裁判_for_AI执行计划
        </Link>
        <Link href="/ai-gap-analysis-referee" className="text-amber-400 underline-offset-4 hover:text-amber-300 hover:underline">
          AI裁判_for_AI缺口分析
        </Link>
        <Link href="/excel-judge" className="text-cyan-400 underline-offset-4 hover:text-cyan-300 hover:underline">
          Excel AI 裁判
        </Link>
        <Link href="/feedback" className="text-rose-300/90 underline-offset-4 hover:text-rose-200 hover:underline">
          一键吐槽 Demo
        </Link>
        <Link href="/performance-compare" className="text-emerald-400 underline-offset-4 hover:text-emerald-300 hover:underline">
          业绩对比卡片 Demo
        </Link>
      </div>
      <div className="grid h-[100svh] min-h-[640px] grid-cols-2 grid-rows-2 gap-px bg-slate-800/70">
        <section className="flex min-h-0 min-w-0 flex-col bg-slate-900/70 p-6">
          <div className="mb-4">
            <h1 className="font-mono text-xl font-semibold tracking-wide text-cyan-300">
              1. STT 文本输入
            </h1>
            <p className="mt-2 text-sm text-slate-400">
              输入原始 STT 文本；发送后左侧区展示原文解读，下方调用百炼。
            </p>
          </div>

          <textarea
            value={text}
            onChange={(event) => {
              const nextText = event.target.value;
              setText(nextText);
              const nextProcessed = preprocessSTTData(nextText).trim() || nextText.trim();
              setProcessedText(nextProcessed);
            }}
            placeholder="请输入需要调试的文本..."
            className="debug-scroll min-h-0 flex-1 resize-none overflow-auto rounded-xl border border-slate-700 bg-slate-950/90 p-4 font-mono text-sm leading-6 text-slate-100 outline-none transition focus:border-cyan-400 focus:ring-2 focus:ring-cyan-500/30"
          />

          <button
            type="button"
            onClick={handleSend}
            disabled={
              !text.trim() || rawResult.loading || processedResult.loading || readingAssist.loading
            }
            className="mt-6 h-12 rounded-xl bg-cyan-500 px-5 font-semibold text-slate-950 transition hover:bg-cyan-400 disabled:cursor-not-allowed disabled:bg-cyan-800 disabled:text-cyan-100/70"
          >
            {rawResult.loading || processedResult.loading || readingAssist.loading
              ? "请求中..."
              : "发送（STT 解读 + 百炼）"}
          </button>
        </section>

        <section className="flex min-h-0 min-w-0 flex-col bg-[#0b1220] p-6">
          <div className="mb-3 flex-shrink-0">
            <h2 className="font-mono text-xl font-semibold tracking-wide text-emerald-300">
              2. STT 阅读原文
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              左：一字不差原文（黄底高亮计划/风险原话）· 右：每约 500 汉字一段的 AI 解读
            </p>
          </div>
          <SttReadingPane
            originalText={readingAssist.originalText}
            chunks={readingAssist.chunks}
            highlightSpans={readingAssist.highlightSpans}
            loading={readingAssist.loading}
            error={readingAssist.error}
            model={readingAssist.model}
            truncateMessage={readingAssist.truncateMessage}
          />
        </section>

        <section className="flex min-h-0 min-w-0 flex-col bg-[#0b1220] p-6">
          <div className="mb-4 flex min-w-0 flex-shrink-0 flex-col gap-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <h2 className="min-w-0 font-mono text-xl font-semibold tracking-wide text-cyan-300">
                3. 用 1 的输入调用百炼 API 的 JSON 输出
              </h2>
              <div className="flex flex-shrink-0 flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleSaveOneTwoThree}
                  className="rounded-lg border border-slate-600 bg-slate-800/90 px-3 py-1.5 text-sm font-medium text-slate-200 transition hover:border-cyan-500/60 hover:bg-slate-700/90 hover:text-cyan-100"
                >
                  下载 JSON
                </button>
                <input
                  type="text"
                  value={goldenSlug}
                  onChange={(e) => setGoldenSlug(e.target.value)}
                  placeholder="文件名（可选）"
                  className="w-36 rounded-lg border border-slate-600 bg-slate-950/80 px-2 py-1.5 font-mono text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-cyan-500/60"
                  aria-label="保存到 golden 的文件名（不含扩展名）"
                />
                <button
                  type="button"
                  onClick={() => void handleSaveToGolden()}
                  disabled={goldenSaving}
                  className="rounded-lg border border-amber-700/80 bg-amber-950/50 px-3 py-1.5 text-sm font-medium text-amber-100 transition hover:border-amber-500/70 hover:bg-amber-900/50 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {goldenSaving ? "写入中…" : "保存到 golden/"}
                </button>
              </div>
            </div>
            {goldenHint ? (
              <p
                className={`text-xs ${goldenHint.startsWith("已写入") ? "text-emerald-400" : "text-rose-400"}`}
              >
                {goldenHint}
              </p>
            ) : null}
          </div>
          <div className="debug-scroll min-h-0 flex-1 overflow-auto rounded-xl border border-slate-700 bg-[#0a0f1a] p-4">
            {rawResult.error ? (
              <div className="space-y-3">
                <pre className="m-0 text-sm leading-6 text-rose-300">{rawResult.error}</pre>
                {rawResult.httpStatus != null ? (
                  <p className="m-0 font-mono text-xs text-slate-500">HTTP {rawResult.httpStatus}</p>
                ) : null}
                {rawResult.errorBody !== undefined && rawResult.errorBody !== null ? (
                  <pre className="m-0 border-t border-slate-700/80 pt-3 text-xs leading-5 text-slate-400">
                    <code>{JSON.stringify(rawResult.errorBody, null, 2)}</code>
                  </pre>
                ) : null}
              </div>
            ) : (
              <pre className="m-0 text-sm leading-6 text-slate-200">
                <code>
                  {JSON.stringify(
                    rawResult.loading
                      ? { tip: "请求中...", mode: "raw" }
                      : rawResult.data ?? { tip: "等待请求结果..." },
                    null,
                    2
                  )}
                </code>
              </pre>
            )}
          </div>
        </section>

        <section className="flex min-h-0 min-w-0 flex-col bg-[#0b1220] p-6">
          <h2 className="mb-4 font-mono text-xl font-semibold tracking-wide text-emerald-300">
            4. 用 2 的输入调用百炼 API 的 JSON 输出（已暂停）
          </h2>
          <div className="debug-scroll min-h-0 flex-1 overflow-auto rounded-xl border border-slate-700 bg-[#0a0f1a] p-4">
            {processedResult.error ? (
              <pre className="m-0 text-sm leading-6 text-rose-300">{processedResult.error}</pre>
            ) : (
              <pre className="m-0 text-sm leading-6 text-slate-200">
                <code>
                  {JSON.stringify(
                    processedResult.loading
                      ? { tip: "请求中...", mode: "processed" }
                      : processedResult.data ?? { tip: "等待请求结果..." },
                    null,
                    2
                  )}
                </code>
              </pre>
            )}
          </div>
        </section>
      </div>

      <section
        aria-label="3 与 4 的 JSON 差异对比"
        className="border-t border-slate-700/80 bg-[#070d16] px-6 py-8"
      >
        <h2 className="mb-4 font-mono text-lg font-semibold tracking-wide text-amber-300">
          差异对比模块（3 vs 4 · LCS 行对齐）
        </h2>
        <p className="mb-4 text-sm text-slate-500">
          向下滚动页面即可查看；与上方四象限独立，便于全宽对照。
        </p>
        <div className="overflow-x-auto rounded-xl border border-slate-700 bg-[#09101b] p-4">
          <div className="min-w-[min(100%,720px)] font-mono text-xs leading-5">
            <div className="mb-2 grid grid-cols-2 gap-4 border-b border-slate-700/80 pb-2 text-slate-400">
              <div>3（原文调用）</div>
              <div>4（预处理调用）</div>
            </div>
            {diffLines.map((line, index) => (
              <div
                key={`${index}-${line.type}-${line.raw.slice(0, 24)}-${line.processed.slice(0, 24)}`}
                className="grid grid-cols-2 gap-4 border-b border-slate-800/80 py-1 last:border-b-0"
              >
                <pre
                  className={`m-0 whitespace-pre-wrap break-words rounded px-1 ${
                    line.type === "same"
                      ? "text-slate-300"
                      : line.type === "changed" || line.type === "rawOnly"
                        ? "bg-cyan-950/50 text-cyan-200"
                        : "text-slate-500"
                  }`}
                >
                  <code>{line.raw || " "}</code>
                </pre>
                <pre
                  className={`m-0 whitespace-pre-wrap break-words rounded px-1 ${
                    line.type === "same"
                      ? "text-slate-300"
                      : line.type === "changed" || line.type === "processedOnly"
                        ? "bg-emerald-950/50 text-emerald-200"
                        : "text-slate-500"
                  }`}
                >
                  <code>{line.processed || " "}</code>
                </pre>
              </div>
            ))}
          </div>
        </div>
      </section>
    </main>
  );
}

/**
 * 基于最长公共子序列（LCS）的行级 diff：对齐插入/删除，比按索引逐行对比更准确。
 * 相邻的「仅左删 + 仅右增」会合并为一行 `changed`，便于阅读替换型差异。
 */
function buildLineDiffLCS(rawText: string, processedText: string): DiffLine[] {
  const a = rawText.split("\n");
  const b = processedText.split("\n");
  const n = a.length;
  const m = b.length;

  const dp: number[][] = Array.from({ length: n + 1 }, () =>
    Array.from({ length: m + 1 }, () => 0)
  );
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      if (a[i - 1] === b[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1]);
      }
    }
  }

  type Op =
    | { kind: "match"; line: string }
    | { kind: "del"; line: string }
    | { kind: "ins"; line: string };

  const stack: Op[] = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && a[i - 1] === b[j - 1]) {
      stack.push({ kind: "match", line: a[i - 1] });
      i -= 1;
      j -= 1;
    } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
      stack.push({ kind: "ins", line: b[j - 1] });
      j -= 1;
    } else if (i > 0) {
      stack.push({ kind: "del", line: a[i - 1] });
      i -= 1;
    } else {
      stack.push({ kind: "ins", line: b[j - 1] });
      j -= 1;
    }
  }

  const ops = stack.reverse();
  const rows: DiffLine[] = [];
  let k = 0;
  while (k < ops.length) {
    const op = ops[k];
    if (op.kind === "match") {
      rows.push({ type: "same", raw: op.line, processed: op.line });
      k += 1;
    } else if (op.kind === "del" && k + 1 < ops.length && ops[k + 1].kind === "ins") {
      rows.push({
        type: "changed",
        raw: op.line,
        processed: ops[k + 1].line,
      });
      k += 2;
    } else if (op.kind === "del") {
      rows.push({ type: "rawOnly", raw: op.line, processed: "" });
      k += 1;
    } else {
      rows.push({ type: "processedOnly", raw: "", processed: op.line });
      k += 1;
    }
  }

  return rows;
}
