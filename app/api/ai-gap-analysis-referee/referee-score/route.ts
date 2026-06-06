import { NextResponse } from "next/server";
import {
  REFEREE_SYSTEM_PROMPT,
  buildRefereeUserPrompt,
} from "@/app/lib/ai-gap-analysis-referee/referee-prompt";
import {
  getGapAnalysisRefereeTemperature,
  getOpenAiCompatibleLlmConfig,
} from "@/app/lib/llm-env";
import { openAiCompatibleChatCompletion } from "@/app/lib/openai-chat";

function getGapRefereeMaxTokens(): number {
  const raw =
    process.env.GAP_ANALYSIS_REFEREE_MAX_TOKENS?.trim() ||
    process.env.INSIGHT_WORKBENCH_MAX_TOKENS?.trim() ||
    process.env.AIHUBMIX_MAX_TOKENS?.trim();
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) return Math.min(Math.floor(n), 16384);
  return 8192;
}

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      row?: Record<string, string>;
      aiInput?: string;
      stubOnly?: boolean;
    };

    const row = body.row;
    const aiInput = typeof body.aiInput === "string" ? body.aiInput : "";
    if (!row || typeof row !== "object") {
      return NextResponse.json({ ok: false, error: "缺少 row" }, { status: 400 });
    }

    if (body.stubOnly) {
      return NextResponse.json({
        ok: true,
        text: `【占位裁判输出·缺口分析】\n人工字段 ${Object.keys(row).length} 列，AI 输入 ${aiInput.length} 字。\n👉 最终得分：82.50 分\n\n💡 【独立输出格：最大量级缺口诊断】\nAI最大缺口: [老客_人数下滑] | 人工最大缺口: [老客_成交下降] | 对齐结论: 降级命中 | 人工核心原话: 无`,
        model: "stub",
      });
    }

    const llm = getOpenAiCompatibleLlmConfig();
    if (!llm) {
      return NextResponse.json(
        { ok: false, error: "未配置 BAILIAN_API_KEY 或 DASHSCOPE_API_KEY（百炼 OpenAI 兼容接口）" },
        { status: 503 }
      );
    }

    const model =
      process.env.GAP_ANALYSIS_REFEREE_MODEL?.trim() ||
      process.env.INSIGHT_WORKBENCH_MODEL?.trim() ||
      llm.model;

    const maxTokens = getGapRefereeMaxTokens();
    const system = REFEREE_SYSTEM_PROMPT;

    const text = await openAiCompatibleChatCompletion({
      apiKey: llm.apiKey,
      baseUrl: llm.baseUrl,
      model,
      temperature: getGapAnalysisRefereeTemperature(),
      maxTokens,
      system,
      user: buildRefereeUserPrompt(row, aiInput),
    });

    return NextResponse.json({
      ok: true,
      text,
      model,
      provider: llm.provider,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "缺口分析裁判打分失败";
    const llm = getOpenAiCompatibleLlmConfig();
    return NextResponse.json(
      { ok: false, error: msg, provider: llm?.provider ?? null },
      { status: 500 }
    );
  }
}
