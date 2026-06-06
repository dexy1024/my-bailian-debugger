import { pickHumanPlanFromRow } from "./build-ai-input";
import { expandPlanWeaponMappingsByWeapons } from "./match-plan-weapons";
import {
  getRowCounterCode,
  resolveCounterColumnsFromHeaders,
} from "@/app/lib/excel-referee";
import type { PlanWeaponGoal, PlanWeaponMappingItem } from "./types";

export type PlanMonthContext = {
  year: number;
  month: number;
};

/** 下步行动计划所属月（优先） */
const PLAN_MONTH_COLUMN_CANDIDATES = [
  "计划月份",
  "下步计划月份",
  "行动月份",
  "计划月",
  "下月",
] as const;

/** 复盘/数据统计月（行动默认月 = 复盘月 + 1） */
const REVIEW_MONTH_COLUMN_CANDIDATES = [
  "复盘月份",
  "复盘月",
  "统计月份",
  "数据月份",
] as const;

const YEAR_COLUMN_CANDIDATES = ["年份", "年", "统计年份", "数据年份"] as const;

function normKey(s: string): string {
  return s.trim().replace(/\s+/g, "").toLowerCase();
}

function pickColumn(row: Record<string, string>, headers: readonly string[], candidates: readonly string[]): string {
  const withNorm = headers.map((h) => ({ h, n: normKey(h) }));
  for (const c of candidates) {
    const cn = normKey(c);
    const hit = withNorm.find((x) => x.n === cn);
    if (hit) return String(row[hit.h] ?? "").trim();
  }
  return "";
}

function addOneCalendarMonth(ctx: PlanMonthContext): PlanMonthContext {
  const d = new Date(ctx.year, ctx.month - 1, 1);
  d.setMonth(d.getMonth() + 1);
  return { year: d.getFullYear(), month: d.getMonth() + 1 };
}

/** 从「下步工作计划」正文推断计划所属月（如「6月销售目标」） */
export function parsePlanMonthFromPlanText(
  text: string,
  defaultYear: number
): PlanMonthContext | null {
  const t = text.trim();
  if (!t) return null;

  const ymdInPlan = t.match(/(20\d{2})\s*年\s*(\d{1,2})\s*月(?:份)?/);
  if (ymdInPlan) {
    const y = parseInt(ymdInPlan[1], 10);
    const m = parseInt(ymdInPlan[2], 10);
    if (m >= 1 && m <= 12) return { year: y, month: m };
  }

  const head = t.slice(0, 1200);
  const planAnchored = head.match(
    /(\d{1,2})\s*月(?:份)?\s*(?:销售目标|销售任务|目标|工作计划|行动计划|计划|行动)/
  );
  if (planAnchored) {
    const m = parseInt(planAnchored[1], 10);
    if (m >= 1 && m <= 12) return { year: defaultYear, month: m };
  }

  const monthsInHead = [...head.matchAll(/(\d{1,2})\s*月(?:份)?/g)]
    .map((m) => parseInt(m[1], 10))
    .filter((m) => m >= 1 && m <= 12);
  if (monthsInHead.length === 1) {
    return { year: defaultYear, month: monthsInHead[0] };
  }
  if (monthsInHead.length > 1) {
    return { year: defaultYear, month: Math.max(...monthsInHead) };
  }

  return null;
}

/** 复盘所属自然月（统计/回顾月，非行动计划月） */
export function resolveReviewMonthFromRow(
  row: Record<string, string>,
  headers: readonly string[]
): PlanMonthContext | null {
  const now = new Date();
  let year = now.getFullYear();

  const yearRaw = pickColumn(row, headers, YEAR_COLUMN_CANDIDATES);
  const yearNum = parseInt(yearRaw.replace(/[^\d]/g, ""), 10);
  if (yearNum >= 2000 && yearNum <= 2100) year = yearNum;

  const monthRaw = pickColumn(row, headers, REVIEW_MONTH_COLUMN_CANDIDATES);
  return parseMonthToken(monthRaw, year);
}

/**
 * 下步行动计划所属自然月（默认起止日）。
 * 业务约定：表内「复盘月份」为上月回顾；无显式计划月时，行动默认 **复盘月 + 1**。
 */
