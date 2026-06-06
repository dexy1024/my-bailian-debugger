import {
  buildGapAiInputFromRow,
  needsHumanGapLlmExtract,
  resolveHumanGapByRules,
  hasRefereeInput,
} from "./build-ai-input";
import { promiseAllWithConcurrency } from "./concurrency";
import {
  getHumanGapRawFromRow,
  runHumanGapExtractLlm,
} from "./extract-human-gap-llm";
import {
  getHumanPlanFromRow,
  runPlanWeaponExtractLlm,
} from "./extract-plan-weapon-llm";
import { stringifyPlanWeaponMappings } from "./plan-weapon-mappings-json";
import { extractFinalScore, extractGapDiagnosis } from "./score-parser";
import type {
  HumanGapExtractSource,
  PipelineConfig,
  RowUpdateCallback,
  WorkbenchRow,
} from "./types";

/** 序列化行数据（排除内部字段）供 API 使用 */
export function serializeRowForApi(row: WorkbenchRow): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(row)) {
    if (k === "_rowId") continue;
    if (
      k === "aiInput" ||
      k === "humanGapAnalysis" ||
      k === "humanGapExtractSource" ||
      k === "planWeaponMappingsJson" ||
      k === "planWeaponExtractStatus" ||
      k === "planWeaponExtractError" ||
      k === "scoreStatus" ||
      k === "finalScore" ||
      k === "gapDiagnosis" ||
      k === "processDetails"
    ) {
      continue;
    }
    out[k] = String(v ?? "");
  }
  return out;
}

export async function resolveHumanGapAnalysis(
  rowData: Record<string, string>,
  options?: { signal?: AbortSignal; stubOnly?: boolean }
): Promise<{ humanGapAnalysis: string; humanGapExtractSource: HumanGapExtractSource }> {
  const rawText = getHumanGapRawFromRow(rowData);
  if (!rawText.trim()) {
    return { humanGapAnalysis: "", humanGapExtractSource: "empty" };
  }

  if (!needsHumanGapLlmExtract(rawText) || options?.stubOnly) {
    return resolveHumanGapByRules(rawText);
  }

  try {
    const extracted = await runHumanGapExtractLlm(rowData, options);
    if (extracted.source === "llm") {
      return {
        humanGapAnalysis: extracted.humanGapAnalysis,
        humanGapExtractSource: "llm",
      };
    }
    if (extracted.source === "rules") {
      return resolveHumanGapByRules(rawText);
    }
  } catch {
    // LLM 失败时回退规则
  }

  return resolveHumanGapByRules(rawText);
}

function applyHumanGapToRow(
  rowData: Record<string, string>,
  humanGapAnalysis: string
): string {
  return buildGapAiInputFromRow(rowData, { humanGapAnalysis });
}

/** 批量 LLM 切分人工缺口，并重建 aiInput（force 时覆盖已生成记录） */
export async function runHumanGapExtractBatch(
  rows: WorkbenchRow[],
  onUpdate: RowUpdateCallback,
  config: Pick<PipelineConfig, "concurrency" | "signal" | "stubOnly"> & {
    force?: boolean;
  }
): Promise<void> {
  const shouldStop = () => config.signal?.aborted ?? false;

  for (const row of rows) {
    if (shouldStop()) return;
    const rowData = serializeRowForApi(row);
    if (getHumanGapRawFromRow(rowData).trim()) continue;
    if (!config.force && (row.humanGapExtractSource ?? "pending") !== "pending") continue;
    onUpdate(row._rowId, {
      humanGapAnalysis: "",
      humanGapExtractSource: "empty",
      aiInput: applyHumanGapToRow(rowData, ""),
    });
  }

  const targets = rows.filter((row) => {
    const rowData = serializeRowForApi(row);
    if (!getHumanGapRawFromRow(rowData).trim()) return false;
    if (config.force) return true;
    return (row.humanGapExtractSource ?? "pending") === "pending";
  });

  const tasks = targets.map(
    (row) => async () => {
      if (shouldStop()) return;
      onUpdate(row._rowId, { humanGapExtractSource: "extracting" });
      const rowData = serializeRowForApi(row);
      const { humanGapAnalysis, humanGapExtractSource } = await resolveHumanGapAnalysis(
        rowData,
        config
      );
      if (shouldStop()) return;
      onUpdate(row._rowId, {
        humanGapAnalysis,
        humanGapExtractSource,
        aiInput: applyHumanGapToRow(rowData, humanGapAnalysis),
      });
    }
  );

  await promiseAllWithConcurrency(tasks, config.concurrency, shouldStop);
}

