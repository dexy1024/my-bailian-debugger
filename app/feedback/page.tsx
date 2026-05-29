"use client";

import Link from "next/link";
import {
  DEMO_FEEDBACK_REPORT_ID,
  DEMO_FEEDBACK_USER_ID,
  FeedbackModal,
} from "@/app/components/FeedbackModal";

export default function FeedbackDemoPage() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-zinc-50 px-6 py-16 text-zinc-900">
      <div className="w-full max-w-lg rounded-2xl border border-zinc-200 bg-white p-8 shadow-sm">
        <p className="mb-6 text-sm">
          <Link href="/" className="text-blue-600 underline-offset-2 hover:underline">
            ← 返回首页
          </Link>
        </p>

        <h1 className="text-2xl font-semibold tracking-tight">AI 误判 · 一键吐槽</h1>
        <p className="mt-2 text-sm leading-relaxed text-zinc-600">
          独立演示页：不依赖 Excel 上传、列映射或 AI 裁判。选标签并提交即可走通{" "}
          <code className="rounded bg-zinc-100 px-1 py-0.5 text-xs">POST /api/feedback</code>。
        </p>

        <dl className="mt-6 space-y-2 rounded-lg border border-zinc-100 bg-zinc-50/80 px-4 py-3 font-mono text-xs text-zinc-600">
          <div className="flex gap-2">
            <dt className="shrink-0 text-zinc-500">reportId</dt>
            <dd>{DEMO_FEEDBACK_REPORT_ID}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="shrink-0 text-zinc-500">userId</dt>
            <dd>{DEMO_FEEDBACK_USER_ID}</dd>
          </div>
        </dl>

        <div className="mt-8 flex justify-center">
          <FeedbackModal triggerLabel="一键吐槽（Demo）" />
        </div>
      </div>
    </main>
  );
}
