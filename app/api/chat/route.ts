import { NextResponse } from "next/server";
import { cleanModelOutputObject, loadEmployeeRoster } from "@/app/lib/name-cleaner";
import { preprocessSTTData } from "@/app/lib/stt-processor";

type BailianResponse = {
  output?: unknown;
  data?: unknown;
  out_put?: unknown;
  [key: string]: unknown;
};

function tryParseJsonString(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return value;

  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

function findOutPutField(payload: unknown, depth = 0): unknown {
  if (depth > 8 || payload == null) return undefined;

  const normalized = tryParseJsonString(payload);
  if (normalized == null) return undefined;

  if (Array.isArray(normalized)) {
    for (const item of normalized) {
      const found = findOutPutField(item, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  if (typeof normalized !== "object") return undefined;

  const record = normalized as Record<string, unknown>;
  if ("out_put" in record) return record.out_put;

  for (const value of Object.values(record)) {
    const found = findOutPutField(value, depth + 1);
    if (found !== undefined) return found;
  }

  return undefined;
}

export async function POST(request: Request) {
  const routeStart = Date.now();

  try {
    const body = await request.json();
    const text = typeof body?.text === "string" ? body.text.trim() : "";
    const skipPreprocess = Boolean(body?.skipPreprocess);

    if (!text) {
      return NextResponse.json(
        { success: false, error: "请求体缺少有效的 text 字段" },
        { status: 400 }
      );
    }

    const apiKey = process.env.BAILIAN_API_KEY?.trim();
    const appId = process.env.BAILIAN_APP_ID?.trim();

    if (!apiKey || !appId) {
      return NextResponse.json(
        { success: false, error: "服务端缺少 BAILIAN_API_KEY 或 BAILIAN_APP_ID 环境变量" },
        { status: 500 }
      );
    }

    const processedText = preprocessSTTData(text);
    const promptText = skipPreprocess ? text : processedText.trim() || text;
    /** 回传给前端展示用：预处理器未识别出段落时也不要返回空串，避免覆盖本地已算好的文案 */
    const processedTextOut = processedText.trim() || text;
    const requestMode = skipPreprocess ? "raw" : "processed";
    console.info(
      JSON.stringify({
        tag: "stt_preprocess",
        mode: requestMode,
        rawLength: text.length,
        processedLength: promptText.length,
      })
    );

    // 百炼应用调用示例：POST /api/v1/apps/{appId}/completion
    // 标准大模型请求体包含 input + parameters + debug
    const bailianStart = Date.now();
    const bailianResp = await fetch(
      `https://dashscope.aliyuncs.com/api/v1/apps/${appId}/completion`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        // 工作流节点用内置 query；应用入口仍校验 Prompt，需同时传入同一段文本
        body: JSON.stringify({
          input: {
            query: promptText,
            Prompt: promptText,
          },
          parameters: {},
          debug: {},
        }),
      }
    );
    const bailianCostMs = Date.now() - bailianStart;
    const requestId =
      bailianResp.headers.get("x-dashscope-request-id") ??
      bailianResp.headers.get("x-request-id") ??
      "unknown";

    const bailianJson = (await bailianResp.json()) as BailianResponse;

    if (!bailianResp.ok) {
      console.info(
        JSON.stringify({
          tag: "bailian_call",
          mode: requestMode,
          ok: false,
          bailianStatus: bailianResp.status,
          bailianCostMs,
          totalCostMs: Date.now() - routeStart,
          requestId,
        })
      );
      return NextResponse.json(
        {
          success: false,
          error:
            (bailianJson as { message?: string })?.message ||
            `百炼接口请求失败，HTTP ${bailianResp.status}`,
          processedText: processedTextOut,
        },
        { status: 502 }
      );
    }

    const rawOutPut = findOutPutField(bailianJson);
    if (rawOutPut === undefined) {
      console.info(
        JSON.stringify({
          tag: "bailian_call",
          mode: requestMode,
          ok: false,
          bailianStatus: bailianResp.status,
          bailianCostMs,
          totalCostMs: Date.now() - routeStart,
          requestId,
          reason: "out_put_not_found",
        })
      );
      return NextResponse.json(
        {
          success: false,
          error: `百炼返回中未找到 out_put 字段，返回顶层字段: ${Object.keys(
            bailianJson as Record<string, unknown>
          ).join(", ")}`,
          processedText: processedTextOut,
        },
        { status: 500 }
      );
    }

    try {
      const parsed =
        typeof rawOutPut === "string" ? JSON.parse(rawOutPut) : rawOutPut;
      console.info(
        JSON.stringify({
          tag: "bailian_call",
          mode: requestMode,
          ok: true,
          bailianStatus: bailianResp.status,
          bailianCostMs,
          totalCostMs: Date.now() - routeStart,
          requestId,
        })
      );
      const employeeRoster = loadEmployeeRoster();
      const cleaned =
        typeof parsed === "object" && parsed !== null
          ? cleanModelOutputObject(parsed as Record<string, unknown>, {
              employees: employeeRoster,
              genericWords: ["大家", "全体", "null", "unknown"],
            })
          : {
              data: parsed,
              stats: {
                roleMappingRenamedCount: 0,
                roleMappingPositionUpdatedCount: 0,
                roleMappingDroppedCount: 0,
                assigneeRenamedCount: 0,
                descriptionReplacedCount: 0,
              },
            };

      console.info(
        JSON.stringify({
          tag: "name_cleaning",
          employeeCount: employeeRoster.length,
          roleMappingRenamedCount: cleaned.stats.roleMappingRenamedCount,
          roleMappingPositionUpdatedCount: cleaned.stats.roleMappingPositionUpdatedCount,
          roleMappingDroppedCount: cleaned.stats.roleMappingDroppedCount,
          assigneeRenamedCount: cleaned.stats.assigneeRenamedCount,
        })
      );

      return NextResponse.json({ success: true, data: cleaned.data, processedText: processedTextOut });
    } catch (parseError) {
      console.info(
        JSON.stringify({
          tag: "bailian_call",
          mode: requestMode,
          ok: false,
          bailianStatus: bailianResp.status,
          bailianCostMs,
          totalCostMs: Date.now() - routeStart,
          requestId,
          reason: "out_put_parse_failed",
        })
      );
      return NextResponse.json(
        {
          success: false,
          error: `out_put JSON 解析失败: ${
            parseError instanceof Error ? parseError.message : "未知错误"
          }`,
          processedText: processedTextOut,
        },
        { status: 500 }
      );
    }
  } catch (error) {
    console.info(
      JSON.stringify({
        tag: "bailian_call",
        ok: false,
        totalCostMs: Date.now() - routeStart,
        reason: "route_exception",
        message: error instanceof Error ? error.message : "unknown_error",
      })
    );
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "请求处理失败",
      },
      { status: 500 }
    );
  }
}
