import type { ScoreStatus } from "@/app/lib/ai-insight-workbench/types";

/**
 * aiInput 扣分高亮来源（与 finalScore 列无直接绑定）：
 * 1. parseAiInputIssues(processDetails) — 解析裁判五步输出里的扣分明细
 * 2. inferBabyKitWeaponMismatchIssues / inferCosmeticsApparelSizeIssues — 前端规则兜底（仅打分后启用）
 * 3. detectPlanItemsMissingWeapon — 颗粒度兜底（仅裁判已判扣分时）
 *
 * 未打分（pending/processing 或 processDetails 为空）时不应出现任何扣分类高亮。
 */

/** aiInput 高亮类别 */
export type AiInputHighlightCategory =
  | "granularity"
  | "causality"
  | "redundancy"
  | "weapon_mismatch"
  | "cosmetics_size_error";

export type AiInputHighlightSpan = {
  start: number;
  end: number;
  category: AiInputHighlightCategory;
  reason: string;
};

export type AiInputIssue = {
  category: AiInputHighlightCategory;
  reason: string;
  /** 行动解法序号（1-based） */
  actionIndex?: number;
  /** 缺口/行动标签，如 [折扣_下滑] */
  tag?: string;
  /** 缺口分析章节标题片段，如 品类(核心) */
  gapSection?: string;
  /** 在 aiInput 中直接定位的引用片段 */
  quote?: string;
};

const FULL_SCORE = 100;

function normalizeRefereeText(text: string): string {
  return text
    .replace(/\*\*/g, "")
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[：]/g, ":")
    .replace(/[（]/g, "(")
    .replace(/[）]/g, ")");
}

function parseScore(value: string): number | null {
  const n = Number.parseFloat(String(value ?? "").trim());
  return Number.isFinite(n) ? n : null;
}

function extractTag(text: string): string | undefined {
  const m = text.match(/\[([^\]\n]+?_[^\]\n]+?)\]/);
  return m ? `[${m[1]}]` : undefined;
}

function extractGapTag(text: string): string | undefined {
  const gapMatch = text.match(/缺口\s*(?:\d+\.?\s*)?\[([^\]\n]+?_[^\]\n]+?)\]/);
  if (gapMatch) return `[${gapMatch[1]}]`;
  return extractTag(text);
}

/** 第三步：已成功咬合的缺口标签 */
function parseStep3MatchedGapTags(step3Block: string): Set<string> {
  const matched = new Set<string>();
  for (const line of step3Block.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || /未命中缺口/.test(trimmed)) continue;
    if (/→\s*未命中|无对应行动(?:计划)?|\(未命中\)|未命中\)/.test(trimmed)) continue;
    const gapTag = extractGapTag(trimmed);
    if (!gapTag) continue;
    if (/(?:\(命中\)|（命中）)/.test(trimmed) || /->\s*行动\s*\[/.test(trimmed)) {
      matched.add(gapTag);
    }
  }
  return matched;
}

function extractGapSection(text: string): string | undefined {
  const clean = (s: string) => s.trim().replace(/[)）]+$/, "");
  const m = text.match(/来源[:：]\s*##\s*([^\n]+)/);
  if (m) return clean(m[1]);
  const m2 = text.match(/##\s*([^\n(]+(?:\([^)]*\))?)/);
  return m2 ? clean(m2[1]) : undefined;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseTagLabel(tag: string): { entity: string; state: string } | null {
  const m = tag.match(/^\[([^\]_]+)_([^\]]+)\]$/);
  if (!m) return null;
  return { entity: m[1].trim(), state: m[2].trim() };
}

/** 标签实体 -> 缺口分析章节标题候选（如 核心品类 -> 品类） */
function entityHeaderAliases(entity: string): string[] {
  const aliases = new Set<string>();

  const addPart = (part: string) => {
    const p = part.trim();
    if (!p) return;
    aliases.add(p);
    if (p.startsWith("核心") && p.length > 2) aliases.add(p.slice(2));
    if (p.endsWith("new")) aliases.add(p.slice(0, -3));
    if (p.endsWith("品类")) {
      aliases.add("品类");
      aliases.add("货品");
    }
    if (p.includes("新客")) aliases.add("新客");
    if (p.includes("毛利")) aliases.add("毛利");
    if (/运动鞋|跑步鞋|休闲鞋|板鞋/.test(p)) {
      aliases.add("品类");
      aliases.add("货品");
    }
  };

  for (const part of entity.split(/[/、]/)) addPart(part);
  if (aliases.size === 0) addPart(entity);

  return [...aliases].filter(Boolean);
}

function stateMatchKeywords(state: string): string[] {
  const kws = new Set<string>([state]);
  if (state.includes("销售")) {
    kws.add("销售");
    kws.add("动销");
  }
  if (state.includes("下滑") || state.includes("下降")) {
    kws.add("下滑");
    kws.add("下降");
    kws.add("降低");
    kws.add("受阻");
    kws.add("断码");
    kws.add("缺货");
  }
  if (state.includes("减少")) {
    kws.add("减少");
    kws.add("下降");
  }
  if (state.includes("转化")) kws.add("转化");
  return [...kws];
}

type GapSectionSlice = { title: string; start: number; end: number; body: string };

function listGapSections(gapText: string): GapSectionSlice[] {
  const headerRe = /^##\s+([^\n]+)/gm;
  const headers: Array<{ title: string; start: number }> = [];
  let match: RegExpExecArray | null;

  while ((match = headerRe.exec(gapText)) !== null) {
    if (/总览/.test(match[1])) continue;
    headers.push({ title: match[1].trim(), start: match.index });
  }

  return headers.map((h, i) => {
    const end = i + 1 < headers.length ? headers[i + 1].start : gapText.length;
    return { title: h.title, start: h.start, end, body: gapText.slice(h.start, end) };
  });
}

function scoreGapSection(section: GapSectionSlice, entity: string, state: string): number {
  let entityScore = 0;
  for (const alias of entityHeaderAliases(entity)) {
    if (section.title.includes(alias)) entityScore += 5;
    else if (section.body.includes(alias)) entityScore += 1;
  }
  // 必须能关联到实体/章节，不能仅凭「销售/下滑」等泛词命中其他维度（如渠道）
  if (entityScore === 0) return 0;

  let score = entityScore;
  for (const kw of stateMatchKeywords(state)) {
    if (section.body.includes(kw)) score += 1;
  }
  return score;
}

