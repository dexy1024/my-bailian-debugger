"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GapAnalysisInputHighlighted } from "@/app/components/GapAnalysisInputHighlighted";
import { exportToCsv, exportToXlsx } from "@/app/lib/ai-gap-analysis-referee/export-spreadsheet";
import { getTableColumns, parseSpreadsheetFile } from "@/app/lib/ai-gap-analysis-referee/parse-spreadsheet";
import { runBatchPipeline } from "@/app/lib/ai-gap-analysis-referee/pipeline";
import type { ParsedSheet, RowPatch, ScoreStatus, WorkbenchRow } from "@/app/lib/ai-gap-analysis-referee/types";

const LS_CACHE_KEY = "ai-gap-analysis-referee-cache";
const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

type CachedData = {
  parsed: ParsedSheet;
  concurrency: number;
  stubOnly: boolean;
  storeOpsFilter: string;
  scoreRangeMin: string;
  scoreRangeMax: string;
  scoreStatusFilter: ScoreStatus | "all";
  gzcodeFilter: string;
  timestamp: number;
};

const SCORE_STATUS_FILTER_OPTIONS: Array<{ value: ScoreStatus | "all"; label: string }> = [
  { value: "all", label: "全部" },
  { value: "pending", label: "等待中" },
  { value: "processing", label: "处理中" },
  { value: "success", label: "已完成" },
  { value: "error", label: "失败" },
];

function normalizeRestoredRows(rows: WorkbenchRow[]): {
  rows: WorkbenchRow[];
  interrupted: number;
} {
  let interrupted = 0;
  const normalized = rows.map((r) => {
    if (r.scoreStatus !== "processing") return r;
    interrupted += 1;
    return {
      ...r,
      scoreStatus: "error" as const,
      finalScore: "",
      processDetails:
        "【打分失败】批量被中断（页面刷新或 dev 服务重启），请重新执行",
    };
  });
  return { rows: normalized, interrupted };
}

function loadCache(): (CachedData & { interrupted?: number }) | null {
  try {
    const raw = localStorage.getItem(LS_CACHE_KEY);
    if (!raw) return null;
    const cached = JSON.parse(raw) as CachedData;
    if (!cached.parsed?.rows?.length) return null;
    if (Date.now() - cached.timestamp > CACHE_MAX_AGE_MS) {
      localStorage.removeItem(LS_CACHE_KEY);
      return null;
    }
    const { rows, interrupted } = normalizeRestoredRows(cached.parsed.rows);
    return {
      ...cached,
      interrupted: interrupted > 0 ? interrupted : undefined,
      parsed: {
        ...cached.parsed,
        rows,
      },
    };
  } catch {
    localStorage.removeItem(LS_CACHE_KEY);
    return null;
  }
}

function saveCache(data: Omit<CachedData, "timestamp">) {
  try {
    const toSave: CachedData = { ...data, timestamp: Date.now() };
    localStorage.setItem(LS_CACHE_KEY, JSON.stringify(toSave));
  } catch (e) {
    console.warn("[ai-gap-analysis-referee] 缓存失败（可能超出存储限制）:", e);
  }
}

function clearStoredCache() {
  localStorage.removeItem(LS_CACHE_KEY);
}

const STATUS_LABEL: Record<ScoreStatus, string> = {
  pending: "等待中",
  processing: "处理中",
  success: "已完成",
  error: "失败",
};

function statusBadgeClass(status: ScoreStatus): string {
  const base = "inline-flex rounded-full border px-2 py-0.5 text-xs font-medium";
  switch (status) {
    case "pending":
      return `${base} border-slate-600 bg-slate-700/40 text-slate-400`;
    case "processing":
      return `${base} border-blue-500/50 bg-blue-500/15 text-blue-300`;
    case "success":
      return `${base} border-emerald-500/50 bg-emerald-500/15 text-emerald-300`;
    case "error":
      return `${base} border-rose-500/50 bg-rose-500/15 text-rose-300`;
    default:
      return base;
  }
}

