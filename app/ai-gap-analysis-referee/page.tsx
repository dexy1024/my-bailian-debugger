"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GapAnalysisInputHighlighted } from "@/app/components/GapAnalysisInputHighlighted";
import { PlanWeaponMappingHighlighted } from "@/app/components/PlanWeaponMappingHighlighted";
import { ProcessDetailsHighlighted } from "@/app/components/ProcessDetailsHighlighted";
import {
  countPlanWeaponExportableRows,
  exportPlanWeaponsToXlsx,
} from "@/app/lib/ai-gap-analysis-referee/export-plan-weapons-spreadsheet";
import { exportToCsv, exportToXlsx } from "@/app/lib/ai-gap-analysis-referee/export-spreadsheet";
import { getTableColumns, parseSpreadsheetFile } from "@/app/lib/ai-gap-analysis-referee/parse-spreadsheet";
import { getRowCounterCode } from "@/app/lib/excel-referee";
import {
  runBatchPipeline,
  runHumanGapExtractBatch,
  runPlanWeaponExtractBatch,
} from "@/app/lib/ai-gap-analysis-referee/pipeline";
import type {
  HumanGapExtractSource,
  ManualVerdict,
  ParsedSheet,
  RowPatch,
  ScoreStatus,
  WorkbenchRow,
} from "@/app/lib/ai-gap-analysis-referee/types";
import { parsePlanWeaponMappingsJson } from "@/app/lib/ai-gap-analysis-referee/plan-weapon-mappings-json";
import { PLAN_WEAPON_MAPPING_COLUMN } from "@/app/lib/ai-gap-analysis-referee/types";

const LS_CACHE_KEY = "ai-gap-analysis-referee-cache";
const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

