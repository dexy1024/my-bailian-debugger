function pickField(row: Record<string, string>, keys: readonly string[]): string {
  for (const key of keys) {
    const v = row[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

export const EMPTY_HUMAN_PLAN_PROCESS_DETAILS = "人工行动计划为空";

const HUMAN_PLAN_KEYS = [
  "下步工作计划(人工)",
  "下步工作计划（人工）",
  "下步行动计划(人工)",
  "下步行动计划（人工）",
  "manual_plan",
  "人工行动计划",
  "next_plan_manual",
] as const;

/** 从行字段读取人工行动计划正文 */
export function getHumanPlanFromRow(row: Record<string, string>): string {
  return pickField(row, HUMAN_PLAN_KEYS);
}

export function isHumanPlanEmpty(row: Record<string, string>): boolean {
  return !getHumanPlanFromRow(row);
}

/** 由 gap_info / 缺口分析ai、ai_next_plan / 下步工作计划ai、人工行动计划 拼接裁判输入 */
export function buildAiInputFromRow(row: Record<string, string>): string {
  const gapInfo = pickField(row, [
    "gap_info",
    "缺口分析ai",
    "缺口分析AI",
  ]);
  const aiNextPlan = pickField(row, [
    "ai_next_plan",
    "下步工作计划ai",
    "下步工作计划AI",
  ]);
  const humanPlan = getHumanPlanFromRow(row);

  return `[AI_行动计划]：\n${aiNextPlan}\n\n[AI_缺口分析]：\n${gapInfo}\n\n[人工_行动计划]：\n${humanPlan}`;
}
