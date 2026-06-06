/** 专柜编码类列：按优先级匹配实际表头 */
const COUNTER_CODE_HEADER_CANDIDATES = [
  "gzcode",
  "专柜编码",
  "专柜号",
  "专柜代码",
  "柜台编码",
] as const;

/** 专柜名称类列 */
const COUNTER_NAME_HEADER_CANDIDATES = ["专柜名称", "柜台名称", "专柜名"] as const;

function normHeaderKey(s: string): string {
  return s
    .trim()
    .replace(/\s+/g, "")
    .replace(/[（]/g, "(")
    .replace(/[）]/g, ")")
    .toLowerCase();
}

function pickHeaderByCandidates(headers: readonly string[], candidates: readonly string[]): string | undefined {
  const withNorm = headers.map((h) => ({ h, n: normHeaderKey(h) }));
  for (const c of candidates) {
    const cn = normHeaderKey(c);
    const hit = withNorm.find((x) => x.n === cn);
    if (hit) return hit.h;
  }
  return undefined;
}

/** 根据表头解析「专柜编码」「专柜名称」对应的数据列名（原始表头字符串） */
export function resolveCounterColumnsFromHeaders(headers: readonly string[]): {
  counterCodeColumn?: string;
  counterNameColumn?: string;
} {
  return {
    counterCodeColumn: pickHeaderByCandidates(headers, COUNTER_CODE_HEADER_CANDIDATES),
    counterNameColumn: pickHeaderByCandidates(headers, COUNTER_NAME_HEADER_CANDIDATES),
  };
}

/** 单行日志用的专柜快照（取值 + 数据源列名） */
export type CounterFieldsLogSlice = {
  counterCodeColumn?: string;
  counterNameColumn?: string;
  counterCode?: string;
  counterName?: string;
};

/** 从行数据读取专柜编码（按表头匹配 gzcode / 专柜编码 / 专柜号 等列） */
export function getRowCounterCode(row: Record<string, string>, headers: readonly string[]): string {
  const { counterCodeColumn } = resolveCounterColumnsFromHeaders(headers);
  if (counterCodeColumn) return String(row[counterCodeColumn] ?? "").trim();
  return String(row.gzcode ?? row.GZCODE ?? "").trim();
}

export function snapshotCounterFieldsForRow(
  row: Record<string, string>,
  headers: readonly string[]
): CounterFieldsLogSlice {
  const { counterCodeColumn, counterNameColumn } = resolveCounterColumnsFromHeaders(headers);
  return {
    counterCodeColumn,
    counterNameColumn,
    counterCode:
      counterCodeColumn !== undefined ? String(row[counterCodeColumn] ?? "").trim() : undefined,
    counterName:
      counterNameColumn !== undefined ? String(row[counterNameColumn] ?? "").trim() : undefined,
  };
}

export type RefereeMapping = {
  manualColumnA: string;
  manualColumnB: string;
  aiColumn: string;
};

export type RefereeRowInput = Record<string, string>;

/** 多段人工字段合并（非空段落之间双换行） */
export function mergeManualColumns(parts: readonly string[]): string {
  return parts
    .map((s) => String(s ?? "").trim())
    .filter(Boolean)
    .join("\n\n");
}

export const EXPORT_EXTRA_COLUMNS = ["AI_判定结果", "AI_采纳率得分", "人工复核结果"] as const;

export type RefereeRowResult = {
  rowIndex: number;
  AI_判定结果: string;
  AI_采纳率得分: string;
  extracted_ai_dimensions: string;
  extracted_human_actions: string;
  /** 占位 / 调试 */
  ai?: string;
  manualMerged?: string;
};

/**
 * 占位：未配置密钥或显式降级时使用。
 * @param rowIndices 若提供，仅对这些 **原始行下标**（0-based）生成结果；否则全表。
 */
export function stubRefereeJudge(
  rows: RefereeRowInput[],
  mapping: RefereeMapping,
  rowIndices?: number[]
): { results: RefereeRowResult[]; rowCount: number } {
  const idxs =
    rowIndices != null && rowIndices.length > 0
      ? [...new Set(rowIndices.map((i) => Math.trunc(Number(i))))]
          .filter((i) => Number.isFinite(i) && i >= 0 && i < rows.length)
          .sort((a, b) => a - b)
      : rows.map((_, i) => i);

  const results: RefereeRowResult[] = idxs.map((rowIndex) => {
    const row = rows[rowIndex] as RefereeRowInput;
    const a = String(row[mapping.manualColumnA] ?? "");
    const b = String(row[mapping.manualColumnB] ?? "");
    const ai = String(row[mapping.aiColumn] ?? "");
    const manualMerged = mergeManualColumns([a, b]);
    return {
      rowIndex,
      AI_判定结果: "—",
      AI_采纳率得分: "—",
      extracted_ai_dimensions: "",
      extracted_human_actions: "",
      ai,
      manualMerged,
    };
  });

  return { results, rowCount: idxs.length };
}