/** 第一步：缺口标签 -> 来源章节 */
function parseStep1GapSources(text: string): Map<string, string> {
  const parts = text.split(/第二步|⚙️/);
  const head = parts[0] ?? text;
  const idx = head.search(/第一步|🎯/);
  const step1 = idx >= 0 ? head.slice(idx) : head;
  const map = new Map<string, string>();

  for (const line of step1.split("\n")) {
    const tag = extractTag(line);
    const section = extractGapSection(line);
    if (tag && section) map.set(tag, section);
  }
  return map;
}

function isCausalityMissText(text: string): boolean {
  if (/(?:\(命中\)|（命中）)/.test(text) && !/未命中/.test(text)) {
    return false;
  }
  if (/->\s*行动\s*\[/.test(text) && !/无对应行动|未命中缺口|\(未命中\)|→\s*未命中/.test(text)) {
    return false;
  }
  return /未命中缺口|→\s*未命中|未命中[。；,]|未命中\)|\(未命中\)|无对应行动(?:计划)?|未匹配|未找到|未咬合|未覆盖|缺少行动|无有效/.test(
    text
  );
}

function parseActionIndex(text: string): number | undefined {
  const patterns = [
    /行动解法\s*(\d+)/,
    /行动方案\s*(\d+)/,
    /\*\*行动\s*(\d+)\*\*/,
    /(?:^|\n)\s*行动\s*(\d+)\s*[:：]/m,
    /第\s*(\d+)\s*(?:组|条|项|个)/,
    /^(\d+)\s*[\.、]/m,
  ];
  for (const pattern of patterns) {
    const m = text.match(pattern);
    if (!m) continue;
    const n = Number.parseInt(m[1], 10);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return undefined;
}

/** 从「行动1、2、3、4」或「行动解法 1/2/3」等批量表述提取序号 */
function parseActionIndexList(text: string): number[] {
  const indices = new Set<number>();

  for (const m of text.matchAll(/\*\*行动\s*(\d+)\*\*/g)) {
    const n = Number.parseInt(m[1], 10);
    if (Number.isFinite(n) && n > 0) indices.add(n);
  }

  for (const m of text.matchAll(/(?:行动解法|行动方案|行动)\s*([\d\s、，,/]+)/g)) {
    for (const num of m[1].match(/\d+/g) ?? []) {
      const n = Number.parseInt(num, 10);
      if (Number.isFinite(n) && n > 0) indices.add(n);
    }
  }

  return [...indices];
}

function isPenaltyDeductionLine(line: string): boolean {
  if (/不扣分|不扣除|无.*惩罚|扣除\s*0\s*分|=\s*0\s*分/.test(line)) return false;
  // 规则说明（「每发现一组扣除 15 分」）不是本次实际扣分明细
  if (
    /每发现|若存在|每一组|扣分规则|惩罚机制|可与.*叠加/.test(line) &&
    !/实际|本次|合计|共扣|扣分明细/.test(line)
  ) {
    return false;
  }
  return (
    /扣除\s*(?!0)\d/.test(line) ||
    /扣(?:除)?\s*(?!0)\d+\s*分/.test(line) ||
    /-\s*(?!0)\d+\s*分/.test(line) ||
    /×\s*(?!0)\d+\s*分\s*=/.test(line)
  );
}

function extractMissingElement(block: string): string | undefined {
  const patterns = [
    /缺失\s*【(武器|时间|目标)】/,
    /【(武器|时间|目标)】\s*[:：]\s*(?:缺失|无|—|-|未识别|未明确|不明确|暂无|未提供|❌|×|✗)/,
    /【(武器|时间|目标)】\s*[:：]?\s*(?:❌|×|✗)/,
    /(?:^|\n)\s*[-*•]?\s*(武器|时间|目标)\s*[:：]\s*(?:缺失|无|—|-|未识别|未明确)/m,
    /缺失\s*(武器|时间|目标)(?:要素|手段|字段)?/,
    /(武器|时间|目标)\s*(?:要素|字段)?\s*(?:不满足|不达标|不合格|未达标)/,
  ];
  for (const pattern of patterns) {
    const m = block.match(pattern);
    if (m?.[1]) return m[1];
  }
  return undefined;
}

function isGranularityInsufficient(block: string): boolean {
  if (/^⚙️|^第二步|行动要素解析/.test(block.trim())) return false;
  if (block.trim().length < 12) return false;
  if (/要素齐全\s*[:：]\s*(?:否|不齐全|不足|缺失)/.test(block)) return true;
  if (/颗粒度不足|判定为["']?颗粒度不足|SMART\s*不足|要素不齐全/.test(block)) return true;
  if (/武器错配|宝贝锦囊.*错配|错配.*宝贝锦囊/.test(block)) return false;
  if (extractMissingElement(block)) return true;
  if (/无明确武器|未识别.*武器|缺少.*武器|缺失.*武器|未使用.*武器|武器.*未识别/.test(block)) {
    return true;
  }
  return false;
}

function processDetailsHasGranularityPenalty(text: string): boolean {
  const n = normalizeRefereeText(text);
  if (/颗粒度\s*惩罚|SMART\s*惩罚|颗粒度不足|要素不齐全|要素齐全\s*[:：]\s*(?:否|不齐全)/.test(n)) {
    return true;
  }
  if (/缺失\s*【?武器|武器\s*[:：]\s*(?:缺失|无|未识别|❌)|【武器】/.test(n)) {
    return true;
  }
  if (/扣除\s*\d+\s*分/.test(n) && /颗粒度|武器|SMART/.test(n)) return true;
  return false;
}

/** 行动计划条目中是否包含「武器：」字段行 */
function planItemHasWeaponLine(block: string): boolean {
  return /(?:^|\n)\s*[-*•]?\s*武器\s*[:：]\s*\S/m.test(block);
}

/** 结构化行动计划条目是否 SMART 齐全（- 武器/时间/目标 且目标含数字） */
function planItemIsSmartComplete(block: string): boolean {
  const hasWeapon = /(?:^|\n)\s*[-*•]?\s*武器\s*[:：]\s*\S/m.test(block);
  const hasTime = /(?:^|\n)\s*[-*•]?\s*时间\s*[:：]\s*\S/m.test(block);
  const hasTargetWithNumber = /(?:^|\n)\s*[-*•]?\s*目标\s*[:：][^\n]*\d/m.test(block);
  return hasWeapon && hasTime && hasTargetWithNumber;
}

function getPlanItemBlock(planText: string, actionIndex: number): string {
  const item = splitNumberedItems(planText).find((p) => p.index === actionIndex);
  return item ? planText.slice(item.start, item.end) : "";
}

/** 行动计划里缺少「武器」字段的条目序号 */
function detectPlanItemsMissingWeapon(planText: string): number[] {
  return splitNumberedItems(planText)
    .filter((item) => !planItemHasWeaponLine(planText.slice(item.start, item.end)))
    .map((item) => item.index);
}

/** 从 processDetails 全文提取颗粒度不足的行动序号 */
function parseGranularityActionIndices(text: string): number[] {
  const indices = new Set<number>(parseActionIndexList(text));
  const patterns = [
    /(?:行动解法|行动方案|行动)\s*(\d+)[\s\S]{0,160}?(?:缺失|无|未识别)[\s\S]{0,40}?(?:武器|【武器】)/gi,
    /(?:行动解法|行动方案|行动)\s*(\d+)[\s\S]{0,120}?颗粒度不足/gi,
    /第\s*(\d+)\s*(?:组|条|项)[\s\S]{0,120}?(?:武器|颗粒度)/gi,
  ];
  for (const pattern of patterns) {
    for (const m of text.matchAll(pattern)) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isFinite(n) && n > 0) indices.add(n);
    }
  }
  return [...indices];
}

function isWeaponMismatchNegated(text: string): boolean {
  const t = text.replace(/\s+/g, "");
  return (
    /无.{0,16}(?:武器错配|宝贝锦囊)/.test(t) ||
    /(?:武器错配|宝贝锦囊).{0,16}无/.test(t) ||
    /未.{0,10}(?:发现|出现|使用|触发).{0,10}宝贝锦囊/.test(t) ||
    /不存在.{0,10}武器错配/.test(t) ||
    /不构成.{0,10}武器错配/.test(t) ||
    /未发现.{0,10}武器错配/.test(t) ||
    /没有.{0,10}武器错配/.test(t) ||
    /宝贝锦囊.{0,12}(?:无错配|校验通过|未错配|不适用)/.test(t) ||
    /(?:否|无)[:：].{0,8}武器错配/.test(t)
  );
}

/** 裁判明确判定存在宝贝锦囊/武器错配（排除「无错配」等否定表述） */
function isWeaponMismatchAffirmative(text: string): boolean {
  if (isWeaponMismatchNegated(text)) return false;
  return (
    /判定为[「"]?武器错配|存在[「"]?武器错配|武器错配[:：](?!无)/.test(text) ||
    /老客武器用于新客/.test(text) ||
    /宝贝锦囊.*用于.*新客/.test(text) ||
    (/宝贝锦囊/.test(text) && /错配/.test(text))
  );
}

function isWeaponMismatchText(text: string): boolean {
  return isWeaponMismatchAffirmative(text);
}

function planMentionsBabyKit(planText: string): boolean {
  return /宝贝锦囊/.test(planText);
}

/** 高亮前确认：计划中无宝贝锦囊则不算宝贝锦囊错配 */
function isConfirmedWeaponMismatchIssue(issue: AiInputIssue, planText: string): boolean {
  if (!planMentionsBabyKit(planText)) return false;
  if (issue.actionIndex != null) {
    const block = getPlanItemBlock(planText, issue.actionIndex);
    if (block && !/宝贝锦囊/.test(block)) return false;
  }
  return true;
}

/** 门店「品类」列：美妆/化妆品经营 */
const COSMETICS_STORE_CATEGORY_RE = /^(美妆|化妆品|护肤)/;

/** 行动/缺口中的护肤 SKU 表述（不含单独「美妆」二字，避免误伤） */
const COSMETICS_SKU_RE =
  /化妆品|护肤品|乳液|面霜|面部精华|眼部护理|洁面|面膜|彩妆|香水|口红|粉底/;

/** 仅服装尺码模板词；「断码/缺色断码」为服饰正常用语，不触发美妆错用 */
const CLOTHING_SIZE_TEMPLATE_RE = /S\s*\/\s*M\s*\/\s*L|全尺码|核心尺码|\bSML\b/i;

function isCosmeticsSizeMismatchText(text: string): boolean {
  return /美妆尺码错用|服饰尺码.*美妆|美妆.*尺码错用|误用服饰|服饰模板/.test(text);
}

function isCosmeticsBusinessCategory(storeCategory: string): boolean {
  return COSMETICS_STORE_CATEGORY_RE.test(storeCategory.trim());
}

function hasCosmeticsSkuContext(text: string): boolean {
  return COSMETICS_SKU_RE.test(text);
}

/** 本行是否需要做美妆尺码错用检测（非美妆门店且无护肤 SKU 上下文则跳过） */
export function shouldCheckCosmeticsApparelSize(
  storeCategory: string,
  gapText: string
): boolean {
  if (storeCategory.trim()) {
    return isCosmeticsBusinessCategory(storeCategory);
  }
  return hasCosmeticsSkuContext(gapText);
}

function planBlockHasCosmeticsApparelSizeError(
  block: string,
  opts: { storeCategory?: string; gapText?: string }
): boolean {
  const cat = opts.storeCategory?.trim() ?? "";
  if (cat && !isCosmeticsBusinessCategory(cat)) return false;

  if (!CLOTHING_SIZE_TEMPLATE_RE.test(block)) return false;

  const blockHasSkincare = hasCosmeticsSkuContext(block);
  const gapHasSkincare = hasCosmeticsSkuContext(opts.gapText ?? "");
  if (isCosmeticsBusinessCategory(cat)) {
    return blockHasSkincare || gapHasSkincare;
  }
  return blockHasSkincare;
}

function findWeaponQuoteInPlan(planText: string): string | undefined {
  const idx = planText.search(/宝贝锦囊/);
  if (idx === -1) return undefined;
  const lineStart = planText.lastIndexOf("\n", idx) + 1;
  const nextNumber = planText.slice(idx).search(/\n\s*\d+\s*[\.、]\s*/);
  const lineEnd = nextNumber === -1 ? planText.length : idx + nextNumber;
  const line = planText.slice(lineStart, lineEnd).trim();
  return line.length >= 4 ? line.slice(0, 64) : "宝贝锦囊";
}

/** 提取单条行动中的 策略/目标/行动 行（判定客群意图时优先于「问题」背景描述） */
function extractPlanActionFocusFields(block: string): string {
  const lines: string[] = [];
  for (const m of block.matchAll(/(?:^|\n)\s*[-*•]?\s*(策略|目标|行动)\s*[:：][^\n]*/g)) {
    lines.push(m[0]);
  }
  return lines.join("\n");
}

/** 该条行动是否以新客/首购/拉新为策略目标（非老客召回） */
function planActionTargetsNewCustomer(block: string): boolean {
  const focus = extractPlanActionFocusFields(block);
  const text = focus.length > 0 ? focus : block;
  if (/老客召回|沉睡老客|会员复购|老客维护|老客邀约/.test(text)) return false;
  return /新客|首购|首单|拉新|获客|新客转化|新客人数|品牌新客/.test(text);
}

/** 从 aiInput 正文直接推断：宝贝锦囊用于新客策略（不依赖裁判输出格式） */
export function inferBabyKitWeaponMismatchIssues(
  gapText: string,
  planText: string
): AiInputIssue[] {
  const issues: AiInputIssue[] = [];
  const gapNewCustomerSection = listGapSections(gapText).find((s) => /新客/.test(s.title));
  const gapHasNewCustomer = !!gapNewCustomerSection;

  for (const item of splitNumberedItems(planText)) {
    const block = planText.slice(item.start, item.end);
    if (!/宝贝锦囊/.test(block)) continue;

    const targetsNewCustomer =
      planActionTargetsNewCustomer(block) ||
      (gapHasNewCustomer && /策略\s*[:：][^\n]*新客/.test(block));

    if (!targetsNewCustomer) continue;

    issues.push({
      category: "weapon_mismatch",
      actionIndex: item.index,
      reason:
        "宝贝锦囊为老客召回武器；该条策略/目标针对新客或首购，与宝贝锦囊客群不符",
      gapSection: gapNewCustomerSection?.title,
      quote: extractPlanActionFocusFields(block).slice(0, 48) || "武器：宝贝锦囊",
    });
  }

  if (issues.length > 0 && gapNewCustomerSection) {
    issues.push({
      category: "weapon_mismatch",
      reason: "缺口 ## 新客 维度与宝贝锦囊（老客武器）策略错配",
      gapSection: gapNewCustomerSection.title,
    });
  }

  return issues;
}

function collectHardRuleIssues(
  gapText: string,
  planText: string,
  options?: { storeCategory?: string }
): AiInputIssue[] {
  const cosmeticsSizeChecksEnabled = shouldCheckCosmeticsApparelSize(
    options?.storeCategory ?? "",
    gapText
  );
  const issues = [...inferBabyKitWeaponMismatchIssues(gapText, planText)];
  if (cosmeticsSizeChecksEnabled) {
    issues.push(
      ...inferCosmeticsApparelSizeIssues(planText, {
        storeCategory: options?.storeCategory,
        gapText,
      })
    );
  }
  return issues.filter(
    (issue) =>
      issue.category !== "weapon_mismatch" || isConfirmedWeaponMismatchIssue(issue, planText)
  );
}

/** 美妆/护肤补货行动误写服饰尺码（S/M/L、全尺码等；不含服饰「断码」） */
export function inferCosmeticsApparelSizeIssues(
  planText: string,
  opts?: { storeCategory?: string; gapText?: string }
): AiInputIssue[] {
  const issues: AiInputIssue[] = [];
  const gapText = opts?.gapText ?? "";

  if (!shouldCheckCosmeticsApparelSize(opts?.storeCategory ?? "", gapText)) {
    return issues;
  }

  for (const item of splitNumberedItems(planText)) {
    const block = planText.slice(item.start, item.end);
    if (!planBlockHasCosmeticsApparelSizeError(block, { storeCategory: opts?.storeCategory, gapText })) {
      continue;
    }

    const sizeQuote =
      block.match(/[^。\n]{0,40}(?:S\s*\/\s*M\s*\/\s*L|全尺码|核心尺码)[^。\n]{0,40}/)?.[0]?.trim() ??
      "S/M/L 全尺码";

    issues.push({
      category: "cosmetics_size_error",
      actionIndex: item.index,
      reason: `美妆补货不得使用服饰尺码表述（如 ${sizeQuote.slice(0, 24)}）`,
      quote: sizeQuote.slice(0, 48),
    });
  }

  return issues;
}

function normalizeForMatch(text: string): string {
  return text
    .replace(/\s+/g, "")
    .replace(/[''""]/g, "")
    .toLowerCase();
}

/** 从缺口章节正文提取品类/商品锚点词（用于与行动计划交叉验证） */
function extractGapAnchorTerms(gapSectionBody: string): string[] {
  const terms = new Set<string>();

  const productRe =
    /(?:男装|女装)?\s*[\u4e00-\u9fa5]{0,8}(?:T恤|衬衫|休闲裤|牛仔裤|包袋|内衣|品类)|(?:乳液|面霜|面部精华|眼部护理|洁面|面膜|护肤|化妆品)/g;
  for (const m of gapSectionBody.matchAll(productRe)) {
    const n = normalizeForMatch(m[0]);
    if (n.length >= 2) terms.add(n);
  }

  for (const chunk of gapSectionBody.split(/[、，。；及]/)) {
    const cleaned = chunk
      .replace(/\(gap_[^)]+\)/gi, "")
      .replace(/\*\*[^*]+\*\*/g, "")
      .replace(/^[^:：]*[:：]/, "")
      .trim();
    const n = normalizeForMatch(cleaned);
    if (n.length >= 4 && n.length <= 16) terms.add(n);
  }

  return [...terms];
}

