import { getSortedStandardWeaponNames } from "@/app/lib/marketing-weapon-names";
import type { PlanWeaponMappingItem } from "./types";

/** 口语/业务表述 → 知识库标准武器（按短语长度降序匹配） */
const WEAPON_PHRASE_ALIASES: Array<{ weapon: string; phrases: string[] }> = [
  {
    weapon: "分佣",
    phrases: ["设置加磅", "加磅设置", "佣金加磅", "佣金加码", "加磅激励", "加磅"],
  },
  {
    weapon: "喵街资源位（天天双11、超值闪购、直播）",
    phrases: ["天天拼团", "拼团栏目", "天天双11", "超值闪购"],
  },
  {
    weapon: "货品打折降价",
    phrases: [
      "与供应商协商阶梯降价",
      "供应商协商阶梯降价",
      "协商阶梯降价",
      "阶梯降价",
      "货品打折降价",
      "货品打折",
      "打折降价",
    ],
  },
  {
    weapon: "到柜礼（扭蛋机投放到柜礼，品牌券等，喵街投放七巧板）",
    phrases: [
      "派样机权益",
      "派样机",
      "派样权益",
      "派样",
      "扭蛋机",
      "到柜礼",
      "七巧板",
    ],
  },
  {
    weapon: "宝贝锦囊",
    phrases: ["宝贝锦囊", "锦囊"],
  },
  {
    weapon: "畅销款补货",
    phrases: ["畅销款补货", "5折引流款", "引流款到店", "引流款", "畅销款"],
  },
  {
    weapon: "新品补货",
    phrases: ["新品补货", "新品到货", "新品"],
  },
  {
    weapon: "品类互粉",
    phrases: ["品类互粉", "互粉纳新", "互粉"],
  },
  {
    weapon: "邻里莲荷",
    phrases: ["邻里莲荷", "邻里联合", "邻里", "莲荷"],
  },
];

/** 知识库标准武器名（按长度降序，便于最长匹配） */
export function getStandardWeaponNames(): string[] {
  return getSortedStandardWeaponNames();
}

export function mergeWeaponHits(...lists: string[][]): string[] {
  const out: string[] = [];
  for (const list of lists) {
    for (const w of list) {
      if (w && !out.includes(w)) out.push(w);
    }
  }
  return out;
}

/** 从业务别名短语匹配标准武器 */
export function extractWeaponsFromPhraseAliases(text: string, weaponNames?: string[]): string[] {
  const allowed = new Set(weaponNames ?? getStandardWeaponNames());
  const found: string[] = [];
  const sorted = [...WEAPON_PHRASE_ALIASES].sort((a, b) => {
    const maxA = Math.max(...a.phrases.map((p) => p.length));
    const maxB = Math.max(...b.phrases.map((p) => p.length));
    return maxB - maxA;
  });

  for (const { weapon, phrases } of sorted) {
    if (!allowed.has(weapon)) continue;
    const sortedPhrases = [...phrases].sort((a, b) => b.length - a.length);
    if (sortedPhrases.some((p) => text.includes(p)) && !found.includes(weapon)) {
      found.push(weapon);
    }
  }
  return found;
}

/** 从一段文本中提取知识库内出现的标准武器名（含别名） */
export function extractWeaponsFromText(text: string, weaponNames?: string[]): string[] {
  const names = weaponNames ?? getStandardWeaponNames();
  const fromNames: string[] = [];
  let remaining = text;
  for (const weapon of names) {
    if (remaining.includes(weapon) && !fromNames.includes(weapon)) {
      fromNames.push(weapon);
      remaining = remaining.replace(weapon, "");
    }
  }
  return mergeWeaponHits(fromNames, extractWeaponsFromPhraseAliases(text, names));
}

/** 将 LLM 返回的武器名归一化为知识库标准名 */
export function normalizeWeaponNames(raw: string[], weaponNames?: string[]): string[] {
  const names = weaponNames ?? getStandardWeaponNames();
  const out: string[] = [];
  for (const item of raw) {
    const t = item.trim();
    if (!t) continue;
    const exact = names.find((n) => n === t);
    if (exact && !out.includes(exact)) {
      out.push(exact);
      continue;
    }
    const partial = names.find((n) => t.includes(n) || n.includes(t));
    if (partial && !out.includes(partial)) out.push(partial);
    if (t === "加磅" || t.includes("加磅")) {
      const fenYong = names.find((n) => n === "分佣");
      if (fenYong && !out.includes(fenYong)) out.push(fenYong);
    }
  }
  return out;
}

const SUB_ACTION_MARKER = /[（(]\s*\d+\s*[）)]\s*/g;

