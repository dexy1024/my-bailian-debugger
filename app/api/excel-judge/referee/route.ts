import { NextResponse } from "next/server";
import {
  EXPORT_EXTRA_COLUMNS,
  resolveCounterColumnsFromHeaders,
  snapshotCounterFieldsForRow,
  stubRefereeJudge,
  type RefereeMapping,
} from "@/app/lib/excel-referee";
import {
  clipLogText,
  writeExcelRefereeLog,
} from "@/app/lib/excel-referee-logger";
import {
  refereeAllRowsLlm,
  refereeStep1HumanExtract,
  refereeStep2AiExtract,
  refereeStep3MappingAnalysis,
  type StepResult,
} from "@/app/lib/excel-referee-llm";
import { loadKnowledgeBase } from "@/app/lib/knowledge-base";
import { getOpenAiCompatibleLlmConfig } from "@/app/lib/llm-env";

// 服务器启动时预加载知识库（可选的预热）
try {
  const kb = loadKnowledgeBase();
  console.log(
    `[KnowledgeBase] 已加载：${kb.weapons.length} 个营销武器，` +
    `${kb.dimensions.length} 个维度标签`
  );
} catch (e) {
  console.warn("[KnowledgeBase] 预加载失败:", e);
}

export type RefereeRequestBody = {
  sheetName?: string;
  manualColumnA: string;
  manualColumnB: string;
  aiColumn: string;
  exposedColumns: string[];
  rows: Record<string, string>[];
  /** true 时不调用模型，仅占位结果 */
  stubOnly?: boolean;
  /** 仅对这些 **原始行下标**（0-based）裁判；不传或空数组表示全表 */
  rowIndices?: number[];
  /** 分步骤执行：1=人工打标 2=AI打标 3=咬合分析；不传则执行完整流程 */
  step?: 1 | 2 | 3;
};

function isPlainObjectRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isStringNonEmpty(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}