type CachedData = {
  parsed: ParsedSheet;
  concurrency: number;
  stubOnly: boolean;
  serialRangeStart: string;
  serialRangeEnd: string;
  storeOpsFilter: string;
  scoreRangeMin: string;
  scoreRangeMax: string;
  scoreStatusFilter: ScoreStatus | "all";
  aiInputStatusFilter?: HumanGapExtractSource | "all";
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

const AI_INPUT_STATUS_FILTER_OPTIONS: Array<{
  value: HumanGapExtractSource | "all";
  label: string;
}> = [
  { value: "all", label: "全部" },
  { value: "pending", label: "未生成 aiInput" },
  { value: "llm", label: "已生成(LLM)" },
  { value: "rules", label: "已生成(规则)" },
  { value: "empty", label: "无人工缺口" },
];

function normalizeManualVerdict(raw: unknown): ManualVerdict {
  const v = String(raw ?? "").trim().toLowerCase();
  if (v === "agree" || v === "认同" || v === "✓" || v === "yes") return "agree";
  if (v === "disagree" || v === "不认同" || v === "✗" || v === "x" || v === "no") return "disagree";
  return "";
}

function ensureManualReviewFields(row: WorkbenchRow): WorkbenchRow {
  return {
    ...row,
    manualVerdict: normalizeManualVerdict(row.manualVerdict),
    manualReason: String(row.manualReason ?? "").trim(),
    humanGapAnalysis: String(row.humanGapAnalysis ?? ""),
    humanGapExtractSource: row.humanGapExtractSource ?? "pending",
    planWeaponMappingsJson: String(row.planWeaponMappingsJson ?? "[]"),
    planWeaponExtractStatus: row.planWeaponExtractStatus ?? "pending",
    planWeaponExtractError: String(row.planWeaponExtractError ?? ""),
  };
}

function normalizeRestoredRows(rows: WorkbenchRow[]): {
  rows: WorkbenchRow[];
  interrupted: number;
  extractInterrupted: number;
  weaponExtractInterrupted: number;
} {
  let interrupted = 0;
  let extractInterrupted = 0;
  let weaponExtractInterrupted = 0;
  const normalized = rows.map((r) => {
    const base = ensureManualReviewFields(r);
    let next = base;
    if (base.humanGapExtractSource === "extracting") {
      extractInterrupted += 1;
      next = { ...next, humanGapExtractSource: "pending" as const };
    }
    if (base.planWeaponExtractStatus === "extracting") {
      weaponExtractInterrupted += 1;
      next = { ...next, planWeaponExtractStatus: "pending" as const };
    }
    if (next.scoreStatus !== "processing") return next;
    interrupted += 1;
    return {
      ...next,
      scoreStatus: "error" as const,
      finalScore: "",
      gapDiagnosis: "",
      processDetails:
        "【打分失败】批量被中断（页面刷新或 dev 服务重启），请重新执行",
    };
  });
  return { rows: normalized, interrupted, extractInterrupted, weaponExtractInterrupted };
}

function loadCache(): (CachedData & {
  interrupted?: number;
  extractInterrupted?: number;
  weaponExtractInterrupted?: number;
}) | null {
  try {
    const raw = localStorage.getItem(LS_CACHE_KEY);
    if (!raw) return null;
    const cached = JSON.parse(raw) as CachedData;
    if (!cached.parsed?.rows?.length) return null;
    if (Date.now() - cached.timestamp > CACHE_MAX_AGE_MS) {
      localStorage.removeItem(LS_CACHE_KEY);
      return null;
    }
    const { rows, interrupted, extractInterrupted, weaponExtractInterrupted } =
      normalizeRestoredRows(cached.parsed.rows);
    return {
      ...cached,
      interrupted: interrupted > 0 ? interrupted : undefined,
      extractInterrupted: extractInterrupted > 0 ? extractInterrupted : undefined,
      weaponExtractInterrupted:
        weaponExtractInterrupted > 0 ? weaponExtractInterrupted : undefined,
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
  if (col === PLAN_WEAPON_MAPPING_COLUMN) {
    return `${base} min-w-[min(24rem,75vw)] max-w-[40rem]`;
  }
  if (col === "scoreStatus" || col === "finalScore") {
    return `${base} min-w-[6rem]`;
  }
  if (col === "gapDiagnosis") {
    return `${base} min-w-[min(24rem,70vw)] max-w-[36rem]`;
  }
  return `${base} min-w-[9rem] max-w-[20rem]`;
}

/** 解析 1-based 序号区间，留空表示不限制 */
function resolveSerialRange(
  totalRows: number,
  startText: string,
  endText: string
): { ok: true; indices: number[] } | { ok: false; error: string } {
  const startRaw = startText.trim();
  const endRaw = endText.trim();

  if (!startRaw && !endRaw) {
    return { ok: true, indices: Array.from({ length: totalRows }, (_, i) => i) };
  }

  if (!startRaw || !endRaw) {
    return { ok: false, error: "请填写完整的序号区间（起始与结束）" };
  }

  const start = Number.parseInt(startRaw, 10);
  const end = Number.parseInt(endRaw, 10);

  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return { ok: false, error: "序号必须为有效数字" };
  }
  if (start < 1 || end < start) {
    return { ok: false, error: "序号区间无效：起始需 ≥ 1，且结束 ≥ 起始" };
  }
  if (start > totalRows) {
    return { ok: false, error: `起始序号超出范围，当前共 ${totalRows} 行（有效 1–${totalRows}）` };
  }

  const actualEnd = Math.min(end, totalRows);
  return {
    ok: true,
    indices: Array.from({ length: actualEnd - start + 1 }, (_, i) => start - 1 + i),
  };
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

function normalizeGzcodeForMatch(value: string): string {
  return value
    .trim()
    .replace(/[\uFF0D\u2010-\u2015\u2212]/g, "-")
    .replace(/\u00A0/g, " ")
    .toLowerCase();
}

function rowMatchesGzcodeFilter(
  row: WorkbenchRow,
  codes: string[],
  headers: readonly string[]
): boolean {
  if (codes.length === 0) return true;
  const rowGzcode = normalizeGzcodeForMatch(
    getRowCounterCode(row as unknown as Record<string, string>, headers)
  );
  if (!rowGzcode) return false;
  return codes.some((c) => rowGzcode === normalizeGzcodeForMatch(c));
}

export default function AiGapAnalysisRefereePage() {
  const [parsed, setParsed] = useState<ParsedSheet | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [batchRunning, setBatchRunning] = useState(false);
  const [humanGapExtractRunning, setHumanGapExtractRunning] = useState(false);
  const [weaponExtractRunning, setWeaponExtractRunning] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [concurrency, setConcurrency] = useState(2);
  const [stubOnly, setStubOnly] = useState(false);
  const [serialRangeStart, setSerialRangeStart] = useState("");
  const [serialRangeEnd, setSerialRangeEnd] = useState("");
  const [storeOpsFilter, setStoreOpsFilter] = useState("");
  const [scoreRangeMin, setScoreRangeMin] = useState("");
  const [scoreRangeMax, setScoreRangeMax] = useState("");
  const [scoreStatusFilter, setScoreStatusFilter] = useState<ScoreStatus | "all">("all");
  const [aiInputStatusFilter, setAiInputStatusFilter] = useState<HumanGapExtractSource | "all">("all");
  const [gzcodeFilter, setGzcodeFilter] = useState("");
  const [selectedRowIds, setSelectedRowIds] = useState<Set<number>>(() => new Set());
  const [cacheMessage, setCacheMessage] = useState<string | null>(null);
  const [interruptNotice, setInterruptNotice] = useState<string | null>(null);
  const [extractCompleteNotice, setExtractCompleteNotice] = useState<string | null>(null);
  const [weaponExtractCompleteNotice, setWeaponExtractCompleteNotice] = useState<string | null>(
    null
  );

  const abortRef = useRef<AbortController | null>(null);
  const extractAbortRef = useRef<AbortController | null>(null);
  const weaponExtractAbortRef = useRef<AbortController | null>(null);
  const extractRowIdsRef = useRef<Set<number>>(new Set());
  const weaponExtractRowIdsRef = useRef<Set<number>>(new Set());
  const batchRowIdsRef = useRef<Set<number>>(new Set());
  const cacheHydratedRef = useRef(false);

  const extractDoneRef = useRef(0);
  const weaponExtractDoneRef = useRef(0);

  const updateRow = useCallback((rowId: number, patch: RowPatch) => {
    setParsed((prev) => {
      if (!prev) return prev;
      const rows = prev.rows.map((r) => (r._rowId === rowId ? { ...r, ...patch } : r));
      return { ...prev, rows };
    });
  }, []);

  const runHumanGapExtractOnRows = useCallback(
    async (rows: WorkbenchRow[], options?: { force?: boolean }) => {
      if (rows.length === 0) return;

      extractAbortRef.current?.abort();
      extractAbortRef.current = new AbortController();
      extractRowIdsRef.current = new Set(rows.map((r) => r._rowId));
      extractDoneRef.current = 0;
      setHumanGapExtractRunning(true);
      setApiError(null);
      setExtractCompleteNotice(null);

      if (options?.force ?? true) {
        for (const row of rows) {
          updateRow(row._rowId, { humanGapExtractSource: "pending" });
        }
      }

      const onExtractUpdate = (rowId: number, patch: RowPatch) => {
        updateRow(rowId, patch);
        const src = patch.humanGapExtractSource;
        if (src && src !== "pending" && src !== "extracting") {
          extractDoneRef.current += 1;
        }
      };

      let aborted = false;
      try {
        await runHumanGapExtractBatch(rows, onExtractUpdate, {
          concurrency,
          stubOnly,
          signal: extractAbortRef.current.signal,
          force: options?.force ?? true,
        });
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") {
          aborted = true;
        } else {
          setApiError(e instanceof Error ? e.message : "人工缺口切分失败");
        }
      } finally {
        const total = extractRowIdsRef.current.size;
        const done = extractDoneRef.current;
        const stuckIds = new Set(extractRowIdsRef.current);
        extractAbortRef.current = null;
        extractRowIdsRef.current = new Set();
        setHumanGapExtractRunning(false);

        if (stuckIds.size > 0) {
          setParsed((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              rows: prev.rows.map((r) =>
                stuckIds.has(r._rowId) && r.humanGapExtractSource === "extracting"
                  ? { ...r, humanGapExtractSource: "pending" as const }
                  : r
              ),
            };
          });
        }

        if (!aborted && total > 0) {
          setExtractCompleteNotice(`aiInput 生成完成：${done}/${total} 条`);
        }
      }
    },
    [concurrency, stubOnly, updateRow]
  );

  const runPlanWeaponExtractOnRows = useCallback(
    async (rows: WorkbenchRow[]) => {
      if (rows.length === 0) return;

      weaponExtractAbortRef.current?.abort();
      weaponExtractAbortRef.current = new AbortController();
      weaponExtractRowIdsRef.current = new Set(rows.map((r) => r._rowId));
      weaponExtractDoneRef.current = 0;
      setWeaponExtractRunning(true);
      setApiError(null);
      setWeaponExtractCompleteNotice(null);

      const onWeaponUpdate = (rowId: number, patch: RowPatch) => {
        updateRow(rowId, patch);
        const st = patch.planWeaponExtractStatus;
        if (st && st !== "pending" && st !== "extracting") {
          weaponExtractDoneRef.current += 1;
        }
      };

      let aborted = false;
      try {
        await runPlanWeaponExtractBatch(rows, onWeaponUpdate, {
          concurrency,
          stubOnly,
          signal: weaponExtractAbortRef.current.signal,
          force: true,
          headers: parsed?.headers,
        });
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") {
          aborted = true;
        } else {
          setApiError(e instanceof Error ? e.message : "计划武器提取失败");
        }
      } finally {
        const total = weaponExtractRowIdsRef.current.size;
        const done = weaponExtractDoneRef.current;
        const stuckIds = new Set(weaponExtractRowIdsRef.current);
        weaponExtractAbortRef.current = null;
        weaponExtractRowIdsRef.current = new Set();
        setWeaponExtractRunning(false);

        if (stuckIds.size > 0) {
          setParsed((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              rows: prev.rows.map((r) =>
                stuckIds.has(r._rowId) && r.planWeaponExtractStatus === "extracting"
                  ? { ...r, planWeaponExtractStatus: "pending" as const }
                  : r
              ),
            };
          });
        }

        if (!aborted && total > 0) {
          setWeaponExtractCompleteNotice(`计划武器提取完成：${done}/${total} 条`);
        }
      }
    },
    [concurrency, stubOnly, updateRow, parsed?.headers]
  );

  useEffect(() => {
    const cached = loadCache();
    if (!cached) return;
    setParsed(cached.parsed);
    setConcurrency(Math.min(3, Math.max(1, cached.concurrency || 2)));
    setStubOnly(cached.stubOnly);
    setSerialRangeStart(cached.serialRangeStart ?? "");
    setSerialRangeEnd(cached.serialRangeEnd ?? "");
    setStoreOpsFilter(cached.storeOpsFilter ?? "");
    setScoreRangeMin(cached.scoreRangeMin ?? "");
    setScoreRangeMax(cached.scoreRangeMax ?? "");
    setScoreStatusFilter(cached.scoreStatusFilter ?? "all");
    setAiInputStatusFilter(cached.aiInputStatusFilter ?? "all");
    setGzcodeFilter(cached.gzcodeFilter ?? "");
    if (cached.interrupted) {
      setInterruptNotice(
        `检测到 ${cached.interrupted} 条打分因页面刷新或服务重启被中断，已标为失败，请重新批量执行。`
      );
    } else if (cached.extractInterrupted) {
      setInterruptNotice(
        `检测到 ${cached.extractInterrupted} 条 aiInput 生成因页面刷新被中断，已重置为未生成，请重新点击「生成 aiInput」。`
      );
    } else if (cached.weaponExtractInterrupted) {
      setInterruptNotice(
        `检测到 ${cached.weaponExtractInterrupted} 条计划武器提取因页面刷新被中断，已重置为未提取，请重新点击「提取计划武器」。`
      );
    }
    setCacheMessage(
      `已恢复本地缓存：${cached.parsed.filename}（${new Date(cached.timestamp).toLocaleString("zh-CN")}）`
    );
    cacheHydratedRef.current = true;
  }, []);

  useEffect(() => {
    if (!batchRunning && !humanGapExtractRunning && !weaponExtractRunning) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = batchRunning
        ? "批量打分进行中，离开页面会中断任务"
        : weaponExtractRunning
          ? "计划武器提取进行中，离开页面会中断任务"
          : "人工缺口切分进行中，离开页面会中断任务";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [batchRunning, humanGapExtractRunning, weaponExtractRunning]);

  useEffect(() => {
    if (!parsed || !cacheHydratedRef.current) return;
    // 批量进行中不写 localStorage，避免大 JSON 频繁序列化导致页面卡顿/刷新
    if (batchRunning || humanGapExtractRunning || weaponExtractRunning) return;

    const timer = window.setTimeout(() => {
      saveCache({
        parsed,
        concurrency,
        stubOnly,
        serialRangeStart,
        serialRangeEnd,
        storeOpsFilter,
        scoreRangeMin,
        scoreRangeMax,
        scoreStatusFilter,
        gzcodeFilter,
        aiInputStatusFilter,
      });
    }, 2000);

    return () => window.clearTimeout(timer);
  }, [
    parsed,
    batchRunning,
    humanGapExtractRunning,
    weaponExtractRunning,
    concurrency,
    stubOnly,
    serialRangeStart,
    serialRangeEnd,
    storeOpsFilter,
    scoreRangeMin,
    scoreRangeMax,
    scoreStatusFilter,
    gzcodeFilter,
    aiInputStatusFilter,
  ]);

  const tableColumns = useMemo(
    () => (parsed ? getTableColumns(parsed.headers) : []),
    [parsed]
  );

  const storeOpsKeywords = useMemo(() => parseStoreOpsFilter(storeOpsFilter), [storeOpsFilter]);

  const serialRange = useMemo(() => {
    if (!parsed) return { ok: true as const, indices: [] as number[] };
    return resolveSerialRange(parsed.rows.length, serialRangeStart, serialRangeEnd);
  }, [parsed, serialRangeStart, serialRangeEnd]);

  const scoreRange = useMemo(() => {
    return resolveScoreRange(scoreRangeMin, scoreRangeMax);
  }, [scoreRangeMin, scoreRangeMax]);

  const gzcodeCodes = useMemo(() => parseGzcodeFilter(gzcodeFilter), [gzcodeFilter]);

  const batchTargetRows = useMemo(() => {
    if (!parsed || selectedRowIds.size === 0) return [];
    return parsed.rows.filter((r) => {
      if (!selectedRowIds.has(r._rowId) || r.scoreStatus === "processing") return false;
      if ((r.humanGapExtractSource ?? "pending") === "pending") return false;
      if (!r.aiInput.trim()) return false;
      return true;
    });
  }, [parsed, selectedRowIds]);

  const aiInputTargetRows = useMemo(() => {
    if (!parsed || selectedRowIds.size === 0) return [];
    return parsed.rows.filter(
      (r) => selectedRowIds.has(r._rowId) && r.scoreStatus !== "processing"
    );
  }, [parsed, selectedRowIds]);

  const weaponExtractTargetRows = useMemo(() => {
    if (!parsed || selectedRowIds.size === 0) return [];
    return parsed.rows.filter(
      (r) => selectedRowIds.has(r._rowId) && r.scoreStatus !== "processing"
    );
  }, [parsed, selectedRowIds]);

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

  const aiInputExtractProgress = useMemo(() => {
    if (!humanGapExtractRunning || !parsed || extractRowIdsRef.current.size === 0) return null;
    let done = 0;
    let processing = 0;
    let pending = 0;
    for (const row of parsed.rows) {
      if (!extractRowIdsRef.current.has(row._rowId)) continue;
      const src = row.humanGapExtractSource ?? "pending";
      if (src === "pending") pending += 1;
      else if (src === "extracting") processing += 1;
      else done += 1;
    }
    return { total: extractRowIdsRef.current.size, done, processing, pending };
  }, [humanGapExtractRunning, parsed]);

  const weaponExtractProgress = useMemo(() => {
    if (!weaponExtractRunning || !parsed || weaponExtractRowIdsRef.current.size === 0)
      return null;
    let done = 0;
    let processing = 0;
    let pending = 0;
    for (const row of parsed.rows) {
      if (!weaponExtractRowIdsRef.current.has(row._rowId)) continue;
      const st = row.planWeaponExtractStatus ?? "pending";
      if (st === "pending") pending += 1;
      else if (st === "extracting") processing += 1;
      else done += 1;
    }
    return { total: weaponExtractRowIdsRef.current.size, done, processing, pending };
  }, [weaponExtractRunning, parsed]);

  const hasSerialRangeFilter = Boolean(serialRangeStart.trim() || serialRangeEnd.trim());
  const hasStoreOpsFilter = storeOpsKeywords.length > 0;
  const hasScoreRangeFilter = Boolean(scoreRangeMin.trim() || scoreRangeMax.trim());
  const hasScoreStatusFilter = scoreStatusFilter !== "all";
  const hasAiInputStatusFilter = aiInputStatusFilter !== "all";
  const hasGzcodeFilter = gzcodeCodes.length > 0;
  const hasActiveFilter =
    hasSerialRangeFilter ||
    hasStoreOpsFilter ||
    hasScoreRangeFilter ||
    hasScoreStatusFilter ||
    hasAiInputStatusFilter ||
    hasGzcodeFilter;

  const filteredRows = useMemo(() => {
    if (!parsed) return [];
    if (hasSerialRangeFilter && !serialRange.ok) return [];
    if (hasScoreRangeFilter && !scoreRange.ok) return [];

    let rows = parsed.rows;
    if (hasSerialRangeFilter && serialRange.ok) {
      const allowed = new Set(serialRange.indices);
      rows = rows.filter((r) => allowed.has(r._rowId));
    }
    if (hasStoreOpsFilter) {
      rows = rows.filter((r) => rowMatchesStoreOpsFilter(r, storeOpsKeywords));
    }
    if (hasScoreRangeFilter && scoreRange.ok) {
      rows = rows.filter((r) => rowMatchesScoreRange(r, scoreRange));
    }
    if (hasScoreStatusFilter) {
      rows = rows.filter((r) => r.scoreStatus === scoreStatusFilter);
    }
    if (hasAiInputStatusFilter) {
      rows = rows.filter(
        (r) => (r.humanGapExtractSource ?? "pending") === aiInputStatusFilter
      );
    }
    if (hasGzcodeFilter) {
      rows = rows.filter((r) => rowMatchesGzcodeFilter(r, gzcodeCodes, parsed.headers));
    }
    return rows;
  }, [
    parsed,
    hasSerialRangeFilter,
    hasStoreOpsFilter,
    hasScoreRangeFilter,
    hasScoreStatusFilter,
    hasAiInputStatusFilter,
    hasGzcodeFilter,
    scoreStatusFilter,
    aiInputStatusFilter,
    serialRange,
    storeOpsKeywords,
    scoreRange,
    gzcodeCodes,
  ]);

  const previewRows = useMemo(() => filteredRows.slice(0, 50), [filteredRows]);

  const allFilteredSelected =
    filteredRows.length > 0 && filteredRows.every((r) => selectedRowIds.has(r._rowId));

  const toggleRowSelected = useCallback((rowId: number) => {
    setSelectedRowIds((prev) => {
      const next = new Set(prev);
      if (next.has(rowId)) next.delete(rowId);
      else next.add(rowId);
      return next;
    });
  }, []);

  const selectAllFiltered = useCallback(() => {
    setSelectedRowIds(new Set(filteredRows.map((r) => r._rowId)));
  }, [filteredRows]);

  const clearSelection = useCallback(() => {
    setSelectedRowIds(new Set());
  }, []);

  const handleExtractPlanWeapons = async () => {
    if (!parsed || humanGapExtractRunning || batchRunning || weaponExtractRunning) return;
    if (weaponExtractTargetRows.length === 0) {
      setApiError("请先在数据看板勾选要提取计划武器的记录");
      return;
    }
    setInterruptNotice(null);
    await runPlanWeaponExtractOnRows(weaponExtractTargetRows);
  };

  const stopWeaponExtract = () => {
    const ids = weaponExtractRowIdsRef.current;
    weaponExtractAbortRef.current?.abort();
    setParsed((prev) => {
      if (!prev || ids.size === 0) return prev;
      return {
        ...prev,
        rows: prev.rows.map((r) =>
          ids.has(r._rowId) && r.planWeaponExtractStatus === "extracting"
            ? { ...r, planWeaponExtractStatus: "pending" as const }
            : r
        ),
      };
    });
    weaponExtractRowIdsRef.current = new Set();
    setWeaponExtractRunning(false);
    setWeaponExtractCompleteNotice(null);
    setInterruptNotice(
      "计划武器提取已手动停止；已完成的行保留结果，未完成的行仍为未提取状态。"
    );
  };

  const handleGenerateAiInput = async () => {
    if (!parsed || humanGapExtractRunning || batchRunning || weaponExtractRunning) return;
    if (aiInputTargetRows.length === 0) {
      setApiError("请先在数据看板勾选要生成 aiInput 的记录");
      return;
    }
    setInterruptNotice(null);
    await runHumanGapExtractOnRows(aiInputTargetRows, { force: true });
  };

  const stopExtract = () => {
    const ids = extractRowIdsRef.current;
    extractAbortRef.current?.abort();
    setParsed((prev) => {
      if (!prev || ids.size === 0) return prev;
      return {
        ...prev,
        rows: prev.rows.map((r) =>
          ids.has(r._rowId) && r.humanGapExtractSource === "extracting"
            ? { ...r, humanGapExtractSource: "pending" as const }
            : r
        ),
      };
    });
    extractRowIdsRef.current = new Set();
    setHumanGapExtractRunning(false);
    setExtractCompleteNotice(null);
    setInterruptNotice("aiInput 生成已手动停止；已完成的行保留结果，未完成的行仍为未生成状态。");
  };

  const handleFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    setParseError(null);
    setParsed(null);
    setApiError(null);
    setInterruptNotice(null);
    setExtractCompleteNotice(null);
    setWeaponExtractCompleteNotice(null);
    setSerialRangeStart("");
    setSerialRangeEnd("");
    setStoreOpsFilter("");
    setScoreRangeMin("");
    setScoreRangeMax("");
    setScoreStatusFilter("all");
    setAiInputStatusFilter("all");
    setGzcodeFilter("");
    setSelectedRowIds(new Set());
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
      setCacheMessage(
        `已解析：${result.filename}（${result.rows.length} 行）。请勾选记录后点击「生成 aiInput」`
      );
      cacheHydratedRef.current = true;
    } catch (e) {
      setParseError(e instanceof Error ? e.message : "解析失败");
    }
  };

  const handleBatchRun = async () => {
    if (!parsed || batchRunning || humanGapExtractRunning || weaponExtractRunning) return;

    if (selectedRowIds.size === 0) {
      setApiError("请先在数据看板勾选要打分的记录");
      return;
    }
    if (batchTargetRows.length === 0) {
      setApiError("所选记录中无已生成 aiInput 且可打分的行（请先生成 aiInput，并勿选处理中记录）");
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
    setSerialRangeStart("");
    setSerialRangeEnd("");
    setStoreOpsFilter("");
    setScoreRangeMin("");
    setScoreRangeMax("");
    setScoreStatusFilter("all");
    setGzcodeFilter("");
    setAiInputStatusFilter("all");
    setSelectedRowIds(new Set());
    setConcurrency(2);
    setStubOnly(false);
    cacheHydratedRef.current = false;
    setCacheMessage(null);
    setInterruptNotice(null);
    setExtractCompleteNotice(null);
  };

  const handleExportXlsx = () => {
    if (!parsed) return;
    exportToXlsx(parsed.filename, parsed.sheetName, parsed.headers, parsed.rows);
  };

  const handleExportCsv = () => {
    if (!parsed) return;
    exportToCsv(parsed.filename, parsed.headers, parsed.rows);
  };

  const planWeaponExportableCount = useMemo(
    () => (parsed ? countPlanWeaponExportableRows(parsed.rows) : 0),
    [parsed]
  );

  const handleExportPlanWeaponsXlsx = () => {
    if (!parsed) return;
    if (planWeaponExportableCount === 0) {
      setApiError("尚无已提取的计划武器数据，请先执行「提取计划武器」");
      return;
    }
    const rowsToExport = parsed.rows.filter(
      (r) =>
        r.planWeaponExtractStatus === "success" ||
        r.planWeaponExtractStatus === "empty" ||
        r.planWeaponExtractStatus === "error"
    );
    const { exportedRows, sourceRows } = exportPlanWeaponsToXlsx(
      parsed.filename,
      parsed.sheetName,
      parsed.headers,
      rowsToExport.length > 0 ? rowsToExport : parsed.rows
    );
    setApiError(null);
    setCacheMessage(
      `已导出计划武器明细：${exportedRows} 行（由 ${sourceRows} 条源记录展开，文件名后缀 -plan-weapons.xlsx）`
    );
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
            上传 Excel / CSV → 勾选记录 → 生成 aiInput（LLM 切分人工缺口）→ 提取计划武器（下步工作计划映射营销武器）→
            勾选已生成行 → 批量打分 → 导出完整结果表。列名支持：本期执行(人工)、下步工作计划(人工)、gap_info 等。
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
                disabled={batchRunning || humanGapExtractRunning || weaponExtractRunning}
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
          {humanGapExtractRunning && aiInputExtractProgress ? (
            <p className="mt-2 text-xs text-cyan-300">
              正在生成 aiInput：{aiInputExtractProgress.done}/{aiInputExtractProgress.total}
              {aiInputExtractProgress.done >= aiInputExtractProgress.total
                ? "（即将完成）"
                : `（处理中 ${aiInputExtractProgress.processing} · 等待 ${aiInputExtractProgress.pending}）`}
            </p>
          ) : extractCompleteNotice ? (
            <p className="mt-2 text-xs text-emerald-400">{extractCompleteNotice}</p>
          ) : null}
        </section>

        {parsed ? (
          <>
            <section className="rounded-xl border border-slate-700 bg-slate-900/60 p-4">
              <h2 className="mb-3 font-mono text-sm uppercase tracking-wide text-slate-400">
                2 / 批量操作
              </h2>
              <p className="mb-3 text-xs text-slate-500">
                先用筛选缩小看板范围，再勾选记录；「生成 aiInput」与「批量打分」仅作用于已勾选行，互不影响。
              </p>
              <div className="flex flex-wrap items-end gap-4">
                <label className="flex flex-col gap-1 text-xs text-slate-400">
                  并发数（建议 1–2，过高易触发 dev 服务重启）
                  <select
                    value={concurrency}
                    onChange={(e) => setConcurrency(Number(e.target.value))}
                    disabled={batchRunning || humanGapExtractRunning || weaponExtractRunning}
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
                    disabled={batchRunning || humanGapExtractRunning || weaponExtractRunning}
                    className="rounded border-slate-600 bg-slate-900"
                  />
                  占位模式（不调模型，用于联调 UI）
                </label>
              </div>

              <div className="mt-4 rounded-lg border border-slate-700/50 bg-slate-800/40 p-3">
                <p className="mb-2 text-xs text-slate-400">
                  <span className="font-medium text-cyan-300">筛选条件</span> · 仅影响看板展示与「全选筛选」范围；序号对应看板「#」列；门店营运对应{" "}
                  <span className="font-mono text-amber-300/90">门店营运</span> 列；scoreStatus / aiInput 状态 / finalScore / 专柜编码（gzcode、专柜号、专柜编码等列名均可）可组合筛选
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
                        disabled={batchRunning || humanGapExtractRunning || weaponExtractRunning}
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
                    <span className="pb-2 text-xs font-medium text-slate-500">aiInput</span>
                    <label className="flex flex-col gap-1 text-xs text-slate-400">
                      生成状态
                      <select
                        value={aiInputStatusFilter}
                        onChange={(e) =>
                          setAiInputStatusFilter(e.target.value as HumanGapExtractSource | "all")
                        }
                        disabled={batchRunning || humanGapExtractRunning || weaponExtractRunning}
                        className="min-w-[9rem] rounded-lg border border-slate-600 bg-slate-950 px-3 py-2 text-sm text-slate-100"
                      >
                        {AI_INPUT_STATUS_FILTER_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <div className="flex flex-wrap items-end gap-3">
                    <span className="pb-2 text-xs font-medium text-slate-500">序号</span>
                    <label className="flex flex-col gap-1 text-xs text-slate-400">
                      起始
                      <input
                        type="number"
                        min={1}
                        max={parsed.rows.length}
                        value={serialRangeStart}
                        onChange={(e) => setSerialRangeStart(e.target.value)}
                        disabled={batchRunning || humanGapExtractRunning || weaponExtractRunning}
                        placeholder="如: 1"
                        className="w-24 rounded-lg border border-slate-600 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600"
                      />
                    </label>
                    <span className="pb-2 text-slate-500">–</span>
                    <label className="flex flex-col gap-1 text-xs text-slate-400">
                      结束
                      <input
                        type="number"
                        min={1}
                        max={parsed.rows.length}
                        value={serialRangeEnd}
                        onChange={(e) => setSerialRangeEnd(e.target.value)}
                        disabled={batchRunning || humanGapExtractRunning || weaponExtractRunning}
                        placeholder={`如: ${Math.min(10, parsed.rows.length)}`}
                        className="w-24 rounded-lg border border-slate-600 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600"
                      />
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
                        disabled={batchRunning || humanGapExtractRunning || weaponExtractRunning}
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
                        disabled={batchRunning || humanGapExtractRunning || weaponExtractRunning}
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
                        disabled={batchRunning || humanGapExtractRunning || weaponExtractRunning}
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
                        disabled={batchRunning || humanGapExtractRunning || weaponExtractRunning}
                        placeholder="如: AH05-A0HW7"
                        className="min-w-[12rem] rounded-lg border border-slate-600 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600"
                      />
                    </label>
                  </div>
                </div>
                <p className="mt-2 text-xs text-slate-500">
                  {!serialRange.ok ? (
                    <span className="text-rose-400">{serialRange.error}</span>
                  ) : !scoreRange.ok ? (
                    <span className="text-rose-400">{scoreRange.error}</span>
                  ) : (
                    <>
                      看板匹配{" "}
                      <span className="font-mono text-slate-300">{filteredRows.length}</span> 行
                      {hasActiveFilter ? (
                        <span className="ml-2 text-slate-600">
                          {hasSerialRangeFilter && serialRange.ok
                            ? `（序号 ${serialRange.indices[0] + 1}–${serialRange.indices[serialRange.indices.length - 1] + 1}）`
                            : null}
                          {hasSerialRangeFilter && hasStoreOpsFilter ? " · " : null}
                          {hasStoreOpsFilter ? <>门店营运 {storeOpsKeywords.join("、")}</> : null}
                          {(hasSerialRangeFilter || hasStoreOpsFilter) && hasScoreRangeFilter
                            ? " · "
                            : null}
                          {hasScoreRangeFilter ? (
                            <>
                              分数{" "}
                              {scoreRange.min !== null ? scoreRange.min : "—"}
                              {"–"}
                              {scoreRange.max !== null ? scoreRange.max : "—"}
                            </>
                          ) : null}
                          {(hasSerialRangeFilter ||
                            hasStoreOpsFilter ||
                            hasScoreRangeFilter) &&
                          hasScoreStatusFilter
                            ? " · "
                            : null}
                          {hasScoreStatusFilter ? (
                            <>scoreStatus {STATUS_LABEL[scoreStatusFilter]}</>
                          ) : null}
                          {(hasSerialRangeFilter ||
                            hasStoreOpsFilter ||
                            hasScoreRangeFilter ||
                            hasScoreStatusFilter) &&
                          hasAiInputStatusFilter
                            ? " · "
                            : null}
                          {hasAiInputStatusFilter ? (
                            <>
                              aiInput{" "}
                              {
                                AI_INPUT_STATUS_FILTER_OPTIONS.find(
                                  (o) => o.value === aiInputStatusFilter
                                )?.label
                              }
                            </>
                          ) : null}
                          {(hasSerialRangeFilter ||
                            hasStoreOpsFilter ||
                            hasScoreRangeFilter ||
                            hasScoreStatusFilter ||
                            hasAiInputStatusFilter) &&
                          hasGzcodeFilter
                            ? " · "
                            : null}
                          {hasGzcodeFilter ? (
                            <>gzcode {gzcodeCodes.join("、")}</>
                          ) : null}
                        </span>
                      ) : null}
                      · 已勾选{" "}
                      <span className="font-mono text-violet-300">{selectedRowIds.size}</span> 条
                      · 可生成 aiInput{" "}
                      <span className="font-mono text-cyan-300">{aiInputTargetRows.length}</span> 条
                      · 可提取计划武器{" "}
                      <span className="font-mono text-violet-300">{weaponExtractTargetRows.length}</span>{" "}
                      条 · 可打分{" "}
                      <span className="font-mono text-amber-300">{batchTargetRows.length}</span> 条
                    </>
                  )}
                </p>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={selectAllFiltered}
                  disabled={
                    batchRunning || humanGapExtractRunning || weaponExtractRunning || filteredRows.length === 0
                  }
                  className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs text-slate-300 hover:border-violet-500/50 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  全选筛选结果（{filteredRows.length}）
                </button>
                <button
                  type="button"
                  onClick={clearSelection}
                  disabled={
                    batchRunning || humanGapExtractRunning || weaponExtractRunning || selectedRowIds.size === 0
                  }
                  className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs text-slate-300 hover:border-slate-500 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  清空勾选
                </button>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-4">
                <button
                  type="button"
                  onClick={() => void handleGenerateAiInput()}
                  disabled={
                    batchRunning ||
                    humanGapExtractRunning ||
                    weaponExtractRunning ||
                    aiInputTargetRows.length === 0
                  }
                  className="rounded-lg border border-cyan-600/60 bg-cyan-950/40 px-5 py-2 text-sm font-semibold text-cyan-200 hover:bg-cyan-900/50 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {humanGapExtractRunning ? "生成 aiInput 中…" : `生成 aiInput（${aiInputTargetRows.length}）`}
                </button>
                {humanGapExtractRunning ? (
                  <button
                    type="button"
                    onClick={stopExtract}
                    className="rounded-lg border border-rose-600/60 bg-rose-950/40 px-4 py-2 text-sm font-medium text-rose-200 hover:bg-rose-900/50"
                  >
                    停止执行
                  </button>
                ) : null}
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
                    disabled={
                      humanGapExtractRunning || weaponExtractRunning || batchTargetRows.length === 0
                    }
                    className="rounded-lg border border-amber-600/60 bg-amber-950/40 px-5 py-2 text-sm font-semibold text-amber-200 hover:bg-amber-900/50 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    批量打分（{batchTargetRows.length}）
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleExtractPlanWeapons()}
                  disabled={
                    batchRunning ||
                    humanGapExtractRunning ||
                    weaponExtractRunning ||
                    weaponExtractTargetRows.length === 0
                  }
                  className="rounded-lg border border-violet-600/60 bg-violet-950/40 px-5 py-2 text-sm font-semibold text-violet-200 hover:bg-violet-900/50 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {weaponExtractRunning
                    ? "提取计划武器中…"
                    : `提取计划武器（${weaponExtractTargetRows.length}）`}
                </button>
                {weaponExtractRunning ? (
                  <button
                    type="button"
                    onClick={stopWeaponExtract}
                    className="rounded-lg border border-rose-600/60 bg-rose-950/40 px-4 py-2 text-sm font-medium text-rose-200 hover:bg-rose-900/50"
                  >
                    停止执行
                  </button>
                ) : null}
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
                <button
                  type="button"
                  onClick={handleExportPlanWeaponsXlsx}
                  disabled={
                    batchRunning ||
                    humanGapExtractRunning ||
                    weaponExtractRunning ||
                    !parsed ||
                    planWeaponExportableCount === 0
                  }
                  title="按行动×武器展开为多行，含武器 code"
                  className="rounded-lg border border-violet-500/70 bg-violet-950/50 px-4 py-2 text-sm font-medium text-violet-100 hover:bg-violet-900/55 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  导出计划武器 Excel（{planWeaponExportableCount}）
                </button>
              </div>

              {interruptNotice ? (
                <p className="mt-3 rounded-lg border border-amber-500/40 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
                  {interruptNotice}
                </p>
              ) : null}
              {humanGapExtractRunning && aiInputExtractProgress ? (
                <p className="mt-3 rounded-lg border border-cyan-500/35 bg-cyan-950/25 px-3 py-2 text-xs text-cyan-200">
                  <span className="font-medium text-cyan-100">
                    aiInput 生成中 {aiInputExtractProgress.done}/{aiInputExtractProgress.total}
                  </span>
                  {aiInputExtractProgress.done >= aiInputExtractProgress.total ? (
                    <span className="ml-2 text-cyan-300">（全部完成，正在收尾…）</span>
                  ) : aiInputExtractProgress.processing > 0 ? (
                    <span className="ml-2 text-cyan-300/90">
                      （当前 {aiInputExtractProgress.processing} 条 LLM 切分中，每条约 10–40 秒，请耐心等待）
                    </span>
                  ) : (
                    <span className="ml-2 text-cyan-300/90">（排队中…）</span>
                  )}
                  <span className="mt-1 block text-cyan-300/80">请勿刷新页面。</span>
                </p>
              ) : extractCompleteNotice ? (
                <p className="mt-3 rounded-lg border border-emerald-500/35 bg-emerald-950/25 px-3 py-2 text-xs text-emerald-200">
                  {extractCompleteNotice}
                </p>
              ) : null}
              {weaponExtractRunning && weaponExtractProgress ? (
                <p className="mt-3 rounded-lg border border-violet-500/35 bg-violet-950/25 px-3 py-2 text-xs text-violet-200">
                  <span className="font-medium text-violet-100">
                    计划武器提取中 {weaponExtractProgress.done}/{weaponExtractProgress.total}
                  </span>
                  {weaponExtractProgress.done >= weaponExtractProgress.total ? (
                    <span className="ml-2 text-violet-300">（全部完成，正在收尾…）</span>
                  ) : weaponExtractProgress.processing > 0 ? (
                    <span className="ml-2 text-violet-300/90">
                      （当前 {weaponExtractProgress.processing} 条 LLM 提取中，每条约 10–40 秒，请耐心等待）
                    </span>
                  ) : (
                    <span className="ml-2 text-violet-300/90">（排队中…）</span>
                  )}
                  <span className="mt-1 block text-violet-300/80">请勿刷新页面。</span>
                </p>
              ) : weaponExtractCompleteNotice ? (
                <p className="mt-3 rounded-lg border border-emerald-500/35 bg-emerald-950/25 px-3 py-2 text-xs text-emerald-200">
                  {weaponExtractCompleteNotice}
                </p>
              ) : null}
              {batchRunning ? (
                <p className="mt-3 rounded-lg border border-blue-500/35 bg-blue-950/25 px-3 py-2 text-xs text-blue-200">
                  批量打分进行中，请勿刷新页面。长时间批量建议用终端执行{" "}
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
                  {humanGapExtractRunning && aiInputExtractProgress ? (
                    <>
                      <span className="font-medium text-cyan-300">
                        aiInput 进度 {aiInputExtractProgress.done}/{aiInputExtractProgress.total}
                      </span>
                      <span className="ml-2 text-slate-400">
                        · 处理中 {aiInputExtractProgress.processing} · 等待 {aiInputExtractProgress.pending}
                      </span>
                    </>
                  ) : batchRunning && batchProgress ? (
                    <>
                      <span className="font-medium text-blue-300">
                        批量打分 {batchProgress.done}/{batchProgress.total}
                      </span>
                      {batchProgress.processing > 0 ? (
                        <span className="ml-2 text-slate-400">
                          （当前 {batchProgress.processing} 条打分中，每条约 20–60 秒，请耐心等待）
                        </span>
                      ) : batchProgress.done < batchProgress.total ? (
                        <span className="ml-2 text-slate-400">（排队/重试中…）</span>
                      ) : null}
                      <span className="mx-2 text-slate-700">·</span>
                      打分统计：等待 {stats.pending} · 处理中 {stats.processing} · 已完成 {stats.success} · 失败{" "}
                      {stats.error}
                    </>
                  ) : (
                    <>
                      打分统计：等待 {stats.pending} · 处理中 {stats.processing} · 已完成 {stats.success} · 失败{" "}
                      {stats.error}
                    </>
                  )}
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
                      <th className="sticky left-0 z-30 min-w-[2.5rem] border border-slate-700 bg-[#121a2c] px-2 py-2 text-center">
                        <input
                          type="checkbox"
                          checked={allFilteredSelected}
                          disabled={batchRunning || humanGapExtractRunning || filteredRows.length === 0}
                          onChange={() =>
                            allFilteredSelected ? clearSelection() : selectAllFiltered()
                          }
                          title="全选/取消当前筛选结果"
                          className="rounded border-slate-600 bg-slate-900"
                        />
                      </th>
                      <th className="sticky left-[2.5rem] z-20 min-w-[3rem] border border-slate-700 bg-[#121a2c] px-3 py-2 text-left text-xs font-semibold text-slate-400">
                        #
                      </th>
                      {tableColumns.map((col) => (
                        <th
                          key={col}
                          className={`border border-slate-700 px-3 py-2 text-left text-xs font-semibold ${
                            col === PLAN_WEAPON_MAPPING_COLUMN
                              ? "text-violet-300/95"
                              : ["aiInput", "scoreStatus", "finalScore", "gapDiagnosis", "processDetails"].includes(
                                    col
                                  )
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
                      <WorkbenchTableRow
                        key={row._rowId}
                        row={row}
                        columns={tableColumns}
                        sheetHeaders={parsed.headers}
                        onUpdateRow={updateRow}
                        selected={selectedRowIds.has(row._rowId)}
                        onToggleSelect={() => toggleRowSelected(row._rowId)}
                        selectionDisabled={
                          batchRunning || humanGapExtractRunning || weaponExtractRunning
                        }
                      />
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
  sheetHeaders,
  onUpdateRow,
  selected,
  onToggleSelect,
  selectionDisabled,
}: {
  row: WorkbenchRow;
  columns: string[];
  sheetHeaders: string[];
  onUpdateRow: (rowId: number, patch: RowPatch) => void;
  selected: boolean;
  onToggleSelect: () => void;
  selectionDisabled: boolean;
}) {
  return (
    <tr className={`odd:bg-[#0d121c]/80 even:bg-[#0a0f1a] ${selected ? "ring-1 ring-inset ring-violet-500/30" : ""}`}>
      <td className="sticky left-0 z-[2] border border-slate-800 bg-[#0f1522] px-2 py-2 text-center">
        <input
          type="checkbox"
          checked={selected}
          disabled={selectionDisabled || row.scoreStatus === "processing"}
          onChange={onToggleSelect}
          className="rounded border-slate-600 bg-slate-900"
        />
      </td>
      <td className="sticky left-[2.5rem] z-[1] border border-slate-800 bg-[#0f1522] px-3 py-2 font-mono text-xs font-semibold tabular-nums text-cyan-300/90">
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
          ) : col === PLAN_WEAPON_MAPPING_COLUMN ? (
            <PlanWeaponMappingHighlighted
              mappings={parsePlanWeaponMappingsJson(row.planWeaponMappingsJson)}
              status={row.planWeaponExtractStatus}
              error={row.planWeaponExtractError}
              headers={sheetHeaders}
              row={row}
            />
          ) : col === "processDetails" ? (
            <ProcessDetailsCell
              processDetails={row.processDetails}
              manualVerdict={normalizeManualVerdict(row.manualVerdict)}
              manualReason={String(row.manualReason ?? "")}
              onManualVerdictChange={(verdict) => {
                const prev = normalizeManualVerdict(row.manualVerdict);
                onUpdateRow(row._rowId, {
                  manualVerdict: verdict,
                  manualReason:
                    verdict !== prev ? "" : String(row.manualReason ?? ""),
                });
              }}
              onManualReasonChange={(reason) =>
                onUpdateRow(row._rowId, { manualReason: reason })
              }
            />
          ) : (
            String(row[col] ?? "") || <span className="text-slate-600">—</span>
          )}
        </td>
      ))}
    </tr>
  );
}

function ProcessDetailsCell({
  processDetails,
  manualVerdict,
  manualReason,
  onManualVerdictChange,
  onManualReasonChange,
}: {
  processDetails: string;
  manualVerdict: ManualVerdict;
  manualReason: string;
  onManualVerdictChange: (verdict: ManualVerdict) => void;
  onManualReasonChange: (reason: string) => void;
}) {
  return (
    <div className="space-y-3">
      {processDetails ? (
        <ProcessDetailsHighlighted processDetails={processDetails} />
      ) : (
        <span className="text-slate-600">—</span>
      )}
      <div className="rounded-lg border border-rose-500/45 bg-rose-950/25 p-2.5">
        <p className="mb-2 text-xs font-medium text-rose-200">是否认同 AI 裁判</p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => onManualVerdictChange("agree")}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors ${
              manualVerdict === "agree"
                ? "border-emerald-500/70 bg-emerald-500/20 text-emerald-200"
                : "border-slate-600 bg-slate-900 text-slate-400 hover:border-emerald-500/40 hover:text-emerald-300"
            }`}
          >
            <span aria-hidden>✓</span>
            认同
          </button>
          <button
            type="button"
            onClick={() => onManualVerdictChange("disagree")}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors ${
              manualVerdict === "disagree"
                ? "border-rose-500/70 bg-rose-500/20 text-rose-200"
                : "border-slate-600 bg-slate-900 text-slate-400 hover:border-rose-500/40 hover:text-rose-300"
            }`}
          >
            <span aria-hidden>✗</span>
            不认同
          </button>
        </div>
        {manualVerdict === "agree" ? (
          <label className="mt-3 flex flex-col gap-1.5">
            <span className="text-xs text-emerald-200/90">认同原因（可选）</span>
            <textarea
              value={manualReason}
              onChange={(e) => onManualReasonChange(e.target.value)}
              placeholder="补充说明为何认同 AI 裁判…"
              rows={3}
              className="w-full resize-y rounded border border-emerald-600/50 bg-slate-900 px-2 py-1.5 text-sm text-slate-100 placeholder:text-slate-600 focus:border-emerald-400 focus:outline-none"
            />
          </label>
        ) : manualVerdict === "disagree" ? (
          <label className="mt-3 flex flex-col gap-1.5">
            <span className="text-xs text-rose-200/90">不认同原因</span>
            <textarea
              value={manualReason}
              onChange={(e) => onManualReasonChange(e.target.value)}
              placeholder="说明 AI 裁判哪里不对…"
              rows={3}
              className="w-full resize-y rounded border border-rose-600/50 bg-slate-900 px-2 py-1.5 text-sm text-slate-100 placeholder:text-slate-600 focus:border-rose-400 focus:outline-none"
            />
          </label>
        ) : null}
        <p className="mt-2 text-[10px] text-slate-500">
          保存于本地缓存，导出至 manualVerdict / manualReason 列
        </p>
      </div>
    </div>
  );
}