export function resolvePlanMonthFromRow(
  row: Record<string, string>,
  headers: readonly string[],
  options?: { planText?: string }
): PlanMonthContext {
  const now = new Date();
  let year = now.getFullYear();
  let month = now.getMonth() + 1;

  const yearRaw = pickColumn(row, headers, YEAR_COLUMN_CANDIDATES);
  const yearNum = parseInt(yearRaw.replace(/[^\d]/g, ""), 10);
  if (yearNum >= 2000 && yearNum <= 2100) year = yearNum;

  const planMonthRaw = pickColumn(row, headers, PLAN_MONTH_COLUMN_CANDIDATES);
  const fromPlanCol = parseMonthToken(planMonthRaw, year);
  if (fromPlanCol) return fromPlanCol;

  const planText = options?.planText ?? pickHumanPlanFromRow(row);
  const fromPlanText = parsePlanMonthFromPlanText(planText, year);
  if (fromPlanText) return fromPlanText;

  const reviewMonth = resolveReviewMonthFromRow(row, headers);
  if (reviewMonth) return addOneCalendarMonth(reviewMonth);

  return { year, month };
}

function parseMonthToken(raw: string, defaultYear: number): PlanMonthContext | null {
  const t = raw.trim();
  if (!t) return null;

  const ymd = t.match(/(20\d{2})[-/年.]?(\d{1,2})/);
  if (ymd) {
    const y = parseInt(ymd[1], 10);
    const m = parseInt(ymd[2], 10);
    if (m >= 1 && m <= 12) return { year: y, month: m };
  }

  const mOnly = t.match(/(\d{1,2})\s*月/);
  if (mOnly) {
    const m = parseInt(mOnly[1], 10);
    if (m >= 1 && m <= 12) return { year: defaultYear, month: m };
  }

  const digits = t.match(/^20(\d{2})(\d{2})$/);
  if (digits) {
    const y = parseInt(`20${digits[1]}`, 10);
    const m = parseInt(digits[2], 10);
    if (m >= 1 && m <= 12) return { year: y, month: m };
  }

  return null;
}

export function getMonthDateRange(ctx: PlanMonthContext): { startDate: string; endDate: string } {
  const start = new Date(ctx.year, ctx.month - 1, 1);
  const end = new Date(ctx.year, ctx.month, 0);
  return {
    startDate: formatDateYmd(start),
    endDate: formatDateYmd(end),
  };
}

