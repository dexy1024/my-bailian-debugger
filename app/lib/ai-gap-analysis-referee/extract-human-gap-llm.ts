import {
  buildHumanGapExtractUserPrompt,
  HUMAN_GAP_EXTRACT_SYSTEM_PROMPT,
} from "./human-gap-extract-prompt";
import {
  stripHumanGapBoilerplate,
  pickHumanGapFromRow,
  extractHumanGapReasonsOnly,
  sanitizeHumanGapAnalysis,
} from "./build-ai-input";

export type HumanGapExtractResult = {
  humanGapAnalysis: string;
  identifiedActionsText: string;
  reasoning: string;
  source: "llm" | "rules" | "empty";
};

function stripJsonFence(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)```$/i);
  return (fenced?.[1] ?? trimmed).trim();
}

export function parseHumanGapExtractResponse(raw: string): HumanGapExtractResult {
  const rawStr = stripJsonFence(raw);
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawStr) as Record<string, unknown>;
  } catch {
    const fallback = sanitizeHumanGapAnalysis(rawStr.trim());
    return {
      humanGapAnalysis: fallback,
      identifiedActionsText: "",
      reasoning: "JSON 解析失败，使用原文兜底",
      source: "llm",
    };
  }

  const humanGapAnalysis = sanitizeHumanGapAnalysis(
    typeof parsed.human_gap_analysis === "string" ? parsed.human_gap_analysis.trim() : ""
  );
  const identifiedActionsText =
    typeof parsed.identified_actions_text === "string"
      ? parsed.identified_actions_text.trim()
      : "";
  const reasoning = typeof parsed.reasoning === "string" ? parsed.reasoning.trim() : "";

  return {
    humanGapAnalysis,
    identifiedActionsText,
    reasoning,
    source: "llm",
  };
}

export function getHumanGapRawFromRow(row: Record<string, string>): string {
  return stripHumanGapBoilerplate(pickHumanGapFromRow(row));
}

/** 客户端：调用 API 用大模型切分人工缺口分析 */
export async function runHumanGapExtractLlm(
  row: Record<string, string>,
  options?: { signal?: AbortSignal; stubOnly?: boolean }
): Promise<HumanGapExtractResult> {
  const rawText = getHumanGapRawFromRow(row);
  if (!rawText.trim()) {
    return {
      humanGapAnalysis: "",
      identifiedActionsText: "",
      reasoning: "原文为空",
      source: "empty",
    };
  }

  if (options?.stubOnly) {
    return {
      humanGapAnalysis: extractHumanGapReasonsOnly(rawText),
      identifiedActionsText: "",
      reasoning: "stub：规则提取",
      source: "rules",
    };
  }

  const resp = await fetch("/api/ai-gap-analysis-referee/extract-human-gap", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rawText }),
    signal: options?.signal,
  });
  const payload = (await resp.json()) as {
    ok?: boolean;
    result?: HumanGapExtractResult;
    error?: string;
  };
  if (!resp.ok || payload.ok === false || !payload.result) {
    throw new Error(payload.error ?? `HTTP ${resp.status}`);
  }
  return payload.result;
}
