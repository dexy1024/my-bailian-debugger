import { NextResponse } from "next/server";
import type { FeedbackPayload, FeedbackSuccessResponse } from "@/app/lib/types";

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}

function parseFeedbackPayload(body: unknown): FeedbackPayload | { error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "请求体应为对象" };
  }

  const record = body as Record<string, unknown>;
  const { reportId, userId, tags, comment } = record;

  if (!isNonEmptyString(reportId)) {
    return { error: "reportId 必须为非空字符串" };
  }
  if (!isNonEmptyString(userId)) {
    return { error: "userId 必须为非空字符串" };
  }
  if (!Array.isArray(tags)) {
    return { error: "tags 必须为数组" };
  }
  if (tags.length < 1) {
    return { error: "请至少选择一个标签" };
  }
  if (!tags.every((t) => typeof t === "string" && t.trim().length > 0)) {
    return { error: "tags 项必须为非空字符串" };
  }
  if (typeof comment !== "string") {
    return { error: "comment 必须为字符串" };
  }
  if (comment.length > 200) {
    return { error: "comment 不能超过 200 字" };
  }

  return {
    reportId: reportId.trim(),
    userId: userId.trim(),
    tags: tags.map((t) => String(t).trim()),
    comment,
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ code: 400, message: "请求体不是合法 JSON" }, { status: 400 });
  }

  const parsed = parseFeedbackPayload(body);
  if ("error" in parsed) {
    return NextResponse.json({ code: 400, message: parsed.error }, { status: 400 });
  }

  // Mock 落库延迟
  await delay(500);

  const payload: FeedbackSuccessResponse = {
    code: 200,
    message: "吐槽已收到！",
    data: { feedbackId: 1234 },
  };

  void parsed; // 预留：后续写入数据库时使用 parsed

  return NextResponse.json(payload);
}
