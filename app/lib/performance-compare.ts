/** 业绩对比状态：好 / 不好 / 无基准 */
export type PerformanceCompareStatus = "good" | "bad" | "no_benchmark";

/** 离线计算好的业绩对比数据（与后端字段一一对应） */
export type PerformanceCompareData = {
  /** 本期金额（元，可为小数，展示时四舍五入） */
  currentAmount: number;
  /** 同期金额（元，可选） */
  samePeriodAmount?: number;
  /** 均值金额（元，可选） */
  averageAmount?: number;
  /** 对比结论状态 */
  status: PerformanceCompareStatus;
};

/** 降级展示模式：优先级 1 同期 → 2 均值 → 3 无参考 */
export type PerformanceCompareDisplayMode =
  | "same_period"
  | "average"
  | "none";

export type PerformanceCompareCopy = {
  mode: PerformanceCompareDisplayMode;
  /** 第一行：状态文案（好 / 不好 / 无基准） */
  statusLabel: string;
  /** 第二行：辅助说明（对比明细，可为空字符串但占位保留） */
  subtitle: string;
  status: PerformanceCompareStatus;
};

export const PERFORMANCE_COMPARE_STATUS_LABEL: Record<
  PerformanceCompareStatus,
  string
> = {
  good: "好",
  bad: "不好",
  no_benchmark: "-",
};

/**
 * 判定降级展示模式（优先级 1 → 2 → 3）。
 */
export function getPerformanceCompareDisplayMode(
  data: PerformanceCompareData
): PerformanceCompareDisplayMode {
  if (data.samePeriodAmount != null) return "same_period";
  if (data.averageAmount != null) return "average";
  return "none";
}

/**
 * 金额格式化：四舍五入为整数元，千分位逗号，后缀「元」。
 * @example formatAmountYuan(50000.4) => "50,000元"
 */
export function formatAmountYuan(amount: number): string {
  const rounded = Math.round(amount);
  const withCommas = rounded.toLocaleString("en-US");
  return `${withCommas}元`;
}

function formatCompareDelta(current: number, reference: number): string {
  if (reference === 0) return "—";
  const pct = Math.round(((current - reference) / reference) * 100);
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct}%`;
}

/**
 * 根据降级模式生成卡片两行文案。
 */
export function buildPerformanceCompareCopy(
  data: PerformanceCompareData
): PerformanceCompareCopy {
  const mode = getPerformanceCompareDisplayMode(data);
  const current = formatAmountYuan(data.currentAmount);

  if (mode === "same_period") {
    const reference = data.samePeriodAmount!;
    const delta = formatCompareDelta(data.currentAmount, reference);
    return {
      mode,
      status: data.status,
      statusLabel: PERFORMANCE_COMPARE_STATUS_LABEL[data.status],
      subtitle: `本期 ${current} · 同期 ${formatAmountYuan(reference)} · 较同期 ${delta}`,
    };
  }

  if (mode === "average") {
    const reference = data.averageAmount!;
    const delta = formatCompareDelta(data.currentAmount, reference);
    return {
      mode,
      status: data.status,
      statusLabel: PERFORMANCE_COMPARE_STATUS_LABEL[data.status],
      subtitle: `本期 ${current} · 同楼层同二级业种均值 ${formatAmountYuan(reference)} · 较均值 ${delta}`,
    };
  }

  return {
    mode,
    status: "no_benchmark",
    statusLabel: PERFORMANCE_COMPARE_STATUS_LABEL.no_benchmark,
    subtitle: `本期 ${current} · 暂无对比基准（无参考对象）`,
  };
}
