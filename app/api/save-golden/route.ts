import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { NextResponse } from "next/server";

/** 仅允许安全文件名，防止路径穿越 */
function sanitizeFilename(name: string): string | null {
  const s = name.trim();
  if (!s || s.length > 80) return null;
  if (!/^[a-zA-Z0-9_\-\u4e00-\u9fa5]+$/.test(s)) return null;
  return s;
}

export async function POST(request: Request) {
  if (process.env.NODE_ENV === "production") {
    return NextResponse.json(
      { success: false, error: "save-golden 仅允许在开发环境使用" },
      { status: 403 }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, error: "请求体不是合法 JSON" }, { status: 400 });
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ success: false, error: "请求体应为对象" }, { status: 400 });
  }

  const record = body as Record<string, unknown>;
  const slugRaw =
    typeof record.slug === "string"
      ? record.slug
      : typeof record.filename === "string"
        ? record.filename
        : undefined;

  const { slug: _s, filename: _f, ...snapshot } = record;

  const base =
    (slugRaw && sanitizeFilename(slugRaw)) ??
    `snapshot-${new Date().toISOString().replace(/[:.]/g, "-")}`;

  const dir = join(process.cwd(), "golden");
  mkdirSync(dir, { recursive: true });
  const relativePath = join("golden", `${base}.json`);
  const filePath = join(process.cwd(), relativePath);

  writeFileSync(filePath, JSON.stringify(snapshot, null, 2), "utf-8");

  return NextResponse.json({
    success: true,
    relativePath: relativePath.split(/[/\\]/).join("/"),
  });
}
