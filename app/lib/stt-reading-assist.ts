/** STT 阅读原文辅助：按汉字分段、调用大模型、解析高亮引文 */

export const STT_CHUNK_HAN_LIMIT = 500;

/** @deprecated 使用 STT_CHUNK_HAN_LIMIT */
export const STT_CHUNK_CHAR_LIMIT = STT_CHUNK_HAN_LIMIT;

function isHanChar(code: number): boolean {
  return code >= 0x4e00 && code <= 0x9fff;
}

export function countHanChars(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (isHanChar(text.charCodeAt(i))) count++;
  }
  return count;
}

export type SttHighlightCategory = "plan" | "risk";

export type SttChunkHighlight = {
  quote: string;
  category: SttHighlightCategory;
};

export type SttChunkAnalysis = {
  chunkIndex: number;
  start: number;
  end: number;
  text: string;
  summary: string;
  referenceResolution: string;
  highlights: SttChunkHighlight[];
  error?: string;
};

export type SttHighlightSpan = {
  start: number;
  end: number;
  category: SttHighlightCategory;
};

/** 按汉字数切分，保留 Markdown/时间戳等原文，仅分段边界按汉字计量 */
export function chunkTextByChars(
  text: string,
  maxHanChars: number = STT_CHUNK_HAN_LIMIT
): Array<{ start: number; end: number; text: string }> {
  const chunks: Array<{ start: number; end: number; text: string }> = [];
  let start = 0;

  while (start < text.length) {
    let end = start;
    let hanCount = 0;

    while (end < text.length && hanCount < maxHanChars) {
      if (isHanChar(text.charCodeAt(end))) hanCount++;
      end++;
    }

    if (end === start) {
      end = Math.min(start + 1, text.length);
    } else if (end < text.length && hanCount >= maxHanChars) {
      const slice = text.slice(start, end);
      const lastNl = slice.lastIndexOf("\n");
      if (lastNl >= 0) {
        const hanBeforeNl = countHanChars(slice.slice(0, lastNl + 1));
        if (hanBeforeNl >= Math.floor(maxHanChars * 0.55)) {
          end = start + lastNl + 1;
        }
      }
    }

    chunks.push({ start, end, text: text.slice(start, end) });
    start = end;
  }

  return chunks;
}

function stripJsonFence(text: string): string {
  const t = text.trim();
  const m = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(t);
  return (m?.[1] ?? t).trim();
}

export function parseSttChunkAnalysisJson(content: string): {
  summary: string;
  referenceResolution: string;
  highlights: SttChunkHighlight[];
} {
  const raw = stripJsonFence(content);
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("JSON 非对象");
  }
  const rec = parsed as Record<string, unknown>;
  const summary = typeof rec.summary === "string" ? rec.summary.trim() : "";
  const referenceResolution =
    typeof rec.reference_resolution === "string"
      ? rec.reference_resolution.trim()
      : typeof rec.referenceResolution === "string"
        ? rec.referenceResolution.trim()
        : "";

  const highlights: SttChunkHighlight[] = [];
  if (Array.isArray(rec.highlights)) {
    for (const item of rec.highlights) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const h = item as Record<string, unknown>;
      const quote = typeof h.quote === "string" ? h.quote : "";
      const catRaw = typeof h.category === "string" ? h.category.trim().toLowerCase() : "";
      const category: SttHighlightCategory | null =
        catRaw === "plan" || catRaw === "计划" ? "plan" : catRaw === "risk" || catRaw === "风险" ? "risk" : null;
      if (quote.trim().length > 0 && category) {
        highlights.push({ quote, category });
      }
    }
  }

  return { summary, referenceResolution, highlights };
}

export const STT_READING_SYSTEM_PROMPT = `你是资深会议纪要解读助手，帮助用户阅读难懂的语音转文字（STT）原文。

硬性规则：
1. 不得改写、润色或“纠正”原文；highlights 中的 quote 必须从用户给出的【本段原文】中逐字复制连续子串。
2. 仅当原文中明确或可合理推断存在「计划/打算/安排」时，才标 category=plan；存在「风险/隐患/问题/担忧」时，才标 category=risk。没有则 highlights 为空数组。
3. 隐晦指代消解：把“他/她/这个/那边/上次说的”等尽量还原为可能指代的对象，写在 reference_resolution；无法确定则写明“不确定”。
4. 只输出一个合法 JSON 对象，不要 markdown 围栏，不要其它说明。

输出格式：
{
  "summary": "本段大意（简洁）",
  "reference_resolution": "隐晦指代消解提示；无则空字符串",
  "highlights": [
    { "quote": "原文逐字复制的子串", "category": "plan" }
  ]
}`;

export function buildSttChunkUserMessage(chunkText: string, chunkIndex: number, totalChunks: number): string {
  return `【段落 ${chunkIndex + 1}/${totalChunks} · 本段约 ${countHanChars(chunkText)} 汉字】

【本段原文】
${chunkText}`;
}

export function resolveHighlightSpans(
  fullText: string,
  chunks: Array<{ start: number; end: number; highlights: SttChunkHighlight[] }>
): SttHighlightSpan[] {
  const spans: SttHighlightSpan[] = [];

  for (const chunk of chunks) {
    const region = fullText.slice(chunk.start, chunk.end);
    for (const h of chunk.highlights) {
      const quote = h.quote;
      if (!quote) continue;
      let idx = region.indexOf(quote);
      let start = idx !== -1 ? chunk.start + idx : -1;
      if (start === -1) {
        const globalIdx = fullText.indexOf(quote, chunk.start);
        if (globalIdx !== -1 && globalIdx < chunk.end) {
          start = globalIdx;
        }
      }
      if (start === -1) continue;
      spans.push({ start, end: start + quote.length, category: h.category });
    }
  }

  if (spans.length === 0) return [];

  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: SttHighlightSpan[] = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (!last || span.start >= last.end) {
      merged.push({ ...span });
      continue;
    }
    last.end = Math.max(last.end, span.end);
    if (span.category === "risk") last.category = "risk";
  }
  return merged;
}

export function getSttReadingAssistMaxChunks(): number {
  const n = Number(process.env.STT_READING_MAX_CHUNKS);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 200) : 80;
}