/** 批量提取下步计划武器映射（force 时覆盖已生成记录） */
export async function runPlanWeaponExtractBatch(
  rows: WorkbenchRow[],
  onUpdate: RowUpdateCallback,
  config: Pick<PipelineConfig, "concurrency" | "signal" | "stubOnly"> & {
    force?: boolean;
    headers?: readonly string[];
  }
): Promise<void> {
  const shouldStop = () => config.signal?.aborted ?? false;

  for (const row of rows) {
    if (shouldStop()) return;
    const rowData = serializeRowForApi(row);
    if (getHumanPlanFromRow(rowData).trim()) continue;
    onUpdate(row._rowId, {
      planWeaponMappingsJson: "[]",
      planWeaponExtractStatus: "empty",
      planWeaponExtractError: "",
    });
  }

  const targets = rows.filter((row) => {
    const rowData = serializeRowForApi(row);
    if (!getHumanPlanFromRow(rowData).trim()) return false;
    if (config.force) return true;
    return (row.planWeaponExtractStatus ?? "pending") === "pending";
  });

  const tasks = targets.map(
    (row) => async () => {
      if (shouldStop()) return;
      onUpdate(row._rowId, { planWeaponExtractStatus: "extracting", planWeaponExtractError: "" });
      const rowData = serializeRowForApi(row);
      try {
        const result = await runPlanWeaponExtractLlm(rowData, {
          signal: config.signal,
          stubOnly: config.stubOnly,
          headers: config.headers,
        });
        if (shouldStop()) return;
        if (result.status === "error") {
          onUpdate(row._rowId, {
            planWeaponMappingsJson: "[]",
            planWeaponExtractStatus: "error",
            planWeaponExtractError: result.error ?? "提取失败",
          });
          return;
        }
        onUpdate(row._rowId, {
          planWeaponMappingsJson: stringifyPlanWeaponMappings(result.mappings),
          planWeaponExtractStatus: result.status === "empty" ? "empty" : "success",
          planWeaponExtractError: "",
        });
      } catch (e) {
        if (shouldStop()) return;
        const message = e instanceof Error ? e.message : "提取失败";
        onUpdate(row._rowId, {
          planWeaponMappingsJson: "[]",
          planWeaponExtractStatus: "error",
          planWeaponExtractError: message,
        });
      }
    }
  );

  await promiseAllWithConcurrency(tasks, config.concurrency, shouldStop);
}

/** 裁判打分，返回完整模型输出 */
export async function runRefereeScore(
  row: WorkbenchRow,
  aiInput: string,
  options?: { signal?: AbortSignal; stubOnly?: boolean }
): Promise<string> {
  const resp = await fetch("/api/ai-gap-analysis-referee/referee-score", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      row: serializeRowForApi(row),
      aiInput,
      stubOnly: options?.stubOnly ?? false,
    }),
    signal: options?.signal,
  });
  const payload = (await resp.json()) as { ok?: boolean; text?: string; error?: string };
  if (!resp.ok || payload.ok === false) {
    throw new Error(payload.error ?? `HTTP ${resp.status}`);
  }
  if (typeof payload.text !== "string") {
    throw new Error("API 未返回 text");
  }
  return payload.text;
}