function statusLabel(status: ScoreStatus, aiInput: string): string {
  if (status === "processing") {
    return aiInput ? "打分中" : "生成中";
  }
  return STATUS_LABEL[status];
}

function cellClass(col: string): string {
  const base =
    "border border-slate-800 px-3 py-2 align-top text-slate-300 whitespace-pre-wrap break-words text-sm leading-relaxed";
  if (col === "processDetails" || col === "aiInput") {
    return `${base} min-w-[min(28rem,80vw)] max-w-[42rem]`;
  }
  if (col === "scoreStatus" || col === "finalScore") {
    return `${base} min-w-[6rem]`;
  }
  return `${base} min-w-[9rem] max-w-[20rem]`;
}

/** 解析门店营运筛选，留空表示不限制；支持逗号/空格分隔多个关键词（包含匹配，忽略大小写） */
function parseStoreOpsFilter(text: string): string[] {
  return text
    .split(/[,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function getRowStoreOps(row: WorkbenchRow): string {
  return String(row["门店营运"] ?? row.store_ops ?? "").trim();
}

function rowMatchesStoreOpsFilter(row: WorkbenchRow, keywords: string[]): boolean {
  if (keywords.length === 0) return true;
  const storeOps = getRowStoreOps(row).toLowerCase();
  if (!storeOps) return false;
  return keywords.some((kw) => storeOps.includes(kw.toLowerCase()));
}

/** 解析 finalScore 区间，留空表示不限制；可只填最低或最高 */
function resolveScoreRange(
  minText: string,
  maxText: string
): { ok: true; min: number | null; max: number | null } | { ok: false; error: string } {
  const minRaw = minText.trim();
  const maxRaw = maxText.trim();

  if (!minRaw && !maxRaw) {
    return { ok: true, min: null, max: null };
  }

  const min = minRaw ? Number.parseFloat(minRaw) : null;
  const max = maxRaw ? Number.parseFloat(maxRaw) : null;

  if (minRaw && (min === null || !Number.isFinite(min))) {
    return { ok: false, error: "最低分必须为有效数字" };
  }
  if (maxRaw && (max === null || !Number.isFinite(max))) {
    return { ok: false, error: "最高分必须为有效数字" };
  }
  if (min !== null && max !== null && min > max) {
    return { ok: false, error: "分数区间无效：最低分需 ≤ 最高分" };
  }

  return { ok: true, min, max };
}

function rowMatchesScoreRange(
  row: WorkbenchRow,
  range: { min: number | null; max: number | null }
): boolean {
  if (range.min === null && range.max === null) return true;
  const score = Number.parseFloat(String(row.finalScore ?? "").trim());
  if (!Number.isFinite(score)) return false;
  if (range.min !== null && score < range.min) return false;
  if (range.max !== null && score > range.max) return false;
  return true;
}

/** 解析 gzcode 筛选，留空表示不限制；支持逗号/空格分隔多个编码（精确匹配，忽略大小写） */
function parseGzcodeFilter(text: string): string[] {
  return text
    .split(/[,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function rowMatchesGzcodeFilter(row: WorkbenchRow, codes: string[]): boolean {
  if (codes.length === 0) return true;
  const rowGzcode = String(row.gzcode ?? "").trim().toLowerCase();
  if (!rowGzcode) return false;
  return codes.some((c) => rowGzcode === c.toLowerCase());
}

export default function AiGapAnalysisRefereePage() {
  const [parsed, setParsed] = useState<ParsedSheet | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [batchRunning, setBatchRunning] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [concurrency, setConcurrency] = useState(2);
  const [stubOnly, setStubOnly] = useState(false);
  const [storeOpsFilter, setStoreOpsFilter] = useState("");
  const [scoreRangeMin, setScoreRangeMin] = useState("");
  const [scoreRangeMax, setScoreRangeMax] = useState("");
  const [scoreStatusFilter, setScoreStatusFilter] = useState<ScoreStatus | "all">("all");
  const [gzcodeFilter, setGzcodeFilter] = useState("");
  const [cacheMessage, setCacheMessage] = useState<string | null>(null);
  const [interruptNotice, setInterruptNotice] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const batchRowIdsRef = useRef<Set<number>>(new Set());
  const cacheHydratedRef = useRef(false);

  useEffect(() => {
    const cached = loadCache();
    if (!cached) return;
    setParsed(cached.parsed);
    setConcurrency(Math.min(3, Math.max(1, cached.concurrency || 2)));
    setStubOnly(cached.stubOnly);
    setStoreOpsFilter(cached.storeOpsFilter ?? "");
    setScoreRangeMin(cached.scoreRangeMin ?? "");
    setScoreRangeMax(cached.scoreRangeMax ?? "");
    setScoreStatusFilter(cached.scoreStatusFilter ?? "all");
    setGzcodeFilter(cached.gzcodeFilter ?? "");
    if (cached.interrupted) {
      setInterruptNotice(
        `检测到 ${cached.interrupted} 条打分因页面刷新或服务重启被中断，已标为失败，请重新批量执行。`
      );
    }
    setCacheMessage(
      `已恢复本地缓存：${cached.parsed.filename}（${new Date(cached.timestamp).toLocaleString("zh-CN")}）`
    );
    cacheHydratedRef.current = true;
  }, []);

  useEffect(() => {
    if (!batchRunning) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "批量打分进行中，离开页面会中断任务";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [batchRunning]);

  useEffect(() => {
    if (!parsed || !cacheHydratedRef.current) return;
    // 批量进行中不写 localStorage，避免大 JSON 频繁序列化导致页面卡顿/刷新
    if (batchRunning) return;

    const timer = window.setTimeout(() => {
      saveCache({
        parsed,
        concurrency,
        stubOnly,
        storeOpsFilter,
        scoreRangeMin,
        scoreRangeMax,
        scoreStatusFilter,
        gzcodeFilter,
      });
    }, 2000);

    return () => window.clearTimeout(timer);
  }, [
    parsed,
    batchRunning,
    concurrency,
    stubOnly,
    storeOpsFilter,
    scoreRangeMin,
    scoreRangeMax,
    scoreStatusFilter,
    gzcodeFilter,
  ]);

  const tableColumns = useMemo(
    () => (parsed ? getTableColumns(parsed.headers) : []),
    [parsed]
  );

  const storeOpsKeywords = useMemo(() => parseStoreOpsFilter(storeOpsFilter), [storeOpsFilter]);

  const scoreRange = useMemo(() => {
    return resolveScoreRange(scoreRangeMin, scoreRangeMax);
  }, [scoreRangeMin, scoreRangeMax]);

  const gzcodeCodes = useMemo(() => parseGzcodeFilter(gzcodeFilter), [gzcodeFilter]);

  const batchTargetRows = useMemo(() => {
    if (!parsed) return [];
    return parsed.rows.filter((r) => {
      if (r.scoreStatus === "processing") return false;
      if (scoreStatusFilter !== "all" && r.scoreStatus !== scoreStatusFilter) return false;
      if (!rowMatchesStoreOpsFilter(r, storeOpsKeywords)) return false;
      if (!rowMatchesGzcodeFilter(r, gzcodeCodes)) return false;
      return true;
    });
  }, [parsed, scoreStatusFilter, storeOpsKeywords, gzcodeCodes]);

  const stats = useMemo(() => {
    if (!parsed) return null;
    const counts = { pending: 0, processing: 0, success: 0, error: 0 };
    for (const row of parsed.rows) {
      counts[row.scoreStatus] += 1;
    }
    return counts;
  }, [parsed]);

  const batchProgress = useMemo(() => {
    if (!batchRunning || !parsed || batchRowIdsRef.current.size === 0) return null;
    let done = 0;
    let processing = 0;
    for (const row of parsed.rows) {
      if (!batchRowIdsRef.current.has(row._rowId)) continue;
      if (row.scoreStatus === "processing") processing += 1;
      if (row.scoreStatus === "success" || row.scoreStatus === "error") done += 1;
    }
    return { total: batchRowIdsRef.current.size, done, processing };
  }, [batchRunning, parsed, stats]);

  const hasStoreOpsFilter = storeOpsKeywords.length > 0;
  const hasScoreRangeFilter = Boolean(scoreRangeMin.trim() || scoreRangeMax.trim());
  const hasScoreStatusFilter = scoreStatusFilter !== "all";
  const hasGzcodeFilter = gzcodeCodes.length > 0;
  const hasActiveFilter =
    hasStoreOpsFilter || hasScoreRangeFilter || hasScoreStatusFilter || hasGzcodeFilter;

  const filteredRows = useMemo(() => {
    if (!parsed) return [];
    if (hasScoreRangeFilter && !scoreRange.ok) return [];

    let rows = parsed.rows;
    if (hasStoreOpsFilter) {
      rows = rows.filter((r) => rowMatchesStoreOpsFilter(r, storeOpsKeywords));
    }
    if (hasScoreRangeFilter && scoreRange.ok) {
      rows = rows.filter((r) => rowMatchesScoreRange(r, scoreRange));
    }
    if (hasScoreStatusFilter) {
      rows = rows.filter((r) => r.scoreStatus === scoreStatusFilter);
    }
    if (hasGzcodeFilter) {
      rows = rows.filter((r) => rowMatchesGzcodeFilter(r, gzcodeCodes));
    }
    return rows;
  }, [
    parsed,
    hasStoreOpsFilter,
    hasScoreRangeFilter,
    hasScoreStatusFilter,
    hasGzcodeFilter,
    scoreStatusFilter,
    storeOpsKeywords,
    scoreRange,
    gzcodeCodes,
  ]);

  const previewRows = useMemo(() => filteredRows.slice(0, 50), [filteredRows]);

  const updateRow = useCallback((rowId: number, patch: RowPatch) => {
    setParsed((prev) => {
      if (!prev) return prev;
      const rows = prev.rows.map((r) => (r._rowId === rowId ? { ...r, ...patch } : r));
      return { ...prev, rows };
    });
  }, []);

  const handleFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    setParseError(null);
    setParsed(null);
    setApiError(null);
    setInterruptNotice(null);
    setStoreOpsFilter("");
    setScoreRangeMin("");
    setScoreRangeMax("");
    setScoreStatusFilter("all");
    setGzcodeFilter("");
    if (!file) return;

    if (!/\.(xlsx|xls|csv)$/i.test(file.name)) {
      setParseError("请上传 .xlsx、.xls 或 .csv 文件");
      return;
    }

    try {
      const result = await parseSpreadsheetFile(file);
      if (!result.sheetName || result.headers.length === 0) {
        setParseError("表格无表头或为空");
        return;
      }
      setParsed(result);
      setCacheMessage(`已缓存：${result.filename}`);
      cacheHydratedRef.current = true;
    } catch (e) {
      setParseError(e instanceof Error ? e.message : "解析失败");
    }
  };

  const handleBatchRun = async () => {
    if (!parsed || batchRunning) return;

    if (!scoreRange.ok) {
      setApiError(scoreRange.error);
      return;
    }
    if (batchTargetRows.length === 0) {
      setApiError("当前筛选条件下没有可执行的记录（处理中的记录除外）");
      return;
    }

    abortRef.current = new AbortController();
    batchRowIdsRef.current = new Set(batchTargetRows.map((r) => r._rowId));
    setBatchRunning(true);
    setApiError(null);

    try {
      await runBatchPipeline(batchTargetRows, updateRow, {
        concurrency,
        maxRetries: 3,
        signal: abortRef.current.signal,
        stubOnly,
      });
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) {
        setApiError(e instanceof Error ? e.message : "批量执行失败");
      }
    } finally {
      abortRef.current = null;
      batchRowIdsRef.current = new Set();
      setBatchRunning(false);
    }
  };

  const stopBatch = () => {
    const ids = batchRowIdsRef.current;
    abortRef.current?.abort();
    setParsed((prev) => {
      if (!prev || ids.size === 0) return prev;
      return {
        ...prev,
        rows: prev.rows.map((r) =>
          ids.has(r._rowId) && r.scoreStatus === "processing"
            ? { ...r, scoreStatus: "pending" as const }
            : r
        ),
      };
    });
    setBatchRunning(false);
  };

  const handleClearCache = () => {
    clearStoredCache();
    setParsed(null);
    setParseError(null);
    setApiError(null);
    setStoreOpsFilter("");
    setScoreRangeMin("");
    setScoreRangeMax("");
    setScoreStatusFilter("all");
    setConcurrency(2);
    setStubOnly(false);
    cacheHydratedRef.current = false;
    setCacheMessage(null);
    setInterruptNotice(null);
  };

  const handleExportXlsx = () => {
    if (!parsed) return;
    exportToXlsx(parsed.filename, parsed.sheetName, parsed.headers, parsed.rows);
  };

  const handleExportCsv = () => {
    if (!parsed) return;
    exportToCsv(parsed.filename, parsed.headers, parsed.rows);
  };

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100">
      <div className="mx-auto w-full max-w-[min(1680px,calc(100vw-1.25rem))] space-y-6 px-3 py-6 pb-10 sm:px-5 lg:px-8 lg:py-8">
        <nav className="flex flex-wrap gap-4 text-sm">
          <Link href="/" className="text-cyan-400 underline-offset-4 hover:text-cyan-300 hover:underline">
            返回首页
          </Link>
          <Link href="/ai-insight-workbench" className="text-violet-400 underline-offset-4 hover:text-violet-300 hover:underline">
            AI执行计划裁判
          </Link>
        </nav>

        <header className="space-y-2">
          <h1 className="font-mono text-2xl font-semibold tracking-wide text-amber-300">
            AI裁判_for_AI缺口分析
          </h1>
          <p className="max-w-3xl text-sm text-slate-400">
            上传 Excel / CSV → 拼接「人工缺口 + 人工行动 + AI 缺口分析」→ 批量评估 AI 洞察与人工基准意图的语义命中率 →
            导出完整结果表。列名支持：本期执行(人工)、下步工作计划(人工)、缺口分析ai 等。
          </p>
        </header>

        <section className="rounded-xl border border-slate-700 bg-slate-900/60 p-4">
          <h2 className="mb-3 font-mono text-sm uppercase tracking-wide text-slate-400">1 / 上传与解析</h2>
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-600 bg-slate-800 px-4 py-2 text-sm hover:border-amber-500/60">
              <input
                type="file"
                accept=".xlsx,.xls,.csv,application/vnd.ms-excel,text/csv"
                className="hidden"
                onChange={(e) => void handleFile(e)}
              />
              选择 Excel / CSV
            </label>
            {parsed ? (
              <button
                type="button"
                onClick={handleClearCache}
                disabled={batchRunning}
                className="rounded-lg border border-slate-600 bg-slate-800 px-4 py-2 text-sm text-slate-300 hover:border-rose-500/50 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-40"
              >
                清除缓存
              </button>
            ) : null}
          </div>
          {parsed ? (
            <p className="mt-2 text-xs text-slate-500">
              当前文件：{parsed.filename} · 工作表「{parsed.sheetName}」· {parsed.rows.length} 行 ·{" "}
              {parsed.headers.length} 列
            </p>
          ) : (
            <p className="mt-2 text-xs text-slate-500">未选择文件</p>
          )}
          {parseError ? <p className="mt-2 text-sm text-rose-400">{parseError}</p> : null}
          {cacheMessage ? <p className="mt-2 text-xs text-emerald-400">{cacheMessage}</p> : null}
        </section>

        {parsed ? (
          <>
            <section className="rounded-xl border border-slate-700 bg-slate-900/60 p-4">
              <h2 className="mb-3 font-mono text-sm uppercase tracking-wide text-slate-400">
                2 / 批量执行
              </h2>
              <div className="flex flex-wrap items-end gap-4">
                <label className="flex flex-col gap-1 text-xs text-slate-400">
                  并发数（建议 1–2，过高易触发 dev 服务重启）
                  <select
                    value={concurrency}
                    onChange={(e) => setConcurrency(Number(e.target.value))}
                    disabled={batchRunning}
                    className="rounded-lg border border-slate-600 bg-slate-950 px-3 py-2 text-sm text-slate-100"
                  >
                    {[1, 2, 3].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex cursor-pointer items-center gap-2 pb-2 text-sm text-slate-400">
                  <input
                    type="checkbox"
                    checked={stubOnly}
                    onChange={(e) => setStubOnly(e.target.checked)}
                    disabled={batchRunning}
                    className="rounded border-slate-600 bg-slate-900"
                  />
                  占位模式（不调模型，用于联调 UI）
                </label>
              </div>

              <div className="mt-4 rounded-lg border border-slate-700/50 bg-slate-800/40 p-3">
                <p className="mb-2 text-xs text-slate-400">
                  <span className="font-medium text-cyan-300">筛选条件</span> · 门店营运对应{" "}
                  <span className="font-mono text-amber-300/90">门店营运</span> 列；状态对应{" "}
                  <span className="font-mono text-amber-300/90">scoreStatus</span> 列；分数对应{" "}
                  <span className="font-mono text-amber-300/90">finalScore</span> 列；专柜编码对应{" "}
                  <span className="font-mono text-amber-300/90">gzcode</span> 列；可组合使用，留空/选「全部」表示不限制
                </p>
                <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
                  <div className="flex flex-wrap items-end gap-3">
                    <span className="pb-2 text-xs font-medium text-slate-500">scoreStatus</span>
                    <label className="flex flex-col gap-1 text-xs text-slate-400">
                      状态
                      <select
                        value={scoreStatusFilter}
                        onChange={(e) =>
                          setScoreStatusFilter(e.target.value as ScoreStatus | "all")
                        }
                        disabled={batchRunning}
                        className="min-w-[7rem] rounded-lg border border-slate-600 bg-slate-950 px-3 py-2 text-sm text-slate-100"
                      >
                        {SCORE_STATUS_FILTER_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <div className="flex flex-wrap items-end gap-3">
                    <span className="pb-2 text-xs font-medium text-slate-500">门店营运</span>
                    <label className="flex flex-col gap-1 text-xs text-slate-400">
                      关键词
                      <input
                        type="text"
                        value={storeOpsFilter}
                        onChange={(e) => setStoreOpsFilter(e.target.value)}
                        disabled={batchRunning}
                        placeholder="如: 张三，支持逗号分隔"
                        className="min-w-[12rem] rounded-lg border border-slate-600 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600"
                      />
                    </label>
                  </div>
                  <div className="flex flex-wrap items-end gap-3">
                    <span className="pb-2 text-xs font-medium text-slate-500">finalScore</span>
                    <label className="flex flex-col gap-1 text-xs text-slate-400">
                      最低分
                      <input
                        type="number"
                        min={0}
                        max={100}
                        step="0.01"
                        value={scoreRangeMin}
                        onChange={(e) => setScoreRangeMin(e.target.value)}
                        disabled={batchRunning}
                        placeholder="如: 0"
                        className="w-24 rounded-lg border border-slate-600 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600"
                      />
                    </label>
                    <span className="pb-2 text-slate-500">–</span>
                    <label className="flex flex-col gap-1 text-xs text-slate-400">
                      最高分
                      <input
                        type="number"
                        min={0}
                        max={100}
                        step="0.01"
                        value={scoreRangeMax}
                        onChange={(e) => setScoreRangeMax(e.target.value)}
                        disabled={batchRunning}
                        placeholder="如: 100"
                        className="w-24 rounded-lg border border-slate-600 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600"
                      />
                    </label>
                  </div>
                  <div className="flex flex-wrap items-end gap-3">
                    <span className="pb-2 text-xs font-medium text-slate-500">gzcode</span>
                    <label className="flex flex-col gap-1 text-xs text-slate-400">
                      专柜编码
                      <input
                        type="text"
                        value={gzcodeFilter}
                        onChange={(e) => setGzcodeFilter(e.target.value)}
                        disabled={batchRunning}
                        placeholder="如: AH05-A0HW7"
                        className="min-w-[12rem] rounded-lg border border-slate-600 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600"
                      />
                    </label>
                  </div>
                </div>
                <p className="mt-2 text-xs text-slate-500">
                  {!scoreRange.ok ? (
                    <span className="text-rose-400">{scoreRange.error}</span>
                  ) : (
                    <>
                      看板匹配{" "}
                      <span className="font-mono text-slate-300">{filteredRows.length}</span> 行
                      {hasActiveFilter ? (
                        <span className="ml-2 text-slate-600">
                          {hasStoreOpsFilter ? <>门店营运 {storeOpsKeywords.join("、")}</> : null}
                          {hasStoreOpsFilter && hasScoreRangeFilter ? " · " : null}
                          {hasScoreRangeFilter ? (
                            <>
                              分数{" "}
                              {scoreRange.min !== null ? scoreRange.min : "—"}
                              {"–"}
                              {scoreRange.max !== null ? scoreRange.max : "—"}
                            </>
                          ) : null}
                          {(hasStoreOpsFilter || hasScoreRangeFilter) && hasScoreStatusFilter
                            ? " · "
                            : null}
                          {hasScoreStatusFilter ? (
                            <>状态 {STATUS_LABEL[scoreStatusFilter]}</>
                          ) : null}
                          {(hasStoreOpsFilter ||
                            hasScoreRangeFilter ||
                            hasScoreStatusFilter) &&
                          hasGzcodeFilter
                            ? " · "
                            : null}
                          {hasGzcodeFilter ? (
                            <>gzcode {gzcodeCodes.join("、")}</>
                          ) : null}
                        </span>
                      ) : null}
                      · 批量执行{" "}
                      <span className="font-mono text-amber-300">{batchTargetRows.length}</span> 条
                      <span className="ml-1 text-slate-600">
                        （门店营运 + 状态 + gzcode 筛选内非处理中的记录，含已完成可重跑）
                      </span>
                    </>
                  )}
                </p>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-4">
                {batchRunning ? (
                  <button
                    type="button"
                    onClick={stopBatch}
                    className="rounded-lg border border-rose-600/60 bg-rose-950/40 px-4 py-2 text-sm font-medium text-rose-200 hover:bg-rose-900/50"
                  >
                    停止执行
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleBatchRun()}
                    className="rounded-lg border border-amber-600/60 bg-amber-950/40 px-5 py-2 text-sm font-semibold text-amber-200 hover:bg-amber-900/50"
                  >
                    开始批量执行
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleExportXlsx}
                  className="rounded-lg border border-emerald-600/60 bg-emerald-950/40 px-4 py-2 text-sm text-emerald-200 hover:bg-emerald-900/50"
                >
                  导出 Excel
                </button>
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="rounded-lg border border-emerald-600/50 bg-emerald-950/30 px-4 py-2 text-sm text-emerald-200/90 hover:bg-emerald-900/40"
                >
                  导出 CSV
                </button>
              </div>

              {interruptNotice ? (
                <p className="mt-3 rounded-lg border border-amber-500/40 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
                  {interruptNotice}
                </p>
              ) : null}
              {batchRunning ? (
                <p className="mt-3 rounded-lg border border-blue-500/35 bg-blue-950/25 px-3 py-2 text-xs text-blue-200">
                  批量进行中，请勿刷新页面。长时间批量建议用终端执行{" "}
                  <span className="font-mono text-blue-100">npm run start:3000</span>{" "}
                 （生产模式，无 HMR / dev 自动重启）。
                </p>
              ) : (
                <p className="mt-3 text-xs text-slate-600">
                  长时间批量打分若页面总被刷回，请改用{" "}
                  <span className="font-mono text-slate-400">npm run start:3000</span>{" "}
                  启动（需先 build，无热更新）。
                </p>
              )}
              {stats ? (
                <p className="mt-3 text-xs text-slate-500">
                  {batchRunning && batchProgress ? (
                    <>
                      <span className="font-medium text-blue-300">
                        批量进行中 {batchProgress.done}/{batchProgress.total}
                      </span>
                      {batchProgress.processing > 0 ? (
                        <span className="ml-2 text-slate-400">
                          （当前 {batchProgress.processing} 条打分中，每条约 20–60 秒，请耐心等待）
                        </span>
                      ) : batchProgress.done < batchProgress.total ? (
                        <span className="ml-2 text-slate-400">（排队/重试中…）</span>
                      ) : null}
                      <span className="mx-2 text-slate-700">·</span>
                    </>
                  ) : null}
                  等待 {stats.pending} · 处理中 {stats.processing} · 已完成 {stats.success} · 失败{" "}
                  {stats.error}
                </p>
              ) : null}
              {apiError ? <p className="mt-2 text-sm text-rose-400">{apiError}</p> : null}
            </section>

            <section className="rounded-xl border border-slate-700 bg-slate-900/60 p-4 lg:p-5">
              <h2 className="mb-4 font-mono text-sm uppercase tracking-wide text-slate-400">
                3 / 数据看板
                {hasActiveFilter && scoreRange.ok
                  ? `（筛选后 ${filteredRows.length} 行）`
                  : "（预览前 50 行）"}
              </h2>
              <div className="max-h-[min(76vh,900px)] overflow-auto rounded-xl border border-slate-600/80 bg-[#0a0f1a] p-3">
                {hasActiveFilter && scoreRange.ok && filteredRows.length === 0 ? (
                  <p className="px-2 py-6 text-center text-sm text-slate-500">当前筛选条件下无匹配记录</p>
                ) : (
                <table className="min-w-max border-separate border-spacing-0 text-sm">
                  <thead className="sticky top-0 z-10 bg-[#121a2c]">
                    <tr>
                      <th className="sticky left-0 z-20 min-w-[3rem] border border-slate-700 bg-[#121a2c] px-3 py-2 text-left text-xs font-semibold text-slate-400">
                        #
                      </th>
                      {tableColumns.map((col) => (
                        <th
                          key={col}
                          className={`border border-slate-700 px-3 py-2 text-left text-xs font-semibold ${
                            ["aiInput", "scoreStatus", "finalScore", "processDetails"].includes(col)
                              ? "text-amber-300/95"
                              : "text-emerald-300/95"
                          }`}
                        >
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {previewRows.map((row) => (
                      <WorkbenchTableRow key={row._rowId} row={row} columns={tableColumns} />
                    ))}
                  </tbody>
                </table>
                )}
              </div>
              {hasActiveFilter && scoreRange.ok ? (
                <p className="mt-2 text-xs text-slate-500">
                  数据看板已按筛选条件展示 {Math.min(filteredRows.length, 50)} / {filteredRows.length} 行；导出仍包含全部{" "}
                  {parsed.rows.length} 行。
                </p>
              ) : parsed.rows.length > 50 ? (
                <p className="mt-2 text-xs text-slate-500">
                  预览仅展示前 50 行；导出包含全部 {parsed.rows.length} 行。
                </p>
              ) : null}
            </section>
          </>
        ) : null}
      </div>
    </main>
  );
}

function WorkbenchTableRow({
  row,
  columns,
}: {
  row: WorkbenchRow;
  columns: string[];
}) {
  return (
    <tr className="odd:bg-[#0d121c]/80 even:bg-[#0a0f1a]">
      <td className="sticky left-0 z-[1] border border-slate-800 bg-[#0f1522] px-3 py-2 font-mono text-xs font-semibold tabular-nums text-cyan-300/90">
        {row._rowId + 1}
      </td>
      {columns.map((col) => (
        <td key={col} className={cellClass(col)}>
          {col === "scoreStatus" ? (
            <span className={statusBadgeClass(row.scoreStatus)}>
              {statusLabel(row.scoreStatus, row.aiInput)}
            </span>
          ) : col === "aiInput" ? (
            <GapAnalysisInputHighlighted
              aiInput={row.aiInput}
              processDetails={row.processDetails}
              scoreStatus={row.scoreStatus}
            />
          ) : (
            String(row[col] ?? "") || <span className="text-slate-600">—</span>
          )}
        </td>
      ))}
    </tr>
  );
}