/** 将「3、引流：（1）…（2）…」拆成两条子行动 */
export function splitSubActionsFromBlock(block: string): string[] {
  const trimmed = block.trim();
  if (!trimmed) return [];

  const markers = [...trimmed.matchAll(SUB_ACTION_MARKER)];
  if (markers.length < 2) return [trimmed];

  const header = trimmed.slice(0, markers[0].index ?? 0).trim();
  const parts: string[] = [];

  for (let i = 0; i < markers.length; i++) {
    const m = markers[i];
    const subNum = m[0].replace(/\D/g, "") || String(i + 1);
    const start = (m.index ?? 0) + m[0].length;
    const end =
      i + 1 < markers.length ? (markers[i + 1].index ?? trimmed.length) : trimmed.length;
    const body = trimmed.slice(start, end).trim().replace(/[；;]\s*$/, "");
    if (!body) continue;
    const prefix = header ? `${header}（${subNum}）` : `（${subNum}）`;
    parts.push(`${prefix}${body}`);
  }

  return parts.length ? parts : [trimmed];
}

function flattenBlocksWithSubActions(blocks: string[]): string[] {
  return blocks.flatMap((b) => splitSubActionsFromBlock(b));
}

/** 按序号切分行动计划块（stub 规则用） */
export function splitPlanIntoActionBlocks(planText: string): string[] {
  const text = planText.trim();
  if (!text) return [];

  const lines = text.split(/\n+/);
  const blocks: string[] = [];
  let current: string[] = [];

  const isNewAction = (line: string) =>
    /^\s*(?:\d+[、](?!\d)|\d+[．)]\s*|-\s*武器\s*[:：])/.test(line) ||
    /^\s*行动\s*\d+/i.test(line);

  for (const line of lines) {
    if (isNewAction(line) && current.length > 0) {
      blocks.push(current.join("\n").trim());
      current = [line];
    } else {
      current.push(line);
    }
  }
  if (current.length) blocks.push(current.join("\n").trim());

  let result: string[];
  if (blocks.length <= 1 && text.length > 0) {
    const byNumber = text.split(/(?=\d+[、])/).map((s) => s.trim()).filter(Boolean);
    result = byNumber.length > 1 ? byNumber : [text];
  } else {
    result = blocks.filter(Boolean);
  }

  return flattenBlocksWithSubActions(result);
}

/** 若单条映射含（1）（2）子项，拆成多条并各自匹配武器 */
export function expandPlanWeaponMappingsBySubActions(
  mappings: PlanWeaponMappingItem[],
  weaponNames?: string[]
): PlanWeaponMappingItem[] {
  const names = weaponNames ?? getStandardWeaponNames();
  const out: PlanWeaponMappingItem[] = [];

  for (const m of mappings) {
    const subs = splitSubActionsFromBlock(m.actionQuote || m.actionSummary);
    if (subs.length <= 1) {
      out.push(m);
      continue;
    }

    for (let i = 0; i < subs.length; i++) {
      const quote = subs[i];
      const subLabel = quote.match(/[（(]\s*(\d+)\s*[）)]/)?.[1] ?? String(i + 1);
      const weapons = mergeWeaponHits(
        normalizeWeaponNames(
          m.weapons.filter((w) => quote.includes(w)),
          names
        ),
        extractWeaponsFromText(quote, names)
      );
      const summaryBase = m.actionSummary.replace(/[（(]\s*\d+\s*[）)]/g, "").trim();
      out.push({
        ...m,
        actionSummary:
          summaryBase.length > 0
            ? `${summaryBase}（${subLabel}）`
            : quote.replace(/\s+/g, " ").trim().slice(0, 40),
        actionQuote: quote,
        weapons,
        goals: undefined,
        reasoning: weapons.length
          ? `子项（${subLabel}）：${m.reasoning ?? "关键词/别名匹配"}`
          : m.reasoning,
      });
    }
  }

  return out;
}

function getWeaponSegmentPhrases(weapon: string, weaponNames?: string[]): string[] {
  const fromAliases = WEAPON_PHRASE_ALIASES.find((a) => a.weapon === weapon)?.phrases ?? [];
  return [...new Set([weapon, ...fromAliases])];
}

function splitQuoteIntoSegments(quote: string): string[] {
  return quote
    .split(/[、；;\n]|(?<=[，,])(?=跟进|完成|利用|设置)/)
    .map((s) => s.trim().replace(/^[，,]\s*/, "").replace(/^\d+[、.)]\s*/, ""))
    .filter(Boolean);
}

function scoreSegmentForWeapon(segment: string, phrases: string[]): number {
  let score = 0;
  for (const phrase of phrases) {
    if (phrase && segment.includes(phrase)) score += phrase.length * 2;
  }
  return score;
}

