"use client";

import Link from "next/link";
import { PerformanceCompareCard } from "@/app/components/PerformanceCompareCard";
import type { PerformanceCompareData } from "@/app/lib/performance-compare";

/** Mock：优先级 1 — 有同期，较同期表现好 */
const MOCK_PRIORITY_1: PerformanceCompareData = {
  currentAmount: 50_000.4,
  samePeriodAmount: 45_000,
  status: "good",
};

/** Mock：优先级 2 — 无同期、有均值，低于均值 */
const MOCK_PRIORITY_2: PerformanceCompareData = {
  currentAmount: 30_000,
  averageAmount: 35_000,
  status: "bad",
};

/** Mock：优先级 3 — 无同期且无均值，无参考对象 */
const MOCK_PRIORITY_3: PerformanceCompareData = {
  currentAmount: 120_000.6,
  status: "no_benchmark",
};

const MOCK_CASES = [
  {
    conclusionContext: "迪桑特-运动-XA10-A0DLJ",
    desc: "优先级 1 · 同期对比 · 状态：好",
    data: MOCK_PRIORITY_1,
    persisted: false,
  },
  {
    conclusionContext: "江诗丹顿-钟表-XA10-A0EQZ",
    desc: "优先级 2 · 同楼层同二级业种均值对比 · 状态：不好",
    data: MOCK_PRIORITY_2,
    persisted: true,
  },
  {
    conclusionContext: "天素-服饰-XA10-B1NEW",
    desc: "优先级 3 · 无参考对象 · 状态：无基准",
    data: MOCK_PRIORITY_3,
    persisted: false,
  },
] as const;

export default function PerformanceCompareDemoPage() {
  return (
    <main className="min-h-screen bg-zinc-100 px-6 py-12 text-zinc-900">
      <div className="mx-auto w-full max-w-md">
        <p className="mb-6 text-sm">
          <Link href="/" className="text-blue-600 underline-offset-2 hover:underline">
            ← 返回首页
          </Link>
        </p>

        <h1 className="text-2xl font-semibold tracking-tight">业绩对比卡片 · Demo</h1>
        <p className="mt-2 text-sm leading-relaxed text-zinc-600">
          参照业务 UI：头部「结论 (品牌-品类-编码)」，正文第一行状态字、第二行灰色辅助说明，固定两行高度。
        </p>

        <ul className="mt-8 space-y-4">
          {MOCK_CASES.map(({ conclusionContext, desc, data, persisted }) => (
            <li key={conclusionContext}>
              <p className="mb-2 text-xs text-zinc-500">{desc}</p>
              <PerformanceCompareCard
                data={data}
                conclusionContext={conclusionContext}
                persisted={persisted}
              />
            </li>
          ))}
        </ul>
      </div>
    </main>
  );
}