function planHasActionIntent(planText: string): boolean {
  return /上架|资源位|补货|调拨|订货|喵街|动销|热销|折扣|闪购|引流|成交|浏览|提报|配置/.test(
    planText
  );
}

function getGapSectionBody(gapText: string, tag?: string, gapSection?: string): string {
  if (gapSection) {
    const core = gapSection.split("(")[0]?.trim();
    if (core) {
      const sec = listGapSections(gapText).find(
        (s) => s.title.includes(core) || core.includes(s.title.split("(")[0]?.trim() ?? "")
      );
      if (sec) return sec.body;
    }
  }

  if (!tag) return "";
  const parts = parseTagLabel(tag);
  if (!parts) return "";

  let best: GapSectionSlice | null = null;
  let bestScore = 0;
  for (const section of listGapSections(gapText)) {
    const sc = scoreGapSection(section, parts.entity, parts.state);
    if (sc > bestScore) {
      bestScore = sc;
      best = section;
    }
  }
  return best && bestScore > 0 ? best.body : "";
}

/**
 * 行动计划是否已实质覆盖某缺口章节（用于过滤裁判「未命中」误报）
 * 例：缺口写男装T恤/衬衫下滑，行动写上架男装T恤+喵街资源位 → 视为已覆盖
 */
export function actionPlanCoversGap(
  gapText: string,
  planText: string,
  tag?: string,
  gapSection?: string
): boolean {
  if (!gapText.trim() || !planText.trim()) return false;

  const sectionBody = getGapSectionBody(gapText, tag, gapSection);
  if (!sectionBody) return false;

  const anchors = extractGapAnchorTerms(sectionBody);
  if (anchors.length === 0) return false;

  const planNorm = normalizeForMatch(planText);
  let hits = 0;
  for (const anchor of anchors) {
    if (anchor.length >= 3 && planNorm.includes(anchor)) hits += 1;
  }

  // 相关品类词：缺口有「休闲裤」、行动提「牛仔裤」等近义品类
  if (hits === 0) {
    const gapHasPants = /休闲裤|牛仔裤/.test(normalizeForMatch(sectionBody));
    const planHasPants = /休闲裤|牛仔裤/.test(planNorm);
    if (gapHasPants && planHasPants) hits += 1;
  }

  if (hits >= 2) return true;
  if (hits >= 1 && planHasActionIntent(planText)) return true;

  return false;
}

