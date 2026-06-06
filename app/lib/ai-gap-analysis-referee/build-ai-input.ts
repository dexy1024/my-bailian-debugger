function pickField(row: Record<string, string>, keys: string[]): string {
  for (const key of keys) {
    const v = row[key]?.trim();
    if (v) return v;
  }
  return "";
}

/** 去掉人工缺口里模板化摘要（业绩总结 / 核心数据 / 年策回顾 / 缺口汇总等） */
export function stripHumanGapBoilerplate(text: string): string {
  if (!text.trim()) return "";

  const sectionEndLookahead =
    String.raw`(?=【|(?:^|\n)\s*(?:关键问题点?|问题点|(?:原因|归因)\s*[：:]|(?:\*\*)?(?:[一二三四五六七八九十\d]+[、.]?\s*)?(?:本周)?结论(?:\*\*)?\s*[：:]?)|[；;]\s*(?:原因|归因)\s*[：:]|\n\n|$)`;

  let cleaned = text.replace(
    new RegExp(
      `【(?:上周业绩总结|本月核心数据|年策回顾|本月缺口分析)】[\\s\\S]*?${sectionEndLookahead}`,
      "gm"
    ),
    ""
  );

  cleaned = cleaned.replace(/^[；;，,\s]+/, "");
  cleaned = cleaned.replace(/\n{3,}/g, "\n\n").trim();
  return cleaned;
}

const ATTRIBUTION_SECTION_START =
  /(?:^|\n)\s*(?:【(?:月)?归因】|(?:[；;，,\s]*)?(?:原因|归因)\s*[：:])/m;
const PROBLEM_SECTION_START =
  /(?:^|\n)\s*(?:关键问题点?|问题点)\s*[：:]/m;
const CONCLUSION_SECTION_START =
  /(?:^|\n)\s*(?:\*\*)?(?:[一二三四五六七八九十\d]+[、.]?\s*)?(?:本周)?结论(?:\*\*)?\s*[：:]?/m;
const ACTION_SECTION_START =
  /(?:^|\n)\s*(?:\*\*)?(?:[一二三四五六七八九十\d]+[、.]?\s*)?(?:上周)?(?:已做(?:动作)?)(?:\*\*)?\s*[：:]|(?:^|\n)\s*(?:【已做(?:动作)?】|(?:已做动作|已做)\s*[：:]|已做\s*$)/m;

const GAP_ANALYSIS_SIGNAL =
  /缺口|(?:UV|流量|转化|销售|客单|连带|老客|新客).{0,6}(?:下降|降低|减少|缺失|不足|流失|偏弱)|转化不足|关键问题|问题点/i;
const ACTION_EXECUTION_SIGNAL =
  /(?:月)?连带[\s\d.]|补销比|净到货|核销\d|引流\d|补货|到货\d|邀约到店|派样|互粉|激励|兑换|产出[\d.]|体验\d|礼券|特卖/i;

/** 以 1、 / 1. 开头的分条行动（常紧跟在「关键问题」后，无「已做动作」标题） */
const NUMBERED_ACTION_LINE = /(?:^|\n)\s*\d+[、.．](?!\d)/m;

function trimBeforeActionSection(block: string): string {
  const actionMarker = block.match(ACTION_SECTION_START);
  if (actionMarker?.index != null) {
    return block.slice(0, actionMarker.index);
  }
  return block;
}

/** 截掉首个编号行动行及其后内容（A 区与 B 区混写时的常见格式） */
export function trimBeforeNumberedActionList(block: string): string {
  const trimmed = block.trim();
  if (!trimmed) return "";

  const match = trimmed.match(NUMBERED_ACTION_LINE);
  if (match?.index == null) return trimmed;
  if (match.index === 0) return "";

  return trimmed.slice(0, match.index).replace(/\n{3,}/g, "\n\n").trim();
}

/** 规则/LLM 输出统一后处理：去掉已做动作段与编号行动 */
export function sanitizeHumanGapAnalysis(text: string): string {
  if (!text.trim()) return "";
  let block = trimBeforeActionSection(text);
  block = trimBeforeNumberedActionList(block);
  return block.replace(/\n{3,}/g, "\n\n").trim();
}

