function pickField(row: Record<string, string>, keys: string[]): string {
  for (const key of keys) {
    const v = row[key]?.trim();
    if (v) return v;
  }
  return "";
}

/** 去掉人工缺口里模板化的三段摘要（业绩总结 / 核心数据 / 缺口汇总） */
export function stripHumanGapBoilerplate(text: string): string {
  if (!text.trim()) return "";

  let cleaned = text.replace(
    /【(?:上周业绩总结|本月核心数据|本月缺口分析)】[\s\S]*?(?=【|\n\n|$)/g,
    ""
  );

  cleaned = cleaned.replace(/\n{3,}/g, "\n\n").trim();
  return cleaned;
}

/** 去掉 AI 缺口分析里的 ## 总览 段 */
export function stripAiGapOverview(text: string): string {
  if (!text.trim()) return "";

  let cleaned = text.replace(/##\s*总览\s*\n[\s\S]*?(?=\n##\s|$)/, "").trim();
  cleaned = cleaned.replace(/\n{3,}/g, "\n\n").trim();
  return cleaned;
}

function normalizeSectionBody(text: string): string {
  return text.replace(/\n{3,}/g, "\n\n").trim();
}

/** 人工缺口分析列候选 */
const HUMAN_GAP_KEYS = [
  "本期执行(人工)",
  "本期执行（人工）",
  "manual_gap",
  "人工缺口分析",
  "gap_manual",
];

/** 人工行动计划列候选 */
const HUMAN_PLAN_KEYS = [
  "下步工作计划(人工)",
  "下步工作计划（人工）",
  "下步行动计划(工人)",
  "下步行动计划(人工)",
  "manual_plan",
  "人工行动计划",
];

/** AI 缺口分析列候选 */
const AI_GAP_KEYS = [
  "gap_info",
  "缺口分析ai",
  "缺口分析AI",
  "缺口分析",
];

export function pickHumanGapFromRow(row: Record<string, string>): string {
  return pickField(row, HUMAN_GAP_KEYS);
}

export function pickHumanPlanFromRow(row: Record<string, string>): string {
  return pickField(row, HUMAN_PLAN_KEYS);
}

export function pickAiGapFromRow(row: Record<string, string>): string {
  return pickField(row, AI_GAP_KEYS);
}

/** 拼接人工缺口 + 人工行动 + AI 缺口分析，供裁判 Prompt 使用 */
export function buildGapAiInputFromRow(row: Record<string, string>): string {
  const humanGap = normalizeSectionBody(stripHumanGapBoilerplate(pickHumanGapFromRow(row)));
  const humanPlan = normalizeSectionBody(pickHumanPlanFromRow(row));
  const aiGap = normalizeSectionBody(stripAiGapOverview(pickAiGapFromRow(row)));

  const sections = [
    `[人工缺口分析]：${humanGap ? `\n${humanGap}` : ""}`,
    `[人工行动计划]：${humanPlan ? `\n${humanPlan}` : ""}`,
    `[AI_缺口分析]：${aiGap ? `\n${aiGap}` : ""}`,
  ];

  return sections.join("\n\n");
}

export function hasRefereeInput(row: Record<string, string>): boolean {
  return Boolean(pickAiGapFromRow(row));
}