function extractActionLocateQuote(block: string): string | undefined {
  for (const line of block.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const cleaned = trimmed
      .replace(/^[-*•]\s*/, "")
      .replace(/^\d+\s*[\.、]\s*/, "")
      .replace(/\*+/g, "")
      .trim();
    if (cleaned.length >= 10) return cleaned.slice(0, 48);
  }
  return undefined;
}

function pushGranularityIssue(
  push: (issue: AiInputIssue) => void,
  block: string,
  fallbackReason?: string
) {
  if (!isGranularityInsufficient(block)) return;
  const actionIndex = parseActionIndex(block);
  const tag = extractTag(block);
  const missingLabel = extractMissingElement(block);
  push({
    category: "granularity",
    reason:
      fallbackReason ??
      (missingLabel
        ? `行动解法 ${actionIndex ?? "?"} 缺失【${missingLabel}】要素`
        : `行动解法 ${actionIndex ?? "?"} 颗粒度不足`),
    actionIndex: Number.isFinite(actionIndex) ? actionIndex : undefined,
    tag,
    quote: extractActionLocateQuote(block),
  });
}

function pushCausalityIssue(
  push: (issue: AiInputIssue) => void,
  step1GapSources: Map<string, string>,
  matchedGapTags: Set<string>,
  block: string,
  fallbackReason?: string
) {
  const tag = extractGapTag(block) ?? extractTag(block);
  if (!tag || !isCausalityMissText(block)) return;
  if (matchedGapTags.has(tag)) return;
  push({
    category: "causality",
    reason:
      block
        .split("\n")
        .map((l) => l.trim())
        .find((l) => l && /\[[^\]_]+_[^\]]+\]/.test(l))
        ?.replace(/^[-*•]\s*/, "") ??
      fallbackReason ??
      `缺口 ${tag} 未咬合`,
    tag,
    gapSection: extractGapSection(block) ?? step1GapSources.get(tag),
  });
}

