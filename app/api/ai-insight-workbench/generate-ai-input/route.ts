import { NextResponse } from "next/server";
import { buildAiInputFromRow } from "@/app/lib/ai-insight-workbench/build-ai-input";

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as { row?: Record<string, string> };
    const row = body.row;
    if (!row || typeof row !== "object") {
      return NextResponse.json({ ok: false, error: "缺少 row" }, { status: 400 });
    }

    const aiInput = buildAiInputFromRow(row);
    return NextResponse.json({ ok: true, aiInput });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "生成 AI 输入失败";
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}
