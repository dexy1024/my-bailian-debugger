import { NextResponse } from "next/server";
import {
  EMPTY_HUMAN_PLAN_PROCESS_DETAILS,
  isHumanPlanEmpty,
} from "@/app/lib/ai-insight-workbench/build-ai-input";
import {
  getInsightWorkbenchRefereeSystemPrompt,
  buildRefereeUserPrompt,
} from "@/app/lib/ai-insight-workbench/referee-prompt";
import {
  getInsightWorkbenchTemperature,
  getOpenAiCompatibleLlmConfig,
} from "@/app/lib/llm-env";
import { openAiCompatibleChatCompletion } from "@/app/lib/openai-chat";

/** 优先 INSIGHT_WORKBENCH_MAX_TOKENS，否则读 .env.local 的 AIHUBMIX_MAX_TOKENS */
function getInsightWorkbenchMaxTokens(): number {
  const raw =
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

    if (isHumanPlanEmpty(row)) {
      return NextResponse.json({
        ok: true,
        text: EMPTY_HUMAN_PLAN_PROCESS_DETAILS,
        model: "skip-empty-human-plan",
      });
    }

    if (body.stubOnly) {
      return NextResponse.json({
        ok: true,
        text: `【占位裁判输出】\n人工字段 ${Object.keys(row).length} 列，AI 输入 ${aiInput.length} 字。\n👉 最终得分：75 分`,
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

    const model = process.env.INSIGHT_WORKBENCH_MODEL?.trim() || llm.model;

    const maxTokens = getInsightWorkbenchMaxTokens();

    const text = await openAiCompatibleChatCompletion({
      apiKey: llm.apiKey,
      baseUrl: llm.baseUrl,
      model,
      temperature: getInsightWorkbenchTemperature(),
      maxTokens,
      system: getInsightWorkbenchRefereeSystemPrompt(),
      user: buildRefereeUserPrompt(row, aiInput),
    });

    return NextResponse.json({ ok: true, text, model });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "裁判打分失败";
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}