function spanForGapSection(
  gapText: string,
  gapStart: number,
  sectionStartInGap: number,
  sectionEndInGap: number
): { start: number; end: number } {
  return { start: gapStart + sectionStartInGap, end: gapStart + sectionEndInGap };
}

/** 按标签或实体名在缺口分析中定位章节（标签通常不在 aiInput 原文中） */
function findGapByTag(
  gapText: string,
  gapStart: number,
  tag: string,
  gapSection?: string
): { start: number; end: number } | null {
  const direct = findTagSpan(gapText, gapStart, tag);
  if (direct) return direct;

  if (gapSection) {
    const bySection = findGapSectionSpan(gapText, gapStart, gapSection);
    if (bySection) return bySection;
  }

  const parts = parseTagLabel(tag);
  if (!parts) return null;

  // 有 step1 来源章节时不再模糊匹配，避免误标到其他维度（如渠道）
  if (gapSection) return null;

  const sections = listGapSections(gapText);
  if (sections.length === 0) return null;

  let best: GapSectionSlice | null = null;
  let bestScore = 0;
  for (const section of sections) {
    const score = scoreGapSection(section, parts.entity, parts.state);
    if (score > bestScore) {
      bestScore = score;
      best = section;
    }
  }
  if (best && bestScore > 0) {
    return spanForGapSection(gapText, gapStart, best.start, best.end);
  }

  // 兜底：按实体别名匹配 ## 标题
  for (const alias of entityHeaderAliases(parts.entity)) {
    const aliasEscaped = escapeRegExp(alias);
    const headerRe = new RegExp(`##\\s*${aliasEscaped}(?:\\([^)]*\\))?`, "i");
    const headerMatch = headerRe.exec(gapText);
    if (headerMatch?.index != null) {
      const sectionStart = headerMatch.index;
      const after = gapText.slice(sectionStart + 3);
      const nextRel = after.search(/\n##\s/);
      const sectionEnd = nextRel === -1 ? gapText.length : sectionStart + 3 + nextRel;
      return spanForGapSection(gapText, gapStart, sectionStart, sectionEnd);
    }
  }

  return null;
}

/** 从裁判 processDetails 中解析扣分/未满分问题 */
export function parseAiInputIssues(processDetails: string): AiInputIssue[] {
  if (!processDetails.trim()) return [];

  const text = normalizeRefereeText(processDetails);
  const step1GapSources = parseStep1GapSources(text);
  const issues: AiInputIssue[] = [];
  const seen = new Set<string>();

  const push = (issue: AiInputIssue) => {
    const key = [
      issue.category,
      issue.actionIndex ?? "",
      issue.tag ?? "",
      issue.gapSection ?? "",
      issue.quote ?? "",
      issue.reason,
    ].join("|");
    if (seen.has(key)) return;
    seen.add(key);
    issues.push(issue);
  };

  // 第五步：惩罚扣分明细（兼容旧版第四步打分输出）
  const penaltyBlock =
    text.split(/第五步|🏆/).pop() ?? text.split(/第四步|🏆/).pop() ?? text;
  for (const line of penaltyBlock.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (!isPenaltyDeductionLine(trimmed)) continue;

    if (/颗粒度|SMART|要素缺失|要素不齐全|要素不足|缺失\s*【?武器|缺失\s*【?时间|缺失\s*【?目标/.test(trimmed)) {
      if (/宝贝锦囊错配|武器错配/.test(trimmed) && !/颗粒度|SMART|要素缺失|要素不齐全|要素不足/.test(trimmed.replace(/宝贝锦囊错配|武器错配/g, ""))) {
        // 纯武器错配惩罚行，不计入颗粒度
      } else {
        for (const idx of parseActionIndexList(trimmed)) {
          push({
            category: "granularity",
            reason: `行动解法 ${idx} 颗粒度不足`,
            actionIndex: idx,
          });
        }
        pushGranularityIssue(push, trimmed, trimmed.replace(/^[-*•]\s*/, ""));
      }
      continue;
    }

    if (/美妆尺码错用|服饰尺码.*美妆|美妆.*尺码错用/.test(trimmed) && !/不扣分|无.*错用/.test(trimmed)) {
      for (const idx of parseActionIndexList(trimmed)) {
        push({
          category: "cosmetics_size_error",
          reason: trimmed.replace(/^[-*•]\s*/, ""),
          actionIndex: idx,
        });
      }
      push({
        category: "cosmetics_size_error",
        reason: trimmed.replace(/^[-*•]\s*/, ""),
        tag: extractTag(trimmed),
      });
      continue;
    }

    if (
      isWeaponMismatchAffirmative(trimmed) &&
      !/无.*错配|无.*惩罚|不扣分/.test(trimmed)
    ) {
      for (const idx of parseActionIndexList(trimmed)) {
        push({
          category: "weapon_mismatch",
          reason: trimmed.replace(/^[-*•]\s*/, ""),
          actionIndex: idx,
        });
      }
      push({
        category: "weapon_mismatch",
        reason: trimmed.replace(/^[-*•]\s*/, ""),
        tag: extractTag(trimmed),
      });
      continue;
    }

    if (/冗余|幻觉|无关|无法映射|无病呻吟/.test(trimmed) && !/不扣分|不扣除|非无病呻吟|不构成/.test(trimmed)) {
      push({
        category: "redundancy",
        reason: trimmed.replace(/^[-*•]\s*/, ""),
        tag: extractTag(trimmed),
        actionIndex: (() => {
          const m = trimmed.match(/行动解法\s*(\d+)|第\s*(\d+)\s*组/);
          const n = Number.parseInt(m?.[1] ?? m?.[2] ?? "", 10);
          return Number.isFinite(n) ? n : undefined;
        })(),
      });
      continue;
    }
  }

  // 第二步：要素不齐全的行动解法
  const step2Block = (() => {
    const parts = text.split(/第三步|🔍/);
    const head = parts[0] ?? text;
    const idx = head.search(/第二步|⚙️/);
    return idx >= 0 ? head.slice(idx) : head;
  })();

  const actionBlocks = step2Block.split(
    /(?=(?:^|\n)\s*(?:(?:\*\*)?行动(?:解法|方案)?\s*\d+(?:\*\*)?[:：]?|(?:行动解法|行动方案|解法)\s*\d+))/m
  );
  for (const block of actionBlocks) {
    pushGranularityIssue(push, block);
    if (isWeaponMismatchText(block)) {
      const actionIndex = parseActionIndex(block);
      push({
        category: "weapon_mismatch",
        reason:
          block
            .split("\n")
            .find((l) => isWeaponMismatchText(l))
            ?.trim() ?? "宝贝锦囊武器错配",
        actionIndex: Number.isFinite(actionIndex) ? actionIndex : undefined,
        tag: extractTag(block),
      });
    }
    if (isCosmeticsSizeMismatchText(block)) {
      const actionIndex = parseActionIndex(block);
      push({
        category: "cosmetics_size_error",
        reason:
          block
            .split("\n")
            .find((l) => isCosmeticsSizeMismatchText(l))
            ?.trim() ?? "美妆尺码错用",
        actionIndex: Number.isFinite(actionIndex) ? actionIndex : undefined,
        tag: extractTag(block),
      });
    }
  }

  // 第二步内嵌编号条目（部分模型直接按 1. 2. 列出校验结果）
  for (const block of step2Block.split(/(?=(?:^|\n)\s*\d+\s*[\.、]\s*)/m)) {
    if (!/武器|时间|目标|要素齐全|颗粒度/.test(block)) continue;
    pushGranularityIssue(push, block);
  }

  // 第三步：未咬合缺口（仅显式未命中，且排除已命中标签）
  const step3Block = (() => {
    const parts = text.split(/第四步|👤|🏆/);
    const head = parts[0] ?? text;
    const idx = head.search(/第三步|🔍/);
    return idx >= 0 ? head.slice(idx) : "";
  })();

  const matchedGapTags = parseStep3MatchedGapTags(step3Block);

  const step3Items = step3Block.split(/(?=(?:^|\n)\s*\d+[\.、]\s*)/m);
  for (const block of step3Items) {
    const mainLine =
      block
        .split("\n")
        .map((l) => l.trim())
        .find((l) => /^\d+[\.、]/.test(l)) ?? block.trim();
    pushCausalityIssue(push, step1GapSources, matchedGapTags, mainLine);
  }

  for (const block of step3Block.split(/(?=(?:^|\n)\s*[-*•]\s*)/m)) {
    const trimmed = block.trim();
    if (!trimmed || !isCausalityMissText(trimmed)) continue;
    pushCausalityIssue(push, step1GapSources, matchedGapTags, trimmed);
  }

  for (const line of step3Block.split("\n")) {
    const trimmed = line.trim();
    if (!/\[[^\]_]+_[^\]]+\]/.test(trimmed)) continue;
    if (/武器错配/.test(trimmed) && isCausalityMissText(trimmed)) {
      const tag = extractGapTag(trimmed) ?? extractTag(trimmed);
      if (tag && !matchedGapTags.has(tag)) {
        push({
          category: "weapon_mismatch",
          reason: trimmed.replace(/^[-*•]\s*/, ""),
          tag,
          gapSection: extractGapSection(trimmed) ?? step1GapSources.get(tag),
        });
      }
      continue;
    }
    if (!isCausalityMissText(trimmed)) continue;
    pushCausalityIssue(push, step1GapSources, matchedGapTags, trimmed);
  }

  for (const idx of parseGranularityActionIndices(text)) {
    push({
      category: "granularity",
      reason: `行动解法 ${idx} 颗粒度不足`,
      actionIndex: idx,
    });
  }

  return issues.filter(
    (issue) =>
      issue.category !== "causality" ||
      (!!issue.tag && !matchedGapTags.has(issue.tag))
  );
}

