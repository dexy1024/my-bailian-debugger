/** OpenAI 兼容接口：默认百炼 / DashScope；仅无百炼 Key 或显式 USE_AIHUBMIX=1 时用 AIHubMix */

export type OpenAiCompatibleLlmConfig = {
  provider: "aihubmix" | "dashscope";
  apiKey: string;
  baseUrl: string;
  model: string;
};

function isAihubmixExplicitlyEnabled(): boolean {
  const v = process.env.USE_AIHUBMIX?.trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}

function getDashscopeLlmConfig(): OpenAiCompatibleLlmConfig | null {
  const dashKey = (process.env.BAILIAN_API_KEY || process.env.DASHSCOPE_API_KEY || "").trim();
  if (!dashKey) return null;
  return {
    provider: "dashscope",
    apiKey: dashKey,
    baseUrl:
      process.env.DASHSCOPE_API_BASE?.trim() ||
      "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model:
      process.env.INSIGHT_WORKBENCH_MODEL?.trim() ||
      process.env.EXCEL_REFEREE_MODEL?.trim() ||
      process.env.GAP_ANALYSIS_REFEREE_MODEL?.trim() ||
      "qwen3.6-plus",
  };
}

function getAihubmixLlmConfig(): OpenAiCompatibleLlmConfig | null {
  const aihKey = process.env.AIHUBMIX_API_KEY?.trim();
  if (!aihKey) return null;
  return {
    provider: "aihubmix",
    apiKey: aihKey,
    baseUrl: process.env.AIHUBMIX_API_BASE?.trim() || "https://api.aihubmix.com/v1",
    model:
      process.env.AIHUBMIX_MODEL?.trim() ||
      process.env.INSIGHT_WORKBENCH_MODEL?.trim() ||
      process.env.EXCEL_REFEREE_MODEL?.trim() ||
      "gemini-3-pro-preview",
  };
}

export function getOpenAiCompatibleLlmConfig(): OpenAiCompatibleLlmConfig | null {
  const dash = getDashscopeLlmConfig();
  if (dash && !isAihubmixExplicitlyEnabled()) return dash;

  if (isAihubmixExplicitlyEnabled()) {
    return getAihubmixLlmConfig() ?? dash;
  }

  return dash ?? getAihubmixLlmConfig();
}

/** STT 阅读原文：STT_READING_MODEL → 当前 provider 默认模型 */
export function getSttReadingAssistLlmConfig(): OpenAiCompatibleLlmConfig | null {
  const base = getOpenAiCompatibleLlmConfig();
  if (!base) return null;
  const model = process.env.STT_READING_MODEL?.trim() || base.model;
  return { ...base, model };
}

function parseEnvTemperature(keys: readonly string[], fallback: number): number {
  for (const key of keys) {
    const raw = process.env[key]?.trim();
    if (!raw) continue;
    const n = Number(raw);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

/** AI 洞察工作台裁判：INSIGHT_WORKBENCH_TEMPERATURE → AIHUBMIX_TEMPERATURE，默认 0.3 */
export function getInsightWorkbenchTemperature(): number {
  return parseEnvTemperature(
    ["INSIGHT_WORKBENCH_TEMPERATURE", "AIHUBMIX_TEMPERATURE"],
    0.3
  );
}

/** 缺口分析裁判：GAP_ANALYSIS_REFEREE_TEMPERATURE → INSIGHT_WORKBENCH_TEMPERATURE → AIHUBMIX_TEMPERATURE */
export function getGapAnalysisRefereeTemperature(): number {
  return parseEnvTemperature(
    [
      "GAP_ANALYSIS_REFEREE_TEMPERATURE",
      "INSIGHT_WORKBENCH_TEMPERATURE",
      "AIHUBMIX_TEMPERATURE",
    ],
    0.3
  );
}

/** Excel 裁判：EXCEL_REFEREE_TEMPERATURE → INSIGHT_WORKBENCH_TEMPERATURE → AIHUBMIX_TEMPERATURE，默认 0.38 */
export function getExcelRefereeTemperature(): number {
  return parseEnvTemperature(
    ["EXCEL_REFEREE_TEMPERATURE", "INSIGHT_WORKBENCH_TEMPERATURE", "AIHUBMIX_TEMPERATURE"],
    0.38
  );
}

export function getSttReadingAssistTemperature(): number {
  return parseEnvTemperature(["STT_READING_TEMPERATURE", "AIHUBMIX_TEMPERATURE"], 0.2);
}

/** LLM HTTP 请求超时（毫秒）：LLM_REQUEST_TIMEOUT_MS，默认 5 分钟 */
export function getLlmRequestTimeoutMs(): number {
  const n = Number(process.env.LLM_REQUEST_TIMEOUT_MS?.trim());
  if (Number.isFinite(n) && n > 0) return Math.min(Math.floor(n), 3_600_000);
  return 300_000;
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