function formatDateYmd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function toYmd(year: number, month: number, day: number): string {
  const d = new Date(year, month - 1, day);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1) return "";
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/** 从单条行动原文解析显式日期范围；无则返回 null */
export function parseActionDateRangeFromText(
  text: string,
  planMonth: PlanMonthContext
): { startDate: string; endDate: string } | null {
  const t = text.trim();
  if (!t) return null;

  const ymdRange = t.match(
    /(20\d{2})[-/年.](\d{1,2})[-/月.](\d{1,2})\s*日?\s*[-–—~至到]\s*(?:(20\d{2})[-/年.])?(\d{1,2})[-/月.]?(\d{1,2})\s*日?/
  );
  if (ymdRange) {
    const y1 = parseInt(ymdRange[1], 10);
    const m1 = parseInt(ymdRange[2], 10);
    const d1 = parseInt(ymdRange[3], 10);
    const y2 = ymdRange[4] ? parseInt(ymdRange[4], 10) : y1;
    const m2 = parseInt(ymdRange[5], 10);
    const d2 = parseInt(ymdRange[6], 10);
    const startDate = toYmd(y1, m1, d1);
    const endDate = toYmd(y2, m2, d2);
    if (startDate && endDate) return { startDate, endDate };
  }

  const cnRange = t.match(
    /(\d{1,2})\s*月\s*(\d{1,2})\s*日?\s*[-–—~至到]\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?/
  );
  if (cnRange) {
    const y = planMonth.year;
    const startDate = toYmd(y, parseInt(cnRange[1], 10), parseInt(cnRange[2], 10));
    const endDate = toYmd(y, parseInt(cnRange[3], 10), parseInt(cnRange[4], 10));
    if (startDate && endDate) return { startDate, endDate };
  }

  const cnSameMonth = t.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日?\s*[-–—~至到]\s*(\d{1,2})\s*日?/);
  if (cnSameMonth) {
    const y = planMonth.year;
    const m = parseInt(cnSameMonth[1], 10);
    const startDate = toYmd(y, m, parseInt(cnSameMonth[2], 10));
    const endDate = toYmd(y, m, parseInt(cnSameMonth[3], 10));
    if (startDate && endDate) return { startDate, endDate };
  }

  const dotRange = t.match(/(\d{1,2})[./](\d{1,2})\s*[-–—~至到]\s*(\d{1,2})[./](\d{1,2})/);
  if (dotRange) {
    const y = planMonth.year;
    const m1 = parseInt(dotRange[1], 10);
    const d1 = parseInt(dotRange[2], 10);
    const m2 = parseInt(dotRange[3], 10);
    const d2 = parseInt(dotRange[4], 10);
    const startDate = toYmd(y, m1, d1);
    const endYear = m2 < m1 ? y + 1 : y;
    const endDate = toYmd(endYear, m2, d2);
    if (startDate && endDate) return { startDate, endDate };
  }

  const dotSameMonth = t.match(/(\d{1,2})[./](\d{1,2})\s*[-–—~至到]\s*(\d{1,2})(?![./0-9])/);
  if (dotSameMonth) {
    const y = planMonth.year;
    const m = parseInt(dotSameMonth[1], 10);
    const startDate = toYmd(y, m, parseInt(dotSameMonth[2], 10));
    const endDate = toYmd(y, m, parseInt(dotSameMonth[3], 10));
    if (startDate && endDate) return { startDate, endDate };
  }

  const festivalDay = parseFestivalSingleDay(t, planMonth.year);
  if (festivalDay) return festivalDay;

  const cnSingleDay = t.match(/(?<![0-9])(\d{1,2})\s*月\s*(\d{1,2})\s*日(?![-–—~至到])/);
  if (cnSingleDay) {
    const y = planMonth.year;
    const d = toYmd(y, parseInt(cnSingleDay[1], 10), parseInt(cnSingleDay[2], 10));
    if (d) return { startDate: d, endDate: d };
  }

  return null;
}

/** 节日/大促简称 → 单日（如「六一」= 6 月 1 日） */
const FESTIVAL_SINGLE_DAYS: ReadonlyArray<{ pattern: RegExp; month: number; day: number }> = [
  { pattern: /(?<![0-9])元旦(?![0-9])/, month: 1, day: 1 },
  { pattern: /(?<![0-9])三八(?![0-9])|妇女节/, month: 3, day: 8 },
  { pattern: /(?<![0-9])五一(?![0-9])|劳动节/, month: 5, day: 1 },
  { pattern: /(?<![0-9])六一(?![0-9])|儿童节/, month: 6, day: 1 },
  { pattern: /(?<![0-9])国庆(?![0-9])/, month: 10, day: 1 },
  { pattern: /双十一|双11/, month: 11, day: 11 },
  { pattern: /双十二|双12/, month: 12, day: 12 },
];

function parseFestivalSingleDay(
  text: string,
  year: number
): { startDate: string; endDate: string } | null {
  for (const { pattern, month, day } of FESTIVAL_SINGLE_DAYS) {
    if (!pattern.test(text)) continue;
    const ymd = toYmd(year, month, day);
    if (ymd) return { startDate: ymd, endDate: ymd };
  }
  return null;
}

/** 合并去重键：「0.3万」与「0.3万元」视为同一目标值 */
function normalizeGoalValue(value: string): string {
  return value.trim().replace(/(万|千|百)元$/u, "$1");
}

/** 去重键用的目标值：「100组家庭」与「100组」视为同一指标 */
function normalizeGoalValueForDedup(value: string): string {
  const v = normalizeGoalValue(value);
  const unitMatch = v.match(/^([0-9.,]+(?:[万千百])?)(组|人|元|户|对|份|期|件)/);
  if (unitMatch) return `${unitMatch[1]}${unitMatch[2]}`;
  return v;
}

/** 「达成销售/带动销售」等归并为「销售」；「连带」与「连带件数」(件) 归并 */
function normalizeGoalTarget(target: string, value?: string): string {
  const t = target.trim();
  const v = value?.trim() ?? "";
  if (/^(?:达成|实现|完成|带动)销售$/.test(t)) return "销售";
  if (t === "连带销售" || t === "连带额") return t;
  if (t === "连带件数" || (t === "连带" && (!v || /件/.test(v)))) return "连带件数";
  return t;
}