export type AiInputDisplaySection = {
  key: "gap" | "plan" | "humanPlan";
  title: string;
  bodyStart: number;
  bodyEnd: number;
};

type AiInputSectionKey = AiInputDisplaySection["key"];

const AI_INPUT_SECTION_DEFS: ReadonlyArray<{
  key: AiInputSectionKey;
  title: string;
  pattern: RegExp;
}> = [
  { key: "plan", title: "AI 行动计划", pattern: /\[AI_行动计划\]\s*[:：]/ },
  { key: "gap", title: "AI 缺口分析", pattern: /\[AI_缺口分析\]\s*[:：]/ },
  { key: "humanPlan", title: "人工行动计划", pattern: /\[人工_行动计划\]\s*[:：]/ },
];

function findAiInputSectionBounds(aiInput: string): Partial<
  Record<AiInputSectionKey, { bodyStart: number; bodyEnd: number }>
> {
  const markers = AI_INPUT_SECTION_DEFS.flatMap((def) => {
    const match = aiInput.match(def.pattern);
    if (match?.index == null) return [];
    return [
      {
        key: def.key,
        markerStart: match.index,
        bodyStart: match.index + match[0].length,
      },
    ];
  }).sort((a, b) => a.markerStart - b.markerStart);

  const bounds: Partial<Record<AiInputSectionKey, { bodyStart: number; bodyEnd: number }>> = {};
  markers.forEach((marker, index) => {
    bounds[marker.key] = {
      bodyStart: marker.bodyStart,
      bodyEnd: markers[index + 1]?.markerStart ?? aiInput.length,
    };
  });
  return bounds;
}

