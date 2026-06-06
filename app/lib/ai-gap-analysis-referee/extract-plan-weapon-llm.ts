import { pickHumanPlanFromRow } from "./build-ai-input";
import {
  enrichPlanWeaponMappings,
  parseGoalsFromActionText,
  parsePlanWeaponGoalsFromLlm,
  resolvePlanMonthFromRow,
  type PlanMonthContext,
} from "./plan-action-context";
import {
  expandPlanWeaponMappingsBySubActions,
  extractWeaponsFromText,
  getStandardWeaponNames,
  mergeWeaponHits,
  normalizeWeaponNames,
  splitPlanIntoActionBlocks,
} from "./match-plan-weapons";
import type { PlanWeaponMappingItem, PlanWeaponExtractStatus } from "./types";

export type PlanWeaponExtractResult = {
  mappings: PlanWeaponMappingItem[];
  overallReasoning: string;
  status: PlanWeaponExtractStatus;
  error?: string;
};

function stripJsonFence(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)```$/i);
  return (fenced?.[1] ?? trimmed).trim();
}

export function parsePlanWeaponExtractResponse(
  raw: string,
  weaponNames?: string[],
  planMonth?: PlanMonthContext
): PlanWeaponExtractResult {
  const rawStr = stripJsonFence(raw);
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawStr) as Record<string, unknown>;
  } catch {
    return {
      mappings: [],
      overallReasoning: "JSON 解析失败",
      status: "error",
      error: "模型输出非合法 JSON",
    };
  }

  const overallReasoning =
    typeof parsed.overall_reasoning === "string" ? parsed.overall_reasoning.trim() : "";
  const rawMappings = Array.isArray(parsed.mappings) ? parsed.mappings : [];
  const mappings: PlanWeaponMappingItem[] = [];

  for (let i = 0; i < rawMappings.length; i++) {
    const item = rawMappings[i];
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const actionIndex =
      typeof o.action_index === "number"
        ? o.action_index
        : typeof o.action_index === "string"
          ? parseInt(o.action_index, 10) || i + 1
          : i + 1;
    const actionSummary =
      typeof o.action_summary === "string" ? o.action_summary.trim() : "";
    const actionQuote = typeof o.action_quote === "string" ? o.action_quote.trim() : "";
    const rawWeapons = Array.isArray(o.weapons)
      ? (o.weapons as unknown[]).map((w) => String(w ?? "").trim()).filter(Boolean)
      : [];
    const reasoning = typeof o.reasoning === "string" ? o.reasoning.trim() : undefined;
    const goals = parsePlanWeaponGoalsFromLlm(o.goals ?? o.goals_json);
    const startDate =
      typeof o.start_date === "string"
        ? o.start_date.trim()
        : typeof o.startDate === "string"
          ? o.startDate.trim()
          : "";
    const endDate =
      typeof o.end_date === "string"
        ? o.end_date.trim()
        : typeof o.endDate === "string"
          ? o.endDate.trim()
          : "";

    const quote = actionQuote || actionSummary;
    const weapons = mergeWeaponHits(
      normalizeWeaponNames(rawWeapons, weaponNames),
      extractWeaponsFromText(quote, weaponNames)
    );

    mappings.push({
      actionIndex,
      actionSummary: actionSummary || actionQuote.slice(0, 30),
      actionQuote: quote,
      weapons,
      goals: goals.length ? goals : undefined,
      startDate: startDate || undefined,
      endDate: endDate || undefined,
      reasoning,
    });
  }

  const month =
    planMonth ?? { year: new Date().getFullYear(), month: new Date().getMonth() + 1 };

  const names = weaponNames ?? getStandardWeaponNames();
  const expanded = expandPlanWeaponMappingsBySubActions(mappings, names);

  return {
    mappings: enrichPlanWeaponMappings(expanded, month),
    overallReasoning,
    status: "success",
  };
}

/** 占位模式：按行动块 + 关键词匹配武器 */
export function extractPlanWeaponsByRules(
  planText: string,
  planMonth?: PlanMonthContext
): PlanWeaponExtractResult {
  const blocks = splitPlanIntoActionBlocks(planText);
  if (!blocks.length) {
    return {
      mappings: [],
      overallReasoning: "计划正文为空",
      status: "empty",
    };
  }

  const mappings: PlanWeaponMappingItem[] = blocks.map((block, i) => {
    const weapons = extractWeaponsFromText(block);
    const weaponLine = block.match(/(?:^|\n)\s*[-*•]?\s*武器\s*[:：]\s*(.+)/m);
    const summary =
      weaponLine?.[1]?.trim().slice(0, 40) ||
      block.replace(/\s+/g, " ").trim().slice(0, 40);
    return {
      actionIndex: i + 1,
      actionSummary: summary,
      actionQuote: block.slice(0, 500),
      weapons,
      goals: parseGoalsFromActionText(block),
      reasoning: weapons.length ? "stub：关键词匹配知识库武器" : "stub：未匹配到标准武器",
    };
  });

  const month =
    planMonth ?? { year: new Date().getFullYear(), month: new Date().getMonth() + 1 };

  return {
    mappings: enrichPlanWeaponMappings(mappings, month),
    overallReasoning: "stub：按序号切分 + 知识库武器名匹配",
    status: "success",
  };
}

export function getHumanPlanFromRow(row: Record<string, string>): string {
  return pickHumanPlanFromRow(row);
}

/** 客户端：调用 API 提取下步计划武器映射 */
export async function runPlanWeaponExtractLlm(
  row: Record<string, string>,
  options?: {
    signal?: AbortSignal;
    stubOnly?: boolean;
    headers?: readonly string[];
    planMonth?: PlanMonthContext;
  }
): Promise<PlanWeaponExtractResult> {
  const planText = getHumanPlanFromRow(row);
  const planTextEarly = getHumanPlanFromRow(row);
  const planMonth =
    options?.planMonth ??
    (options?.headers?.length
      ? resolvePlanMonthFromRow(row, options.headers, { planText: planTextEarly })
      : undefined);

  if (!planText.trim()) {
    return {
      mappings: [],
      overallReasoning: "下步工作计划为空",
      status: "empty",
    };
  }

  if (options?.stubOnly) {
    return extractPlanWeaponsByRules(planText, planMonth);
  }

  const resp = await fetch("/api/ai-gap-analysis-referee/extract-plan-weapons", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ planText, planMonth }),
    signal: options?.signal,
  });
  const payload = (await resp.json()) as {
    ok?: boolean;
    result?: PlanWeaponExtractResult;
    error?: string;
  };
  if (!resp.ok || payload.ok === false || !payload.result) {
    throw new Error(payload.error ?? `HTTP ${resp.status}`);
  }
  return payload.result;
}

/** 服务端解析（API route 内使用） */
export function parsePlanWeaponLlmOutput(
  raw: string,
  planMonth?: PlanMonthContext
): PlanWeaponExtractResult {
  const names = getStandardWeaponNames();
  const result = parsePlanWeaponExtractResponse(raw, names, planMonth);
  if (result.status === "error") return result;
  return { ...result, status: "success" };
}