function pickPreferredPlanWeaponGoal(a: PlanWeaponGoal, b: PlanWeaponGoal): PlanWeaponGoal {
  const preferred = a.value.trim().length >= b.value.trim().length ? a : b;
  return { ...preferred, target: normalizeGoalTarget(preferred.target, preferred.value) };
}

/** 排除日期片段、无单位裸数字等非量化目标值（如「预计参与6.17农行」中的 6.17） */
function isLikelyGoalMetricValue(value: string): boolean {
  const v = value.trim();
  if (!v) return false;
  if (/^\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?$/.test(v)) return false;
  if (/^\d{1,2}月\d{1,2}日?$/.test(v)) return false;
  if (/^\d+\.\d+$/.test(v)) return false;
  if (/[元人%期组份件]|万|千|百/.test(v)) return true;
  return false;
}

function filterValidPlanWeaponGoals(goals: PlanWeaponGoal[]): PlanWeaponGoal[] {
  return goals.filter((g) => isLikelyGoalMetricValue(g.value));
}

function planWeaponGoalDedupKey(g: PlanWeaponGoal): string {
  const target = normalizeGoalTarget(g.target, g.value);
  const value = normalizeGoalValueForDedup(g.value);
  return `${target}::${value}`;
}

const GENERIC_GOAL_TARGETS = new Set(["目标", "预计目标"]);

function mergePlanWeaponGoals(
  primary: PlanWeaponGoal[],
  supplemental: PlanWeaponGoal[]
): PlanWeaponGoal[] {
  const byKey = new Map<string, PlanWeaponGoal>();
  for (const g of [...primary, ...supplemental]) {
    if (!g.target && !g.value) continue;
    const key = planWeaponGoalDedupKey(g);
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, { ...g, target: normalizeGoalTarget(g.target, g.value) });
    } else {
      byKey.set(key, pickPreferredPlanWeaponGoal(prev, g));
    }
  }

  const merged = [...byKey.values()];
  const specificValues = new Set(
    merged
      .filter((g) => !GENERIC_GOAL_TARGETS.has(g.target.trim()))
      .map((g) => normalizeGoalValue(g.value))
  );

  return filterValidPlanWeaponGoals(
    merged.filter(
      (g) =>
        !GENERIC_GOAL_TARGETS.has(g.target.trim()) ||
        !specificValues.has(normalizeGoalValue(g.value))
    )
  );
}

