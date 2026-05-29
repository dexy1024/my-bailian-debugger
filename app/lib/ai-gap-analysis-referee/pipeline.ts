import { buildGapAiInputFromRow, hasRefereeInput } from "./build-ai-input";
import { promiseAllWithConcurrency } from "./concurrency";
import { extractFinalScore } from "./score-parser";
import type { PipelineConfig, RowUpdateCallback, WorkbenchRow } from "./types";

/** 序列化行数据（排除内部字段）供 API 使用 */
export function serializeRowForApi(row: WorkbenchRow): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(row)) {
    if (k === "_rowId") continue;
    if (k === "aiInput" || k === "scoreStatus" || k === "finalScore" || k === "processDetails") {
      continue;
    }
    out[k] = String(v ?? "");
  }
  return out;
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
      processDetails: "",
    });

    const aiInput = buildGapAiInputFromRow(serializeRowForApi(row));
    onUpdate(row._rowId, { aiInput, scoreStatus: "processing" });

    if (!hasRefereeInput(serializeRowForApi(row))) {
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

    onUpdate(row._rowId, {
      finalScore,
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
