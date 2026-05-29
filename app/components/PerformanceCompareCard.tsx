import {
  buildPerformanceCompareCopy,
  type PerformanceCompareData,
  type PerformanceCompareStatus,
} from "@/app/lib/performance-compare";

const STATUS_TITLE_CLASS: Record<PerformanceCompareStatus, string> = {
  good: "text-green-500",
  bad: "text-red-500",
  no_benchmark: "text-zinc-400",
};

/** 固定两行文本区高度，避免列表卡片高度不齐 */
const TEXT_AREA_HEIGHT_CLASS = "h-[4.25rem]";

type PerformanceCompareCardProps = {
  data: PerformanceCompareData;
  /** 结论上下文，如「迪桑特-运动-XA10-A0DLJ」 */
  conclusionContext: string;
  /** 是否展示「已落盘」水印 */
  persisted?: boolean;
  className?: string;
};

export function PerformanceCompareCard({
  data,
  conclusionContext,
  persisted = false,
  className = "",
}: PerformanceCompareCardProps) {
  const { statusLabel, subtitle, status } = buildPerformanceCompareCopy(data);

  return (
    <article
      className={`overflow-hidden rounded-lg border border-zinc-200 bg-white ${className}`.trim()}
    >
      <header className="border-b border-zinc-200 bg-zinc-50 px-4 py-2.5">
        <p className="text-sm text-blue-600">
          结论 ({conclusionContext})
        </p>
      </header>

      <div className="relative px-4 py-4">
        {persisted ? (
          <span
            aria-hidden
            className="pointer-events-none absolute left-3 top-2 -rotate-12 select-none text-xs text-zinc-300"
          >
            已落盘
          </span>
        ) : null}

        <div
          className={`flex ${TEXT_AREA_HEIGHT_CLASS} flex-col justify-between`}
          aria-label={`结论 ${conclusionContext}`}
        >
          <p
            className={`h-12 shrink-0 overflow-hidden text-4xl font-bold leading-[3rem] ${STATUS_TITLE_CLASS[status]}`}
          >
            {statusLabel}
          </p>
          <p className="h-5 shrink-0 overflow-hidden text-sm font-normal leading-5 text-zinc-500">
            {subtitle || "\u00A0"}
          </p>
        </div>
      </div>
    </article>
  );
}