/** 整段是否仅为「本期已做动作」汇报（无归因/问题点结构） */
export function looksLikeActionExecutionOnly(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;

  if (
    ATTRIBUTION_SECTION_START.test(trimmed) ||
    PROBLEM_SECTION_START.test(trimmed)
  ) {
    return false;
  }

  const lines = trimmed.split(/\n/).map((line) => line.trim()).filter(Boolean);
  const numberedLines = lines.filter((line) => /^\d+[、.．]\s*/.test(line));

  if (numberedLines.length === 0) return false;

  const mostlyNumbered =
    numberedLines.length >= Math.max(1, Math.ceil(lines.length * 0.4));
  if (mostlyNumbered && ACTION_EXECUTION_SIGNAL.test(trimmed)) return true;

  if (
    lines.length <= 4 &&
    numberedLines.length === lines.length &&
    ACTION_EXECUTION_SIGNAL.test(trimmed)
  ) {
    return true;
  }

  return false;
}

/** 是否含问题点 / 归因 / 原因等标记，需 LLM 切分（与动作混写） */
export function needsHumanGapLlmExtract(text: string): boolean {
  const trimmed = stripHumanGapBoilerplate(text).trim();
  if (!trimmed) return false;
  return (
    ATTRIBUTION_SECTION_START.test(trimmed) ||
    PROBLEM_SECTION_START.test(trimmed)
  );
}

/** 规则提取人工缺口（不调 LLM） */
export function resolveHumanGapByRules(text: string): {
  humanGapAnalysis: string;
  humanGapExtractSource: "rules" | "empty";
} {
  const humanGapAnalysis = extractHumanGapReasonsOnly(text);
  return {
    humanGapAnalysis,
    humanGapExtractSource: humanGapAnalysis ? "rules" : "empty",
  };
}

/** 人工缺口分析：仅保留归因/问题点/结论段，剔除已做动作与纯执行汇报 */
export function extractHumanGapReasonsOnly(text: string): string {
  if (!text.trim()) return "";

  if (looksLikeActionExecutionOnly(text)) return "";

  let block = "";
  const attributionMarker = text.match(ATTRIBUTION_SECTION_START);
  const problemMarker = text.match(PROBLEM_SECTION_START);
  const conclusionMarker = text.match(CONCLUSION_SECTION_START);

  if (attributionMarker?.index != null) {
    block = text.slice(attributionMarker.index);
  } else if (problemMarker?.index != null) {
    block = text.slice(problemMarker.index);
  } else if (conclusionMarker?.index != null) {
    block = text.slice(conclusionMarker.index);
  } else if (GAP_ANALYSIS_SIGNAL.test(text) && !looksLikeActionExecutionOnly(text)) {
    block = text;
  } else {
    return "";
  }

  return sanitizeHumanGapAnalysis(block);
}

/** 去掉 AI 缺口分析里的 ## 总览 段 */
export function stripAiGapOverview(text: string): string {
  if (!text.trim()) return "";

  let cleaned = text.replace(/##\s*总览\s*\n[\s\S]*?(?=\n##\s|$)/, "").trim();
  cleaned = cleaned.replace(/\n{3,}/g, "\n\n").trim();
  return cleaned;
}

/** 去掉各维度下的 **缺口分析** 详述，仅保留 **缺口概览**（及无结构化标记的正文） */
export function stripAiGapAnalysisDetail(text: string): string {
  if (!text.trim()) return "";

  let cleaned = text.replace(
    /\*\*缺口分析\*\*[：:]\s*[^\n]*(?:\n(?!\*\*|\##\s)[^\n]*)*/g,
    ""
  );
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
export function buildGapAiInputFromRow(
  row: Record<string, string>,
  options?: { humanGapAnalysis?: string }
): string {
  const humanGap = normalizeSectionBody(
    options?.humanGapAnalysis ??
      extractHumanGapReasonsOnly(stripHumanGapBoilerplate(pickHumanGapFromRow(row)))
  );
  const humanPlan = normalizeSectionBody(pickHumanPlanFromRow(row));
  const aiGap = normalizeSectionBody(
    stripAiGapAnalysisDetail(stripAiGapOverview(pickAiGapFromRow(row)))
  );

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