function findWeaponPhraseSpan(
  quote: string,
  weapon: string,
  phrases: string[]
): { phrase: string; start: number; end: number } | null {
  const sorted = [...phrases].sort((a, b) => b.length - a.length);
  for (const rawPhrase of sorted) {
    const idx = quote.indexOf(rawPhrase);
    if (idx < 0) continue;

    let start = idx;
    let phrase = rawPhrase;
    const before = quote.slice(0, idx);
    const modMatch = before.match(/([\u4e00-\u9fa5]{2,10})$/);
    if (
      modMatch &&
      !/(利用|借助|通过|结合|及|和|与)$/.test(modMatch[1]) &&
      !quote.slice(start - modMatch[1].length, start).includes("、")
    ) {
      start = idx - modMatch[1].length;
      phrase = modMatch[1] + rawPhrase;
    }
    return { phrase, start, end: start + phrase.length };
  }
  return null;
}

/** 「利用 A、B 共同跟进…」类并列武器列表：每武器保留前缀 + 自身 + 共用后缀 */
function tryBuildFromWeaponList(
  quote: string,
  weapon: string,
  allWeapons: string[],
  weaponNames?: string[]
): string | null {
  const spans = allWeapons
    .map((w) => {
      const span = findWeaponPhraseSpan(quote, w, getWeaponSegmentPhrases(w, weaponNames));
      return span ? { weapon: w, ...span } : null;
    })
    .filter((s): s is { weapon: string; phrase: string; start: number; end: number } => s != null)
    .sort((a, b) => a.start - b.start);

  if (spans.length < 2) return null;

  for (let i = 0; i < spans.length - 1; i++) {
    const between = quote.slice(spans[i].end, spans[i + 1].start);
    if (!/^[、，,\s]*$/.test(between)) return null;
  }

  const suffix = quote.slice(spans[spans.length - 1].end).replace(/^[、，,\s]+/, "").trim();
  if (!suffix) return null;

  const hit = spans.find((s) => s.weapon === weapon);
  if (!hit) return null;

  const prefix = quote.slice(0, spans[0].start).trim();
  return [prefix, hit.phrase, suffix].filter(Boolean).join("");
}

/** 为单个武器从行动原文截取相关片段（无匹配片段时回退全文） */
export function buildActionQuoteForWeapon(
  quote: string,
  weapon: string,
  allWeapons: string[],
  weaponNames?: string[]
): string {
  const fromList = tryBuildFromWeaponList(quote, weapon, allWeapons, weaponNames);
  if (fromList) return fromList;

  const segments = splitQuoteIntoSegments(quote);
  if (segments.length <= 1) return quote;

  const phraseMap = new Map(
    allWeapons.map((w) => [w, getWeaponSegmentPhrases(w, weaponNames)])
  );
  const assigned = new Map<string, string[]>();
  for (const w of allWeapons) assigned.set(w, []);
  const shared: string[] = [];

  for (const seg of segments) {
    const scores = allWeapons.map((w) => ({
      w,
      score: scoreSegmentForWeapon(seg, phraseMap.get(w) ?? [w]),
    }));
    const maxScore = Math.max(...scores.map((s) => s.score), 0);
    if (maxScore === 0) {
      shared.push(seg);
      continue;
    }
    for (const { w, score } of scores) {
      if (score === maxScore) assigned.get(w)!.push(seg);
    }
  }

  const hasSpecific = [...assigned.values()].some((parts) => parts.length > 0);
  const weaponParts = assigned.get(weapon) ?? [];
  if (weaponParts.length) {
    return weaponParts.join("、");
  }
  if (!hasSpecific && shared.length) {
    return shared.join("、");
  }
  return quote;
}

/** 一条 mapping 含多个武器时，按武器拆成多条并分配原文片段 */
export function expandPlanWeaponMappingsByWeapons(
  mappings: PlanWeaponMappingItem[],
  weaponNames?: string[]
): PlanWeaponMappingItem[] {
  const names = weaponNames ?? getStandardWeaponNames();
  const out: PlanWeaponMappingItem[] = [];

  for (const m of mappings) {
    const weapons = m.weapons.filter(Boolean);
    if (weapons.length <= 1) {
      out.push(m);
      continue;
    }

    const quote = m.actionQuote || m.actionSummary;
    for (const weapon of weapons) {
      const segmentQuote = buildActionQuoteForWeapon(quote, weapon, weapons, names);
      const shortLabel =
        weapon.length <= 10
          ? weapon
          : weapon.includes("到柜礼")
            ? "到柜礼"
            : weapon.slice(0, 10);
      out.push({
        ...m,
        actionSummary: m.actionSummary.includes(shortLabel)
          ? m.actionSummary
          : `${m.actionSummary.replace(/[；;]\s*$/, "")}（${shortLabel}）`,
        actionQuote: segmentQuote,
        weapons: [weapon],
        goals: undefined,
        reasoning: m.reasoning
          ? `按武器拆条：${weapon}；${m.reasoning}`
          : `按武器拆条：${weapon}`,
      });
    }
  }

  return out.map((m, i) => ({ ...m, actionIndex: i + 1 }));
}