/** 从行动原文解析目标与目标值（规则/stub） */
export function parseGoalsFromActionText(text: string): PlanWeaponGoal[] {
  const goals: PlanWeaponGoal[] = [];
  const seen = new Set<string>();

  const add = (target: string, value: string) => {
    if (!isLikelyGoalMetricValue(value)) return;
    const normalizedTarget = normalizeGoalTarget(target, value);
    const dedupKey = `${normalizedTarget}::${normalizeGoalValueForDedup(value)}`;
    if (!normalizedTarget && !value) return;
    const existingIdx = goals.findIndex(
      (g) =>
        `${normalizeGoalTarget(g.target, g.value)}::${normalizeGoalValueForDedup(g.value)}` ===
        dedupKey
    );
    if (existingIdx >= 0) {
      if (value.trim().length > goals[existingIdx].value.trim().length) {
        goals[existingIdx] = { target: normalizedTarget || "目标", value };
      }
      return;
    }
    if (seen.has(dedupKey)) return;
    seen.add(dedupKey);
    goals.push({ target: normalizedTarget || "目标", value: value || "" });
  };

  const targetField = text.matchAll(/(?:^|\n)\s*[-*•]?\s*目标\s*[:：]\s*([^\n]+)/g);
  for (const m of targetField) {
    const line = m[1].trim();
    const num = line.match(/([0-9.,]+[万千百]?[元人%期组]?)/);
    if (num) {
      add(line.replace(num[0], "").replace(/[，,、\s]+$/, "").trim() || "目标", num[0]);
    } else {
      add("目标", line);
    }
  }

  // 预计引流30人、预计回店20人等（动词+量化）
  const estimateVerb = text.matchAll(
    /预计\s*(引流|吸客|到店|回店|进店|进柜|邀约|转化|新客|老客|销售|带动|实现|完成)\s*([0-9.,]+[万千百]?[元人%期组]?)/g
  );
  for (const m of estimateVerb) {
    add(m[1], m[2]);
  }

  // 预计 + 2～6 字业务词 + 带单位数值（兜底，如「预计组数20组」）
  const estimateGeneric = text.matchAll(
    /预计\s*([\u4e00-\u9fa5]{2,6})\s*([0-9.,]+(?:[万千百][元]?|[元人%期组]))/g
  );
  for (const m of estimateGeneric) {
    add(m[1], m[2]);
  }

  const estimates = text.matchAll(
    /预计(?:销售|带动|实现|完成|转化|回店|新客|老客)?\s*([0-9.,]+[万千百]?[元人%期组]?)/g
  );
  for (const m of estimates) {
    add("预计目标", m[1]);
  }

  const traffic = text.matchAll(/(?:预计|预估)?引流\s*([0-9.,]+)\s*人/g);
  for (const m of traffic) {
    add("引流", `${m[1]}人`);
  }

  const trafficToStore = text.matchAll(/(?:预计|预估)?引流到店\s*([0-9.,]+)\s*人/g);
  for (const m of trafficToStore) {
    add("引流到店", `${m[1]}人`);
  }

  const trafficGroups = text.matchAll(/(?:预计|预估)?引流\s*([0-9.,]+)\s*(组(?:家庭|户)?)/g);
  for (const m of trafficGroups) {
    add("引流", `${m[1]}${m[2]}`);
  }

  const newCustomer = text.matchAll(/纳新\s*([0-9.,]+)\s*人/g);
  for (const m of newCustomer) {
    add("纳新", `${m[1]}人`);
  }

  const convertSales = text.matchAll(/转化销售\s*([0-9.,]+[万千百]?元?)/g);
  for (const m of convertSales) {
    add("转化销售", m[1]);
  }

  const estimatedSales = text.matchAll(
    /(?:预估|预计)(?:达成|实现|完成)?销售\s*([0-9.,]+[万千百]?元?)/g
  );
  for (const m of estimatedSales) {
    add("销售", m[1]);
  }

  const estimateAny = text.matchAll(
    /预估\s*(?!达成销售|实现销售|完成销售)([\u4e00-\u9fa5]{2,8})\s*([0-9.,]+[万千百]?[元人%期组]?)/g
  );
  for (const m of estimateAny) {
    add(m[1], m[2]);
  }

  const linkedSales = text.matchAll(/连带(?:销售|额)\s*(?:突破|达到|达)?\s*([0-9.,]+[万千百]?元?)/g);
  for (const m of linkedSales) {
    add(m[0].includes("连带额") ? "连带额" : "连带销售", m[1]);
  }

  // 连带由1.7件至2件 / 连带件数提升至2件
  const linkedItemsRange = text.matchAll(
    /连带(?:件数)?(?:由|从)\s*([0-9.,]+)\s*件?\s*(?:至|到)\s*([0-9.,]+)\s*件/g
  );
  for (const m of linkedItemsRange) {
    add("连带件数", `${m[2]}件`);
  }

  const linkedItemsGoal = text.matchAll(
    /连带(?:件数)?(?:提升|达到|达|至|突破)\s*(?:至|到)?\s*([0-9.,]+)\s*件/g
  );
  for (const m of linkedItemsGoal) {
    add("连带件数", `${m[1]}件`);
  }

  const redeem = text.matchAll(/核销\s*(?:达到|达)?\s*([0-9.,]+)\s*人/g);
  for (const m of redeem) {
    add("核销", `${m[1]}人`);
  }

  // 「目标月连带额突破10000元」等业务词+突破/达到+数值
  const targetBreakthrough = text.matchAll(
    /目标(?:日|月|周|每)?([\u4e00-\u9fa5]{2,8})(?:突破|达到|达)\s*([0-9.,]+(?:[万千百][元]?|元))/g
  );
  for (const m of targetBreakthrough) {
    add(m[1], m[2]);
  }

  const salesWithPrefix = text.matchAll(
    /(?:预计|带动|实现|完成)\s*(?:销售|产出|业绩)\s*([0-9.,]+[万千百]?元?)/g
  );
  for (const m of salesWithPrefix) {
    add("销售", m[1]);
  }

  const salesGoal = text.match(/预计销售\s*([0-9.,]+[万千百]?元?)/);
  if (salesGoal) add("销售", salesGoal[1]);

  // 「日邀约目标5人」等业务词+目标+数值（优先于裸「目标」）
  const compoundTarget = text.matchAll(
    /(?:日|月|周|每)?([\u4e00-\u9fa5]{2,6})目标\s*([0-9.,]+[万千百]?[元人%期组]?)/g
  );
  for (const m of compoundTarget) {
    add(m[1], m[2]);
  }

  // 裸「目标+数值」；排除「X目标数值」及「目标带动/完成…」
  const bareTarget = text.matchAll(
    /(?<![\u4e00-\u9fa5])目标(?!(?:带动|完成|实现|销售|产出|业绩))\s*([0-9.,]+[万千百]?[元人%组]?)/g
  );
  for (const m of bareTarget) {
    add("目标", m[1]);
  }

  return goals;
}

