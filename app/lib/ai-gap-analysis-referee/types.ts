/** 打分状态 */
export type ScoreStatus = "pending" | "processing" | "success" | "error";

/** 人工复核：是否认同 AI 裁判结果 */
export type ManualVerdict = "" | "agree" | "disagree";

/** 人工缺口 LLM 切分状态（extracting 为批量生成 aiInput 时的进行中态） */
export type HumanGapExtractSource = "pending" | "extracting" | "llm" | "rules" | "empty";

/** 单条行动的目标与量化值 */
export type PlanWeaponGoal = {
  target: string;
  value: string;
};

/** 单条行动计划与标准营销武器的映射 */
export type PlanWeaponMappingItem = {
  actionIndex: number;
  actionSummary: string;
  actionQuote: string;
  weapons: string[];
  reasoning?: string;
  /** 多条目标时存数组；导出为 JSON */
  goals?: PlanWeaponGoal[];
  startDate?: string;
  endDate?: string;
  /** 日期来源：整月默认 / 行动原文显式日期 */
  dateSource?: "month_default" | "action_explicit";
};

/** 下步计划武器提取状态 */
export type PlanWeaponExtractStatus =
  | "pending"
  | "extracting"
  | "success"
  | "error"
  | "empty";

/** 数据看板列名：行动与武器映射 */
export const PLAN_WEAPON_MAPPING_COLUMN = "行动↔武器映射";

export const EXTRA_FIELD_KEYS = [
  "aiInput",
  "scoreStatus",
  "finalScore",
  "gapDiagnosis",
  "manualVerdict",
  "manualReason",
  "processDetails",
] as const;

export type ExtraFieldKey = (typeof EXTRA_FIELD_KEYS)[number];

/** 解析后每行 = 原表字段 + 6 个扩展字段 + 内部 rowId */
export type WorkbenchRow = {
  _rowId: number;
  aiInput: string;
  /** LLM/规则切分后的人工缺口正文 */
  humanGapAnalysis: string;
  /** 人工缺口切分来源；pending 表示上传后尚未切分 */
  humanGapExtractSource: HumanGapExtractSource;
  scoreStatus: ScoreStatus;
  finalScore: string;
  /** 最大量级缺口诊断单行（从 processDetails 解析） */
  gapDiagnosis: string;
  /** 人工复核：是否认同 AI 裁判（agree / disagree） */
  manualVerdict: ManualVerdict;
  /** 人工复核原因说明（认同或不认同时均可填写） */
  manualReason: string;
  processDetails: string;
  /** 下步计划逐条武器映射 JSON（PlanWeaponMappingItem[]） */
  planWeaponMappingsJson: string;
  planWeaponExtractStatus: PlanWeaponExtractStatus;
  planWeaponExtractError: string;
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
    | "aiInput"
    | "humanGapAnalysis"
    | "humanGapExtractSource"
    | "scoreStatus"
    | "finalScore"
    | "gapDiagnosis"
    | "manualVerdict"
    | "manualReason"
    | "processDetails"
    | "planWeaponMappingsJson"
    | "planWeaponExtractStatus"
    | "planWeaponExtractError"
  >
>;

export type RowUpdateCallback = (rowId: number, patch: RowPatch) => void;
