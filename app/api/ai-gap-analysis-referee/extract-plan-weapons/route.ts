import { NextResponse } from "next/server";
import {
  buildPlanWeaponExtractSystemPrompt,
  buildPlanWeaponExtractUserPrompt,
} from "@/app/lib/ai-gap-analysis-referee/plan-weapon-extract-prompt";
import {
  extractPlanWeaponsByRules,
  parsePlanWeaponLlmOutput,
  type PlanWeaponExtractResult,
} from "@/app/lib/ai-gap-analysis-referee/extract-plan-weapon-llm";
import {
  getGapAnalysisRefereeTemperature,
  getOpenAiCompatibleLlmConfig,
} from "@/app/lib/llm-env";
import { openAiCompatibleChatCompletion } from "@/app/lib/openai-chat";

function getPlanWeaponExtractMaxTokens(): number {
  const raw =
    process.env.GAP_PLAN_WEAPON_EXTRACT_MAX_TOKENS?.trim() ||
    process.env.GAP_HUMAN_GAP_EXTRACT_MAX_TOKENS?.trim() ||
    process.env.GAP_ANALYSIS_REFEREE_MAX_TOKENS?.trim() ||
    "2048";
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 4096) : 2048;
}

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      planText?: string;
      stubOnly?: boolean;
      planMonth?: { year?: number; month?: number };
    };
    const planText = typeof body.planText === "string" ? body.planText.trim() : "";
    const planMonth =
      typeof body.planMonth?.year === "number" &&
      typeof body.planMonth?.month === "number" &&
      body.planMonth.month >= 1 &&
      body.planMonth.month <= 12
        ? { year: body.planMonth.year, month: body.planMonth.month }
        : undefined;
    if (!planText) {
      const empty: PlanWeaponExtractResult = {
        mappings: [],
        overallReasoning: "下步工作计划为空",
        status: "empty",
      };
      return NextResponse.json({ ok: true, result: empty });
    }

    if (body.stubOnly) {
      const stub = extractPlanWeaponsByRules(planText, planMonth);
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
      process.env.GAP_PLAN_WEAPON_EXTRACT_MODEL?.trim() ||
      process.env.GAP_HUMAN_GAP_EXTRACT_MODEL?.trim() ||
      process.env.GAP_ANALYSIS_REFEREE_MODEL?.trim() ||
      process.env.INSIGHT_WORKBENCH_MODEL?.trim() ||
      llm.model;

    const raw = await openAiCompatibleChatCompletion({
      apiKey: llm.apiKey,
      baseUrl: llm.baseUrl,
      model,
      temperature: Math.min(getGapAnalysisRefereeTemperature(), 0.3),
      maxTokens: getPlanWeaponExtractMaxTokens(),
      system: buildPlanWeaponExtractSystemPrompt(),
      user: buildPlanWeaponExtractUserPrompt(planText, planMonth),
    });

    const result = parsePlanWeaponLlmOutput(raw, planMonth);
    return NextResponse.json({
      ok: true,
      result,
      model,
      provider: llm.provider,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "下步计划武器提取失败";
    const llm = getOpenAiCompatibleLlmConfig();
    return NextResponse.json(
      { ok: false, error: msg, provider: llm?.provider ?? null },
      { status: 500 }
    );
  }
}
