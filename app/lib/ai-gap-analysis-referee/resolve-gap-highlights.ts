import type { ScoreStatus } from "@/app/lib/ai-gap-analysis-referee/types";

export type GapHighlightCategory =
  | "gap_tag"
  | "semantic_hit"
  | "semantic_miss"
  | "redundancy";

export type GapHighlightSpan = {
  start: number;
  end: number;
  category: GapHighlightCategory;
  reason: string;
};

export type GapInputSection = {
  key: "human_gap" | "human_plan" | "ai_gap";
  title: string;
  bodyStart: number;
  bodyEnd: number;
};

export const GAP_HIGHLIGHT_CLASS: Record<GapHighlightCategory, string> = {
  gap_tag: "rounded-sm bg-emerald-500/25 ring-1 ring-emerald-400/40",
  semantic_hit: "rounded-sm bg-sky-500/25 ring-1 ring-sky-400/40",
  semantic_miss: "rounded-sm bg-amber-500/30 ring-1 ring-amber-400/50",
  redundancy: "rounded-sm bg-rose-500/25 ring-1 ring-rose-400/40",
};

export const GAP_HIGHLIGHT_LABEL: Record<GapHighlightCategory, string> = {
  gap_tag: "意图标签",
  semantic_hit: "语义命中",
  semantic_miss: "语义未命中",
  redundancy: "冗余标签",
};

const SECTION_MARKERS: Array<{ key: GapInputSection["key"]; title: string; pattern: RegExp }> = [
  { key: "human_gap", title: "人工缺口分析", pattern: /\[人工缺口分析\]\s*[:：]?/ },
  { key: "human_plan", title: "人工行动计划", pattern: /\[人工行动计划\]\s*[:：]?/ },
  { key: "ai_gap", title: "AI 缺口分析", pattern: /\[AI_缺口分析\]\s*[:：]?/ },
];

export function parseGapInputSections(aiInput: string): GapInputSection[] {
  const hits: Array<{ key: GapInputSection["key"]; title: string; index: number; len: number }> = [];

  for (const marker of SECTION_MARKERS) {
    const match = aiInput.match(marker.pattern);
    if (match?.index != null) {
      hits.push({
        key: marker.key,
        title: marker.title,
        index: match.index,
        len: match[0].length,
      });
    }
  }

  hits.sort((a, b) => a.index - b.index);

  return hits.map((hit, i) => ({
    key: hit.key,
    title: hit.title,
    bodyStart: hit.index + hit.len,
    bodyEnd: i + 1 < hits.length ? hits[i + 1].index : aiInput.length,
  }));
}

function extractBracketTags(text: string): string[] {
  const tags = new Set<string>();
  for (const m of text.matchAll(/\[([^\[\]\n]{2,40}_[^\[\]\n]{1,30})\]/g)) {
    tags.add(`[${m[1]}]`);
  }
  return [...tags];
}

function extractFirstTag(line: string): string | null {
  const m = line.match(/\[([^\[\]\n]{2,40}_[^\[\]\n]{1,30})\]/);
  return m ? `[${m[1]}]` : null;
}

function findSpan(
  text: string,
  baseOffset: number,
  needle: string,
  category: GapHighlightCategory,
  reason: string
): GapHighlightSpan | null {
  if (!needle || needle.length < 2) return null;
  const idx = text.indexOf(needle);
  if (idx === -1) return null;
  return { start: baseOffset + idx, end: baseOffset + idx + needle.length, category, reason };
}

function mergeSpans(spans: GapHighlightSpan[]): GapHighlightSpan[] {
  if (spans.length === 0) return [];
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const merged: GapHighlightSpan[] = [];
  for (const span of sorted) {
    const last = merged[merged.length - 1];
    if (!last || span.start >= last.end) {
      merged.push({ ...span });
      continue;
    }
    last.end = Math.max(last.end, span.end);
    if (span.reason.length > last.reason.length) last.reason = span.reason;
  }
  return merged;
}

function extractStep3Block(processDetails: string): string {
  const text = processDetails.replace(/\*\*/g, "");
  const parts = text.split(/第四步|🏆/);
  const head = parts[0] ?? text;
  const idx = head.search(/第三步|🔍/);
  return idx >= 0 ? head.slice(idx) : "";
}

function isSemanticHitLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || !/\[[^\]_]+_[^\]]+\]/.test(trimmed)) return false;
  if (/未命中|未匹配|Missed/i.test(trimmed)) return false;
  return /同义匹配|因果映射|映射类型|(?:\(命中\)|（命中）)/.test(trimmed);
}

function isSemanticMissLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || !/\[[^\]_]+_[^\]]+\]/.test(trimmed)) return false;
  if (/(?:\(命中\)|（命中）)/.test(trimmed) && !/未命中/.test(trimmed)) return false;
  if (/同义匹配|因果映射/.test(trimmed) && !/未命中/.test(trimmed)) return false;
  return /未命中|未匹配|Missed/i.test(trimmed);
}

function parseStep3MatchedAiTags(step3Block: string): Set<string> {
  const matched = new Set<string>();
  for (const line of step3Block.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || !isSemanticHitLine(trimmed)) continue;
    const tag = extractFirstTag(trimmed);
    if (tag) matched.add(tag);
  }
  return matched;
}

function parseStep3MissedAiTags(processDetails: string): Array<{ tag: string; reason: string }> {
  const step3 = extractStep3Block(processDetails);
  if (!step3.trim()) return [];

  const matched = parseStep3MatchedAiTags(step3);
  const missed: Array<{ tag: string; reason: string }> = [];
  const seen = new Set<string>();

  for (const line of step3.split("\n")) {
    const trimmed = line.trim();
    if (!isSemanticMissLine(trimmed)) continue;
    const tag = extractFirstTag(trimmed);
    if (!tag || matched.has(tag) || seen.has(tag)) continue;
    seen.add(tag);
    missed.push({
      tag,
      reason: trimmed.replace(/^[-*•\d.、\s]+/, "").slice(0, 120),
    });
  }

  return missed;
}

function parseTagLabel(tag: string): { entity: string; state: string } | null {
  const m = tag.match(/^\[([^\]_]+)_([^\]]+)\]$/);
  if (!m) return null;
  return { entity: m[1].trim(), state: m[2].trim() };
}

function entityHeaderAliases(entity: string): string[] {
  const aliases = new Set<string>();

  const addPart = (part: string) => {
    const p = part.trim();
    if (!p) return;
    aliases.add(p);
    if (p.startsWith("核心") && p.length > 2) aliases.add(p.slice(2));
    if (p.endsWith("品类")) {
      aliases.add("品类");
      aliases.add("货");
      aliases.add("货品");
    }
    if (p.includes("新客")) aliases.add("新客");
    if (p.includes("老客")) aliases.add("老客");
    if (p.includes("客流")) {
      aliases.add("客流");
      aliases.add("渠道");
    }
    if (p.includes("导购")) {
      aliases.add("导购");
      aliases.add("人");
    }
    if (p.includes("毛利")) aliases.add("毛利");
    if (p.includes("活动") || p.includes("营销")) aliases.add("活动");
  };

  for (const part of entity.split(/[/、]/)) addPart(part);
  if (aliases.size === 0) addPart(entity);

  return [...aliases].filter(Boolean);
}

function stateMatchKeywords(state: string): string[] {
  const kws = new Set<string>([state]);
  if (state.includes("流失")) {
    kws.add("流失");
    kws.add("下跌");
    kws.add("下降");
    kws.add("减少");
  }
  if (state.includes("下滑") || state.includes("下降")) {
    kws.add("下滑");
    kws.add("下降");
    kws.add("降低");
    kws.add("下跌");
    kws.add("受阻");
  }
  if (state.includes("波动")) {
    kws.add("波动");
    kws.add("不稳");
    kws.add("起伏");
  }
  if (state.includes("断码") || state.includes("缺货")) {
    kws.add("断码");
    kws.add("缺货");
    kws.add("库存");
  }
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
  if (entityScore === 0) return 0;

  let score = entityScore;
  for (const kw of stateMatchKeywords(state)) {
    if (section.body.includes(kw)) score += 1;
  }
  return score;
}

