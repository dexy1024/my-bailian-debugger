import { NextResponse } from "next/server";
import {
  buildHumanGapExtractUserPrompt,
  HUMAN_GAP_EXTRACT_SYSTEM_PROMPT,
} from "@/app/lib/ai-gap-analysis-referee/human-gap-extract-prompt";
import {
  parseHumanGapExtractResponse,
  type HumanGapExtractResult,
} from "@/app/lib/ai-gap-analysis-referee/extract-human-gap-llm";
import {
  extractHumanGapReasonsOnly,
} from "@/app/lib/ai-gap-analysis-referee/build-ai-input";
import {
  getGapAnalysisRefereeTemperature,
  getOpenAiCompatibleLlmConfig,
} from "@/app/lib/llm-env";
import { openAiCompatibleChatCompletion } from "@/app/lib/openai-chat";

function getHumanGapExtractMaxTokens(): number {
  const raw =
    process.env.GAP_HUMAN_GAP_EXTRACT_MAX_TOKENS?.trim() ||
    process.env.GAP_ANALYSIS_REFEREE_MAX_TOKENS?.trim() ||
    "2048";
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 4096) : 2048;
}

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as { rawText?: string; stubOnly?: boolean };
    const rawText = typeof body.rawText === "string" ? body.rawText.trim() : "";
    if (!rawText) {
      const empty: HumanGapExtractResult = {
        humanGapAnalysis: "",
        identifiedActionsText: "",
        reasoning: "原文为空",
        source: "empty",
      };
      return NextResponse.json({ ok: true, result: empty });
    }

    if (body.stubOnly) {
      const stub: HumanGapExtractResult = {
        humanGapAnalysis: extractHumanGapReasonsOnly(rawText),
        identifiedActionsText: "",
        reasoning: "stub：规则提取",
        source: "rules",
      };
      return NextResponse.json({ ok: true, result: stub, model: "stub" });
    }

    const llm = getOpenAiCompatibleLlmConfig();
    if (!llm) {
      return NextResponse.json(
        { ok: false, error: "未配置 BAILIAN_API_KEY 或 DASHSCOPE_API_KEY（百炼 OpenAI 兼容接口）" },
        { status: 503 }
      );
    }

    const model =
      process.env.GAP_HUMAN_GAP_EXTRACT_MODEL?.trim() ||
      process.env.GAP_ANALYSIS_REFEREE_MODEL?.trim() ||
      process.env.INSIGHT_WORKBENCH_MODEL?.trim() ||
      llm.model;

    const raw = await openAiCompatibleChatCompletion({
      apiKey: llm.apiKey,
      baseUrl: llm.baseUrl,
      model,
      temperature: Math.min(getGapAnalysisRefereeTemperature(), 0.3),
      maxTokens: getHumanGapExtractMaxTokens(),
      system: HUMAN_GAP_EXTRACT_SYSTEM_PROMPT,
      user: buildHumanGapExtractUserPrompt(rawText),
    });

    const result = parseHumanGapExtractResponse(raw);
    return NextResponse.json({
      ok: true,
      result,
      model,
      provider: llm.provider,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "人工缺口分析提取失败";
    const llm = getOpenAiCompatibleLlmConfig();
    return NextResponse.json(
      { ok: false, error: msg, provider: llm?.provider ?? null },
      { status: 500 }
    );
  }
}