/** 解析 aiInput 的展示分段（AI 行动计划置顶） */
export function parseAiInputDisplaySections(aiInput: string): AiInputDisplaySection[] {
  const bounds = findAiInputSectionBounds(aiInput);
  return AI_INPUT_SECTION_DEFS.flatMap((def) => {
    const section = bounds[def.key];
    if (!section) return [];
    return [
      {
        key: def.key,
        title: def.title,
        bodyStart: section.bodyStart,
        bodyEnd: section.bodyEnd,
      },
    ];
  });
}

function splitAiInputSections(aiInput: string): {
  gapStart: number;
  gapText: string;
  planStart: number;
  planText: string;
} {
  const bounds = findAiInputSectionBounds(aiInput);
  const gap = bounds.gap;
  const plan = bounds.plan;

  return {
    gapStart: gap?.bodyStart ?? 0,
    gapText: gap ? aiInput.slice(gap.bodyStart, gap.bodyEnd) : "",
    planStart: plan?.bodyStart ?? aiInput.length,
    planText: plan ? aiInput.slice(plan.bodyStart, plan.bodyEnd) : "",
  };
}

function splitNumberedItems(text: string): Array<{ index: number; start: number; end: number }> {
  const re = /(?:^|\n)\s*(\d+)\s*[\.、]\s*/g;
  const matches = [...text.matchAll(re)];
  if (matches.length === 0) return [];

  return matches.map((m, i) => {
    const start = m.index! + m[0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index! : text.length;
    return { index: Number.parseInt(m[1], 10), start, end };
  });
}

function findNumberedActionSpan(
  text: string,
  baseOffset: number,
  actionIndex: number
): { start: number; end: number } | null {
  const item = splitNumberedItems(text).find((p) => p.index === actionIndex);
  if (!item) return null;
  return { start: baseOffset + item.start, end: baseOffset + item.end };
}

function findActionByQuoteInSection(
  text: string,
  baseOffset: number,
  quote: string
): { start: number; end: number } | null {
  const idx = text.indexOf(quote);
  if (idx === -1) return null;
  const lineStart = text.lastIndexOf("\n", idx) + 1;
  const nextNumber = text.slice(idx).search(/\n\s*\d+\s*[\.、]\s*/);
  const end = nextNumber === -1 ? text.length : idx + nextNumber;
  return { start: baseOffset + lineStart, end: baseOffset + end };
}

function findTagSpan(text: string, baseOffset: number, tag: string): { start: number; end: number } | null {
  const idx = text.indexOf(tag);
  if (idx === -1) return null;
  return { start: baseOffset + idx, end: baseOffset + idx + tag.length };
}

function findGapSectionSpan(
  gapText: string,
  gapStart: number,
  sectionTitle: string
): { start: number; end: number } | null {
  const titleCore = sectionTitle.split("(")[0]?.trim();
  if (!titleCore) return null;

  const headerRe = new RegExp(`##\\s*${titleCore.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i");
  const match = headerRe.exec(gapText);
  if (!match || match.index == null) return null;

  const start = gapStart + match.index;
  const after = gapText.slice(match.index + 3);
  const nextRel = after.search(/\n##\s/);
  const end = nextRel === -1 ? gapStart + gapText.length : start + 3 + nextRel;
  return { start, end };
}

function findQuoteSpan(aiInput: string, quote: string): { start: number; end: number } | null {
  if (!quote || quote.length < 4) return null;
  const idx = aiInput.indexOf(quote);
  if (idx === -1) return null;
  return { start: idx, end: idx + quote.length };
}

const HIGHLIGHT_CATEGORY_PRIORITY: Record<AiInputHighlightCategory, number> = {
  cosmetics_size_error: 5,
  weapon_mismatch: 4,
  causality: 3,
  granularity: 2,
  redundancy: 1,
};

function mergeHighlightCategory(
  a: AiInputHighlightCategory,
  b: AiInputHighlightCategory
): AiInputHighlightCategory {
  return HIGHLIGHT_CATEGORY_PRIORITY[a] >= HIGHLIGHT_CATEGORY_PRIORITY[b] ? a : b;
}

function mergeSpans(spans: AiInputHighlightSpan[]): AiInputHighlightSpan[] {
  if (spans.length === 0) return [];
  const sorted = [...spans].sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: AiInputHighlightSpan[] = [];

  for (const span of sorted) {
    const last = merged[merged.length - 1];
    if (!last || span.start >= last.end) {
      merged.push({ ...span });
      continue;
    }
    last.end = Math.max(last.end, span.end);
    last.category = mergeHighlightCategory(span.category, last.category);
    if (span.category === last.category && span.reason.length > last.reason.length) {
      last.reason = span.reason;
    } else if (HIGHLIGHT_CATEGORY_PRIORITY[span.category] > HIGHLIGHT_CATEGORY_PRIORITY[last.category]) {
      last.reason = span.reason;
    }
  }
  return merged;
}

/** 将扣分问题映射到 aiInput 文本区间 */
export function resolveAiInputHighlights(
  aiInput: string,
  processDetails: string,
  finalScore?: string,
  options?: { storeCategory?: string; scoreStatus?: ScoreStatus }
): AiInputHighlightSpan[] {
  if (!aiInput.trim()) return [];

  const status = options?.scoreStatus;
  if (status === "pending" || status === "processing") return [];
  if (!processDetails.trim()) return [];

  const { gapStart, gapText, planStart, planText } = splitAiInputSections(aiInput);
  const score = parseScore(finalScore ?? "");
  const cosmeticsSizeChecksEnabled = shouldCheckCosmeticsApparelSize(
    options?.storeCategory ?? "",
    gapText
  );

  let refereeIssues: AiInputIssue[] = processDetails.trim() ? parseAiInputIssues(processDetails) : [];
  if (!cosmeticsSizeChecksEnabled) {
    refereeIssues = refereeIssues.filter((i) => i.category !== "cosmetics_size_error");
  }
  refereeIssues = refereeIssues.filter(
    (issue) =>
      issue.category !== "weapon_mismatch" || isConfirmedWeaponMismatchIssue(issue, planText)
  );

  const hardRuleIssues = collectHardRuleIssues(gapText, planText, options);

  // 满分：不展示裁判正文误解析的高亮，但保留计划原文可确定的硬规则（如宝贝锦囊+新客策略）
  let issues: AiInputIssue[] =
    score !== null && score >= FULL_SCORE ? [...hardRuleIssues] : [...refereeIssues];

  const seen = new Set(
    issues.map((i) => `${i.category}|${i.actionIndex ?? ""}|${i.gapSection ?? ""}|${i.tag ?? ""}`)
  );
  for (const inferred of hardRuleIssues) {
    if (score !== null && score >= FULL_SCORE) continue;
    const key = `${inferred.category}|${inferred.actionIndex ?? ""}|${inferred.gapSection ?? ""}|${inferred.tag ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    issues.push(inferred);
  }

  const weaponMismatchActions = new Set(
    issues
      .filter((i) => i.category === "weapon_mismatch" && i.actionIndex != null)
      .map((i) => i.actionIndex as number)
  );

  const spans: AiInputHighlightSpan[] = [];

  for (const issue of issues) {
    if (
      issue.category === "granularity" &&
      issue.actionIndex != null &&
      weaponMismatchActions.has(issue.actionIndex)
    ) {
      continue;
    }
    if (issue.category === "granularity" && issue.actionIndex != null) {
      const block = getPlanItemBlock(planText, issue.actionIndex);
      if (block && planItemIsSmartComplete(block)) continue;
    }
    if (
      issue.category === "causality" &&
      actionPlanCoversGap(gapText, planText, issue.tag, issue.gapSection)
    ) {
      continue;
    }

    let located: { start: number; end: number } | null = null;
    const inPlan =
      issue.category === "granularity" ||
      issue.category === "redundancy" ||
      issue.category === "weapon_mismatch" ||
      issue.category === "cosmetics_size_error";

    if (issue.quote) {
      if (inPlan) {
        located =
          findQuoteSpan(planText, planStart, issue.quote) ??
          findActionByQuoteInSection(planText, planStart, issue.quote);
      } else {
        located = findQuoteSpan(aiInput, issue.quote);
      }
    }

    if (!located && issue.actionIndex != null && inPlan) {
      located = findNumberedActionSpan(planText, planStart, issue.actionIndex);
    }

    if (!located && issue.tag) {
      if (inPlan) {
        located = findTagSpan(planText, planStart, issue.tag);
      } else if (issue.category === "causality" || issue.category === "weapon_mismatch") {
        located = findGapByTag(gapText, gapStart, issue.tag, issue.gapSection);
      }
    }

    if (
      !located &&
      issue.category === "weapon_mismatch" &&
      /宝贝锦囊/.test(planText)
    ) {
      const quote = findWeaponQuoteInPlan(planText);
      if (quote) {
        located =
          findQuoteSpan(planText, planStart, quote) ??
          findActionByQuoteInSection(planText, planStart, quote);
      }
    }

    // 宝贝锦囊错配必须能定位到计划中含「宝贝锦囊」的原文，不得仅高亮缺口「新客」章节
    if (!located && issue.category === "causality" && issue.gapSection) {
      located = findGapSectionSpan(gapText, gapStart, issue.gapSection);
    }

    if (!located) continue;

    spans.push({
      start: located.start,
      end: located.end,
      category: issue.category,
      reason: issue.reason,
    });
  }

  // 兜底：裁判输出未解析到具体条目，但行动计划中缺少「武器：」字段
  const shouldInferMissingWeapon =
    processDetailsHasGranularityPenalty(processDetails) ||
    (score !== null &&
      score < FULL_SCORE &&
      /第二步|惩罚|颗粒度|武器|SMART|要素齐全/.test(normalizeRefereeText(processDetails)));

  if (
    !spans.some((s) => s.category === "granularity") &&
    shouldInferMissingWeapon
  ) {
    for (const idx of detectPlanItemsMissingWeapon(planText)) {
      const located = findNumberedActionSpan(planText, planStart, idx);
      if (!located) continue;
      spans.push({
        start: located.start,
        end: located.end,
        category: "granularity",
        reason: `行动 ${idx} 缺少「武器」字段（无营销武器）`,
      });
    }
  }

  return mergeSpans(spans);
}

export const AI_INPUT_HIGHLIGHT_LABEL: Record<AiInputHighlightCategory, string> = {
  granularity: "颗粒度不足",
  causality: "缺口未咬合",
  redundancy: "冗余/幻觉",
  weapon_mismatch: "宝贝锦囊错配",
  cosmetics_size_error: "美妆尺码错用",
};

export const AI_INPUT_HIGHLIGHT_CLASS: Record<AiInputHighlightCategory, string> = {
  granularity: "rounded-sm bg-rose-500/30 px-0.5 ring-1 ring-rose-400/50",
  causality: "rounded-sm bg-amber-400/30 px-0.5 ring-1 ring-amber-500/45",
  redundancy: "rounded-sm bg-violet-500/25 px-0.5 ring-1 ring-violet-400/45",
  weapon_mismatch: "rounded-sm bg-orange-500/30 px-0.5 ring-1 ring-orange-400/55",
  cosmetics_size_error: "rounded-sm bg-fuchsia-500/30 px-0.5 ring-1 ring-fuchsia-400/55",
};
