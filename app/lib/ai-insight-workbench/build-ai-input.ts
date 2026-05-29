/** 由 gap_info / 缺口分析ai 与 ai_next_plan / 下步工作计划ai 拼接 AI 输入 */
export function buildAiInputFromRow(row: Record<string, string>): string {
  const gapInfo = (
    row.gap_info ??
    row["缺口分析ai"] ??
    row["缺口分析AI"] ??
    ""
  ).trim();
  const aiNextPlan = (
    row.ai_next_plan ??
    row["下步工作计划ai"] ??
    row["下步工作计划AI"] ??
    ""
  ).trim();
  return `[AI_缺口分析]：\n${gapInfo}\n\n[AI_行动计划]：\n${aiNextPlan}`;
}