export function stringifyPlanWeaponGoals(goals: PlanWeaponGoal[]): string {
  if (!goals.length) return "[]";
  return JSON.stringify(goals);
}

export function parsePlanWeaponGoalsFromLlm(raw: unknown): PlanWeaponGoal[] {
  if (Array.isArray(raw)) {
    return filterValidPlanWeaponGoals(
      raw
      .map((item) => {
        if (!item || typeof item !== "object") return null;
        const o = item as Record<string, unknown>;
        const target = String(o.target ?? o.name ?? o.label ?? "").trim();
        const value = String(o.value ?? o.target_value ?? o.amount ?? "").trim();
        if (!target && !value) return null;
        return { target: target || "目标", value };
      })
      .filter((g): g is PlanWeaponGoal => g != null)
    );
  }
  if (typeof raw === "string" && raw.trim()) {
    try {
      return parsePlanWeaponGoalsFromLlm(JSON.parse(raw));
    } catch {
      return [];
    }
  }
  return [];
}

export function enrichPlanWeaponMapping(
  mapping: PlanWeaponMappingItem,
  planMonth: PlanMonthContext
): PlanWeaponMappingItem {
  const quote = mapping.actionQuote || mapping.actionSummary;
  const ruleGoals = parseGoalsFromActionText(quote);
  let goals = mergePlanWeaponGoals(mapping.goals ?? [], ruleGoals);
  let startDate = mapping.startDate?.trim() ?? "";
  let endDate = mapping.endDate?.trim() ?? "";
  let dateSource = mapping.dateSource ?? "month_default";

  const explicit = parseActionDateRangeFromText(quote, planMonth);
  if (explicit) {
    startDate = explicit.startDate;
    endDate = explicit.endDate;
    dateSource = "action_explicit";
  } else if (!startDate || !endDate || dateSource === "month_default") {
    const monthRange = getMonthDateRange(planMonth);
    startDate = monthRange.startDate;
    endDate = monthRange.endDate;
    dateSource = "month_default";
  }

  return {
    ...mapping,
    goals,
    startDate,
    endDate,
    dateSource,
  };
}

export function enrichPlanWeaponMappings(
  mappings: PlanWeaponMappingItem[],
  planMonth: PlanMonthContext
): PlanWeaponMappingItem[] {
  const split = expandPlanWeaponMappingsByWeapons(mappings);
  return split.map((m) => enrichPlanWeaponMapping(m, planMonth));
}

export function getRowCounterFields(
  row: Record<string, string>,
  headers: readonly string[]
): { counterCode: string; counterName: string } {
  const { counterCodeColumn, counterNameColumn } = resolveCounterColumnsFromHeaders(headers);
  return {
    counterCode: getRowCounterCode(row, headers),
    counterName: counterNameColumn ? String(row[counterNameColumn] ?? "").trim() : "",
  };
}

/** 导出时去掉与专用列重复的专柜源列 */
export function getSourceHeadersExcludingCounter(
  headers: string[],
  counter: { counterCodeColumn?: string; counterNameColumn?: string }
): string[] {
  const skip = new Set(
    [counter.counterCodeColumn, counter.counterNameColumn].filter(Boolean) as string[]
  );
  return headers.filter((h) => !skip.has(h));
}