function maxReferreeRows(): number {
  const n = Number(process.env.EXCEL_REFEREE_MAX_ROWS);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 2000) : 400;
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "请求体不是合法 JSON" }, { status: 400 });
  }

  if (!isPlainObjectRecord(body)) {
    return NextResponse.json({ ok: false, error: "请求体应为对象" }, { status: 400 });
  }

  const manualA = body.manualColumnA;
  const manualB = body.manualColumnB;
  const aiCol = body.aiColumn;
  const exposed = body.exposedColumns;
  const rows = body.rows;
  const stubOnly = body.stubOnly === true;
  const rowIndicesRaw = body.rowIndices;
  const step = body.step as 1 | 2 | 3 | undefined;

  if (
    !isStringNonEmpty(manualA) ||
    !isStringNonEmpty(manualB) ||
    !isStringNonEmpty(aiCol)
  ) {
    return NextResponse.json(
      { ok: false, error: "缺少 manualColumnA / manualColumnB / aiColumn" },
      { status: 400 }
    );
  }

  const colA = manualA.trim();
  const colB = manualB.trim();
  const colAi = aiCol.trim();
  const mappingCols = [colA, colB, colAi];
  if (new Set(mappingCols).size !== mappingCols.length) {
    return NextResponse.json({ ok: false, error: "三列映射必须互不相同" }, { status: 400 });
  }

  if (!Array.isArray(exposed) || exposed.length === 0) {
    return NextResponse.json({ ok: false, error: "exposedColumns 必须为非空数组" }, { status: 400 });
  }

  if (!exposed.every((c): c is string => typeof c === "string" && c.trim().length > 0)) {
    return NextResponse.json({ ok: false, error: "exposedColumns 项必须为非空字符串" }, { status: 400 });
  }

  if (!Array.isArray(rows)) {
    return NextResponse.json({ ok: false, error: "rows 必须为数组" }, { status: 400 });
  }

  const cap = maxReferreeRows();
  if (rows.length > cap) {
    return NextResponse.json(
      { ok: false, error: `行数超过上限 ${cap}（可用环境变量 EXCEL_REFEREE_MAX_ROWS 调整，≤2000）` },
      { status: 400 }
    );
  }

  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    if (!isPlainObjectRecord(r)) {
      return NextResponse.json({ ok: false, error: `rows[${i}] 应为对象` }, { status: 400 });
    }
    for (const [k, v] of Object.entries(r)) {
      if (typeof v !== "string") {
        return NextResponse.json({ ok: false, error: `rows[${i}].${k} 必须为字符串` }, { status: 400 });
      }
    }
  }

  if (rows.length > 0) {
    const keys = new Set(Object.keys(rows[0] as Record<string, string>));
    for (const col of mappingCols) {
      if (!keys.has(col)) {
        return NextResponse.json(
          { ok: false, error: `列「${col}」不存在于上传数据的首行行结构` },
          { status: 400 }
        );
      }
    }
    for (const ec of exposed) {
      const t = typeof ec === "string" ? ec.trim() : "";
      if (!keys.has(t)) {
        return NextResponse.json({ ok: false, error: `透出列「${t}」不存在于数据中` }, { status: 400 });
      }
    }
  }

  let targetIndices: number[] = rows.map((_, i) => i);
  if (Array.isArray(rowIndicesRaw) && rowIndicesRaw.length > 0) {
    const parsedIdx = rowIndicesRaw
      .map((x) => (typeof x === "number" && Number.isInteger(x) ? x : Number.parseInt(String(x), 10)))
      .filter((i) => Number.isFinite(i) && i >= 0 && i < rows.length);
    targetIndices = [...new Set(parsedIdx.map((i) => Math.trunc(i)))].sort((a, b) => a - b);
    if (targetIndices.length === 0) {
      return NextResponse.json({ ok: false, error: "rowIndices 中无有效行下标" }, { status: 400 });
    }
  }

  const mapping: RefereeMapping = {
    manualColumnA: colA,
    manualColumnB: colB,
    aiColumn: colAi,
  };

  const exposedNormalized = (exposed as string[]).map((c) => String(c).trim());

  const sheetHeaders =
    rows.length > 0 ? Object.keys(rows[0] as Record<string, string>) : ([] as string[]);
  const counterColumnsResolved = resolveCounterColumnsFromHeaders(sheetHeaders);

  const llmConfig = getOpenAiCompatibleLlmConfig();
  const apiKey = llmConfig?.apiKey ?? "";
  const llmBaseUrl = llmConfig?.baseUrl;
  const llmModel = llmConfig?.model;
  const isSingleRowRun = targetIndices.length === 1;
  const sheetName = typeof body.sheetName === "string" ? body.sheetName : undefined;
  const tStart = Date.now();

  const counterAtTargetRow =
    isSingleRowRun && rows[targetIndices[0]]
      ? snapshotCounterFieldsForRow(rows[targetIndices[0]] as Record<string, string>, sheetHeaders)
      : undefined;

  const singleRowPreview =
    isSingleRowRun && rows[targetIndices[0]] && counterAtTargetRow
      ? (() => {
          const row = rows[targetIndices[0]] as Record<string, string>;
          const a = String(row[mapping.manualColumnA] ?? "");
          const b = String(row[mapping.manualColumnB] ?? "");
          const ai = String(row[mapping.aiColumn] ?? "");
          return {
            rowIndex0: targetIndices[0],
            dataRowNumber: targetIndices[0] + 1,
            ...counterAtTargetRow,
            manualColumnA_len: a.length,
            manualColumnB_len: b.length,
            aiColumn_len: ai.length,
            // 记录完整原始内容，不再截断，方便查看提交给大模型的原始数据
            manualColumnA_full: a,
            manualColumnB_full: b,
            aiColumn_full: ai,
          };
        })()
      : undefined;

  await writeExcelRefereeLog({
    event: "referee_start",
    execution: isSingleRowRun ? "single_row" : "batch",
    rowIndices: targetIndices,
    sheetRowCount: rows.length,
    sheetName,
    counterColumnsResolved,
    willUseStub: stubOnly || !apiKey,
    model: !stubOnly && apiKey ? llmModel : undefined,
    llmProvider: llmConfig?.provider,
    mapping,
    singleRowPreview,
    step, // 记录当前步骤，用于日志区分显示内容
  });

  if (stubOnly || !apiKey) {
    const { results, rowCount } = stubRefereeJudge(
      rows as Record<string, string>[],
      mapping,
      targetIndices
    );
    const durationMs = Date.now() - tStart;
    await writeExcelRefereeLog({
      event: "referee_done",
      execution: isSingleRowRun ? "single_row" : "batch",
      mode: "stub",
      durationMs,
      rowIndices: targetIndices,
      processedCount: rowCount,
      sheetName,
      counterColumnsResolved,
      ...(counterAtTargetRow && { counterAtTargetRow }),
      results: results.map((r) => ({
        rowIndex: r.rowIndex,
        AI_判定结果: r.AI_判定结果,
        AI_采纳率得分: clipLogText(r.AI_采纳率得分, 120),
        extracted_ai_dimensions: clipLogText(r.extracted_ai_dimensions, 400),
        extracted_human_actions: clipLogText(r.extracted_human_actions, 400),
      })),
    });
    return NextResponse.json({
      ok: true,
      mode: "stub" as const,
      summary: {
        rowCount: rows.length,
        processedCount: rowCount,
        targetRowIndices: targetIndices,
        sheetName: typeof body.sheetName === "string" ? body.sheetName : undefined,
        exposedColumns: exposedNormalized,
        mapping,
        extraColumns: [...EXPORT_EXTRA_COLUMNS],
        hint: apiKey
          ? "stubOnly=true"
          : "未检测到 AIHUBMIX_API_KEY 或 BAILIAN_API_KEY / DASHSCOPE_API_KEY",
      },
      results,
    });
  }

  // 根据 step 参数选择不同的处理方式
  let results: {
    rowIndex: number;
    AI_判定结果: string;
    AI_采纳率得分: string;
    extracted_ai_dimensions: string;
    extracted_human_actions: string;
    mapping_analysis: string;
  }[] = [];

  if (step && targetIndices.length === 1) {
    // 分步骤单行处理
    const rowIndex = targetIndices[0];
    const row = rows[rowIndex] as Record<string, string>;
    const manualA = String(row[mapping.manualColumnA] ?? "");
    const manualB = String(row[mapping.manualColumnB] ?? "");
    const aiText = String(row[mapping.aiColumn] ?? "");

    let stepResult: StepResult;

    switch (step) {
      case 1:
        stepResult = await refereeStep1HumanExtract({
          apiKey,
          baseUrl: llmBaseUrl,
          model: llmModel,
          row,
          rowIndex,
          mapping,
          rowHeaders: sheetHeaders,
        });
        break;
      case 2:
        stepResult = await refereeStep2AiExtract({
          apiKey,
          baseUrl: llmBaseUrl,
          model: llmModel,
          row,
          rowIndex,
          mapping,
          rowHeaders: sheetHeaders,
        });
        break;
      case 3:
        stepResult = await refereeStep3MappingAnalysis({
          apiKey,
          baseUrl: llmBaseUrl,
          model: llmModel,
          row,
          rowIndex,
          mapping,
          rowHeaders: sheetHeaders,
          manualA,
          manualB,
          aiText,
        });
        break;
      default:
        throw new Error("无效的 step 参数");
    }

    // 根据步骤只返回对应字段，保留其他字段为 undefined 以支持前端增量合并
    const stepResultData: {
      rowIndex: number;
      AI_判定结果: string;
      AI_采纳率得分: string;
      extracted_ai_dimensions?: string;
      extracted_human_actions?: string;
      mapping_analysis?: string;
      text_segmentation?: { identified_gaps_text?: string; identified_actions_text?: string };
    } = {
      rowIndex,
      AI_判定结果: stepResult.AI_判定结果 ?? "",
      AI_采纳率得分: stepResult.AI_采纳率得分 ?? "",
    };

    // 步骤1返回人工提取结果
    if (step === 1) {
      stepResultData.extracted_human_actions = stepResult.extracted_human_actions ?? "";
      if (stepResult.text_segmentation) {
        stepResultData.text_segmentation = stepResult.text_segmentation;
      }
    }

    // 步骤2返回AI提取结果
    if (step === 2) {
      stepResultData.extracted_ai_dimensions = stepResult.extracted_ai_dimensions ?? "";
      if (stepResult.text_segmentation) {
        stepResultData.text_segmentation = stepResult.text_segmentation;
      }
    }

    // 步骤3返回判定结果和映射分析
    if (step === 3) {
      stepResultData.mapping_analysis = stepResult.mapping_analysis ?? "";
    }

    results = [stepResultData];
  } else {
    // 完整流程（批量或不分步骤）
    const llmRows = await refereeAllRowsLlm({
      rows: rows as Record<string, string>[],
      mapping,
      apiKey,
      baseUrl: llmBaseUrl,
      model: llmModel,
      rowIndices: targetIndices,
    });

    results = llmRows.map((r) => ({
      rowIndex: r.rowIndex,
      AI_判定结果: r.AI_判定结果,
      AI_采纳率得分: r.AI_采纳率得分,
      extracted_ai_dimensions: r.extracted_ai_dimensions ?? "",
      extracted_human_actions: r.extracted_human_actions ?? "",
      mapping_analysis: r.mapping_analysis ?? "",
    }));
  }

  const durationMs = Date.now() - tStart;
  await writeExcelRefereeLog({
    event: "referee_done",
    execution: isSingleRowRun ? "single_row" : "batch",
    mode: "llm",
    durationMs,
    rowIndices: targetIndices,
    processedCount: targetIndices.length,
    sheetName,
    counterColumnsResolved,
    ...(counterAtTargetRow && { counterAtTargetRow }),
    model: llmModel,
    llmProvider: llmConfig?.provider,
    results: results.map((r) => ({
      rowIndex: r.rowIndex,
      AI_判定结果: r.AI_判定结果,
      AI_采纳率得分: clipLogText(r.AI_采纳率得分, 120),
      extracted_ai_dimensions: clipLogText(r.extracted_ai_dimensions, 400),
      extracted_human_actions: clipLogText(r.extracted_human_actions, 400),
      mapping_analysis: clipLogText(r.mapping_analysis, 400),
    })),
  });

  return NextResponse.json({
    ok: true,
    mode: "llm" as const,
    summary: {
      rowCount: rows.length,
      processedCount: targetIndices.length,
      targetRowIndices: targetIndices,
      sheetName: typeof body.sheetName === "string" ? body.sheetName : undefined,
      exposedColumns: exposedNormalized,
      mapping,
      extraColumns: [...EXPORT_EXTRA_COLUMNS],
      model: llmModel,
      llmProvider: llmConfig?.provider,
    },
    results,
  });
}