function findBestSentenceSpan(
  sectionBody: string,
  sectionStart: number,
  entity: string,
  state: string
): { start: number; end: number } | null {
  const sentences = sectionBody.split(/(?<=[。；\n])/);
  let cursor = sectionStart;
  let best: { start: number; end: number; score: number } | null = null;

  for (const sentence of sentences) {
    const trimmed = sentence.trim();
    const start = cursor;
    const end = cursor + sentence.length;
    cursor = end;

    if (!trimmed) continue;

    let score = 0;
    for (const alias of entityHeaderAliases(entity)) {
      if (trimmed.includes(alias)) score += 3;
    }
    for (const kw of stateMatchKeywords(state)) {
      if (trimmed.includes(kw)) score += 2;
    }
    if (score === 0) continue;
    if (!best || score > best.score) {
      best = { start, end, score };
    }
  }

  return best ? { start: best.start, end: best.end } : null;
}

/** 将 AI 标签映射到 AI 缺口分析正文区间 */
function findAiGapTagSpan(
  gapText: string,
  gapStart: number,
  tag: string
): { start: number; end: number } | null {
  const direct = findSpan(gapText, gapStart, tag, "semantic_miss", "");
  if (direct) return { start: direct.start, end: direct.end };

  const parts = parseTagLabel(tag);
  if (!parts) return null;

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
    const sentence = findBestSentenceSpan(best.body, gapStart + best.start, parts.entity, parts.state);
    if (sentence) return sentence;
    return { start: gapStart + best.start, end: gapStart + best.end };
  }

  for (const alias of entityHeaderAliases(parts.entity)) {
    const aliasEscaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const headerRe = new RegExp(`##\\s*${aliasEscaped}(?:\\([^)]*\\))?`, "i");
    const headerMatch = headerRe.exec(gapText);
    if (headerMatch?.index != null) {
      const sectionStart = headerMatch.index;
      const after = gapText.slice(sectionStart + 3);
      const nextRel = after.search(/\n##\s/);
      const sectionEnd = nextRel === -1 ? gapText.length : sectionStart + 3 + nextRel;
      const sectionBody = gapText.slice(sectionStart, sectionEnd);
      const sentence = findBestSentenceSpan(sectionBody, gapStart + sectionStart, parts.entity, parts.state);
      if (sentence) return sentence;
      return { start: gapStart + sectionStart, end: gapStart + sectionEnd };
    }
  }

  return null;
}

/** 将裁判输出中的标签与命中关系映射到 aiInput 文本区间 */
export function resolveGapHighlights(
  aiInput: string,
  processDetails: string,
  options?: { scoreStatus?: ScoreStatus }
): GapHighlightSpan[] {
  if (!aiInput.trim() || !processDetails.trim()) return [];
  if (options?.scoreStatus === "pending" || options?.scoreStatus === "processing") return [];

  const spans: GapHighlightSpan[] = [];
  const tags = extractBracketTags(processDetails);

  for (const tag of tags) {
    const located = findSpan(aiInput, 0, tag, "gap_tag", "意图标签");
    if (located) spans.push(located);
  }

  for (const line of processDetails.split("\n")) {
    if (isSemanticHitLine(line)) {
      for (const tag of extractBracketTags(line)) {
        const located = findSpan(aiInput, 0, tag, "semantic_hit", line.trim().slice(0, 120));
        if (located) spans.push(located);
      }
    }
    if (/冗余|幻觉|无关标签|废话/.test(line)) {
      for (const tag of extractBracketTags(line)) {
        const located = findSpan(aiInput, 0, tag, "redundancy", line.trim().slice(0, 120));
        if (located) spans.push(located);
      }
    }
  }

  const aiGapSection = parseGapInputSections(aiInput).find((s) => s.key === "ai_gap");
  if (aiGapSection) {
    const gapText = aiInput.slice(aiGapSection.bodyStart, aiGapSection.bodyEnd);
    for (const { tag, reason } of parseStep3MissedAiTags(processDetails)) {
      const located = findAiGapTagSpan(gapText, aiGapSection.bodyStart, tag);
      if (!located) continue;
      spans.push({
        start: located.start,
        end: located.end,
        category: "semantic_miss",
        reason: reason || `${tag} 未命中基准意图池`,
      });
    }
  }

  return mergeSpans(spans);
}