function isRetryableScoreError(e: unknown): boolean {
  if (e instanceof DOMException && e.name === "AbortError") return false;
  const message = e instanceof Error ? e.message : String(e ?? "");
  return (
    /Failed to fetch|fetch failed|network|ECONNRESET|socket hang up|Load failed/i.test(
      message
    ) ||
    /LLM 请求超时/.test(message) ||
    /模型输出未包含最终得分|可能被截断/.test(message) ||
    /^HTTP 5/.test(message)
  );
}

function retryDelayMs(attempt: number): number {
  return 1500 * (attempt + 1);
}

async function withRetry<T>(
  fn: () => Promise<T>,
  maxRetries: number,
  signal?: AbortSignal
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    try {
      return await fn();
    } catch (e) {
      lastError = e;
      if (e instanceof DOMException && e.name === "AbortError") throw e;
      if (attempt === maxRetries || !isRetryableScoreError(e)) break;
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs(attempt)));
    }
  }
  throw lastError;
}

/** 单行流水线：构建缺口分析输入 → 裁判打分 */
export async function processSingleRow(
  row: WorkbenchRow,
  onUpdate: RowUpdateCallback,
  config: Pick<PipelineConfig, "maxRetries" | "signal" | "stubOnly">
): Promise<void> {
  const { maxRetries, signal, stubOnly } = config;

  try {
    onUpdate(row._rowId, {
      scoreStatus: "processing",
      finalScore: "",
      gapDiagnosis: "",
      processDetails: "",
    });

    const rowData = serializeRowForApi(row);
    const extractSource = row.humanGapExtractSource ?? "pending";
    const aiInput = row.aiInput.trim();

    if (extractSource === "pending" || !aiInput) {
      onUpdate(row._rowId, {
        scoreStatus: "error",
        finalScore: "",
        gapDiagnosis: "",
        processDetails:
          "【打分失败】请先在数据看板勾选该记录，并点击「生成 aiInput」",
      });
      return;
    }

    if (!hasRefereeInput(rowData)) {
      onUpdate(row._rowId, {
        scoreStatus: "error",
        finalScore: "",
        processDetails:
          "【打分失败】未找到 AI 缺口分析内容（缺口分析ai / gap_info 列为空）",
      });
      return;
    }

    const processDetails = await withRetry(
      async () => {
        const text = await runRefereeScore(row, aiInput, { signal, stubOnly });
        if (!stubOnly && !extractFinalScore(text)) {
          throw new Error("模型输出未包含最终得分（可能被截断），正在重试");
        }
        return text;
      },
      Math.max(maxRetries, 3),
      signal
    );
    const finalScore = extractFinalScore(processDetails);
    const gapDiagnosis = extractGapDiagnosis(processDetails);

    onUpdate(row._rowId, {
      finalScore,
      gapDiagnosis,
      processDetails,
      scoreStatus: finalScore ? "success" : "error",
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") {
      onUpdate(row._rowId, { scoreStatus: "pending" });
      throw e;
    }
    const message = e instanceof Error ? e.message : "打分失败";
    onUpdate(row._rowId, {
      scoreStatus: "error",
      finalScore: "",
      gapDiagnosis: "",
      processDetails: `【打分失败】${message}`,
    });
  }
}

/** 批量执行：并发控制，失败行不阻塞其余行 */
export async function runBatchPipeline(
  rows: WorkbenchRow[],
  onUpdate: RowUpdateCallback,
  config: PipelineConfig
): Promise<void> {
  const shouldStop = () => config.signal?.aborted ?? false;

  const targets = rows.filter((r) => r.scoreStatus !== "processing");

  const tasks = targets.map(
    (row) => () =>
      processSingleRow(row, onUpdate, {
        maxRetries: config.maxRetries,
        signal: config.signal,
        stubOnly: config.stubOnly,
      })
  );

  await promiseAllWithConcurrency(tasks, config.concurrency, shouldStop);
}
