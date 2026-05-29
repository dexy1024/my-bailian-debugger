/** OpenAI 兼容接口：AIHubMix（Gemini 等）优先，其次百炼 / DashScope */

export type OpenAiCompatibleLlmConfig = {
  provider: "aihubmix" | "dashscope";
  apiKey: string;
  baseUrl: string;
  model: string;
};

export function getOpenAiCompatibleLlmConfig(): OpenAiCompatibleLlmConfig | null {
  const aihKey = process.env.AIHUBMIX_API_KEY?.trim();
  if (aihKey) {
    return {
      provider: "aihubmix",
      apiKey: aihKey,
      baseUrl: process.env.AIHUBMIX_API_BASE?.trim() || "https://api.aihubmix.com/v1",
      model:
        process.env.INSIGHT_WORKBENCH_MODEL?.trim() ||
        process.env.EXCEL_REFEREE_MODEL?.trim() ||
        process.env.AIHUBMIX_MODEL?.trim() ||
        "gemini-3-pro-preview",
    };
  }

  const dashKey = (process.env.BAILIAN_API_KEY || process.env.DASHSCOPE_API_KEY || "").trim();
  if (dashKey) {
    return {
      provider: "dashscope",
      apiKey: dashKey,
      baseUrl:
        process.env.DASHSCOPE_API_BASE?.trim() ||
        "https://dashscope.aliyuncs.com/compatible-mode/v1",
      model:
        process.env.INSIGHT_WORKBENCH_MODEL?.trim() ||
        process.env.EXCEL_REFEREE_MODEL?.trim() ||
        "qwen3.6-plus",
    };
  }

  return null;
}

/** STT 阅读原文：优先 AIHUBMIX_MODEL（.env 中 gpt-5.4-mini 等） */
export function getSttReadingAssistLlmConfig(): OpenAiCompatibleLlmConfig | null {
  const base = getOpenAiCompatibleLlmConfig();
  if (!base) return null;
  const model =
    process.env.STT_READING_MODEL?.trim() ||
    process.env.AIHUBMIX_MODEL?.trim() ||
    base.model;
  return { ...base, model };
}

export function getSttReadingAssistTemperature(): number {
  const n = Number(process.env.AIHUBMIX_TEMPERATURE ?? process.env.STT_READING_TEMPERATURE);
  return Number.isFinite(n) ? n : 0.2;
}

/** 每段约 500 汉字 STT：输出为 JSON 总结+指代+高亮，1536 通常足够 */
export function getSttReadingAssistMaxTokens(): number {
  const n = Number(
    process.env.STT_READING_MAX_COMPLETION_TOKENS ??
      process.env.STT_READING_MAX_TOKENS ??
      process.env.AIHUBMIX_MAX_TOKENS
  );
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 8000) : 1536;
}
