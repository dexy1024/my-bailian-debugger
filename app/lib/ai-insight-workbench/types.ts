/** 打分状态 */
export type ScoreStatus = "pending" | "processing" | "success" | "error";

/** 人工复核：是否认同 AI 裁判结果 */
export type ManualVerdict = "" | "agree" | "disagree";

export const EXTRA_FIELD_KEYS = [
  "aiInput",
  "scoreStatus",
  "finalScore",
  "manualVerdict",
  "manualReason",
  "processDetails",
] as const;

export type ExtraFieldKey = (typeof EXTRA_FIELD_KEYS)[number];

/** 解析后每行 = 原表字段 + 4 个扩展字段 + 内部 rowId */
export type WorkbenchRow = {
  _rowId: number;
  aiInput: string;
  scoreStatus: ScoreStatus;
  finalScore: string;
  /** 人工复核：是否认同 AI 裁判（agree / disagree） */
  manualVerdict: ManualVerdict;
  /** 人工复核原因说明（认同或不认同时均可填写） */
  manualReason: string;
  processDetails: string;
  [column: string]: string | number;
};

export type ParsedSheet = {
  filename: string;
  sheetName: string;
  headers: string[];
  rows: WorkbenchRow[];
};

export type PipelineConfig = {
  concurrency: number;
  maxRetries: number;
  signal?: AbortSignal;
  stubOnly?: boolean;
};

export type RowPatch = Partial<
  Pick<
    WorkbenchRow,
    "aiInput" | "scoreStatus" | "finalScore" | "manualVerdict" | "manualReason" | "processDetails"
  >
>;

export type RowUpdateCallback = (rowId: number, patch: RowPatch) => void;
