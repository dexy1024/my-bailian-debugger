import { NextResponse } from "next/server";
import {
  getSttReadingAssistLlmConfig,
  getSttReadingAssistMaxTokens,
  getSttReadingAssistTemperature,
} from "@/app/lib/llm-env";
import { openAiCompatibleChatCompletion } from "@/app/lib/openai-chat";
import {
  buildSttChunkUserMessage,
  chunkTextByChars,
  getSttReadingAssistMaxChunks,
  STT_CHUNK_HAN_LIMIT,
  parseSttChunkAnalysisJson,
  resolveHighlightSpans,
  STT_READING_SYSTEM_PROMPT,
  type SttChunkAnalysis,
} from "@/app/lib/stt-reading-assist";

const CHUNK_CONCURRENCY = 3;

async function mapPool<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (true) {
      const i = nextIndex;
      nextIndex += 1;
      if (i >= items.length) return;
      results[i] = await fn(items[i], i);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const text = typeof body?.text === "string" ? body.text : "";
    if (!text.trim()) {
      return NextResponse.json(
        { success: false, error: "请求体缺少有效的 text 字段" },
        { status: 400 }
      );
    }

    const llm = getSttReadingAssistLlmConfig();
    if (!llm) {
      return NextResponse.json(
        { success: false, error: "服务端未配置 BAILIAN_API_KEY / DASHSCOPE_API_KEY（百炼兼容接口）" },
        { status: 500 }
      );
    }

    const allChunks = chunkTextByChars(text);
    const maxChunks = getSttReadingAssistMaxChunks();
    const truncated = allChunks.length > maxChunks;
    const rawChunks = truncated ? allChunks.slice(0, maxChunks) : allChunks;
    const displayText = truncated
      ? text.slice(0, rawChunks[rawChunks.length - 1]!.end)
      : text;

    const temperature = getSttReadingAssistTemperature();
    const maxTokens = getSttReadingAssistMaxTokens();

    const chunks = await mapPool(rawChunks, CHUNK_CONCURRENCY, async (chunk, chunkIndex) => {
      const base: SttChunkAnalysis = {
        chunkIndex,
        start: chunk.start,
        end: chunk.end,
        text: chunk.text,
        summary: "",
        referenceResolution: "",
        highlights: [],
      };

      try {
        const userMsg = buildSttChunkUserMessage(chunk.text, chunkIndex, rawChunks.length);
        const content = await openAiCompatibleChatCompletion({
          apiKey: llm.apiKey,
          baseUrl: llm.baseUrl,
          model: llm.model,
          temperature,
          maxTokens,
          system: STT_READING_SYSTEM_PROMPT,
          user: userMsg,
        });
        const parsed = parseSttChunkAnalysisJson(content);
        return {
          ...base,
          summary: parsed.summary,
          referenceResolution: parsed.referenceResolution,
          highlights: parsed.highlights,
        };
      } catch (err) {
        return {
          ...base,
          error: err instanceof Error ? err.message : "本段解析失败",
        };
      }
    });

    const highlightSpans = resolveHighlightSpans(
      displayText,
      chunks.map((c) => ({ start: c.start, end: c.end, highlights: c.highlights }))
    );

    return NextResponse.json({
      success: true,
      originalText: displayText,
      model: llm.model,
      chunkHanLimit: STT_CHUNK_HAN_LIMIT,
      chunks,
      highlightSpans,
      ...(truncated
        ? {
            truncated: true,
            totalChunksBeforeTruncate: allChunks.length,
            truncateMessage: `原文共 ${allChunks.length} 段，已截断至前 ${maxChunks} 段`,
          }
        : {}),
    });
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : "STT 阅读辅助失败",
      },
      { status: 500 }
    );
  }
}
