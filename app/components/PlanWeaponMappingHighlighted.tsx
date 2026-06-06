"use client";

import { useMemo } from "react";
import { pickHumanPlanFromRow } from "@/app/lib/ai-gap-analysis-referee/build-ai-input";
import {
  enrichPlanWeaponMappings,
  getRowCounterFields,
  resolvePlanMonthFromRow,
} from "@/app/lib/ai-gap-analysis-referee/plan-action-context";
import type {
  PlanWeaponExtractStatus,
  PlanWeaponGoal,
  PlanWeaponMappingItem,
} from "@/app/lib/ai-gap-analysis-referee/types";
import { getWeaponCodeByName } from "@/app/lib/marketing-weapon-catalog";

const WEAPON_BADGE =
  "inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/20 px-1.5 py-0.5 text-[11px] font-medium text-amber-300";

const META_LABEL = "text-[10px] font-medium uppercase tracking-wide text-slate-500";

const STATUS_LABEL: Record<PlanWeaponExtractStatus, string> = {
  pending: "未提取",
  extracting: "提取中…",
  success: "",
  error: "提取失败",
  empty: "无下步计划",
};

function dateSourceLabel(source?: PlanWeaponMappingItem["dateSource"]): string {
  if (source === "action_explicit") return "行动内日期";
  if (source === "month_default") return "整月默认";
  return "";
}

function GoalsBlock({ goals }: { goals: PlanWeaponGoal[] }) {
  if (!goals.length) {
    return <span className="text-slate-500">（未识别目标）</span>;
  }
  return (
    <ul className="mt-0.5 space-y-0.5">
      {goals.map((g, i) => (
        <li key={`${g.target}-${g.value}-${i}`} className="text-slate-300">
          <span className="text-violet-300/90">{g.target || "目标"}</span>
          {g.value ? (
            <>
              <span className="text-slate-600"> · </span>
              <span className="font-mono text-emerald-300/90">{g.value}</span>
            </>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export function PlanWeaponMappingHighlighted({
  mappings: rawMappings,
  status,
  error,
  headers,
  row,
}: {
  mappings: PlanWeaponMappingItem[];
  status?: PlanWeaponExtractStatus;
  error?: string;
  headers?: readonly string[];
  row?: Record<string, string | number>;
}) {
  const s = status ?? "pending";

  const counter = useMemo(() => {
    if (!headers?.length || !row) return { counterCode: "", counterName: "" };
    return getRowCounterFields(
      Object.fromEntries(
        Object.entries(row).map(([k, v]) => [k, String(v ?? "")])
      ),
      headers
    );
  }, [headers, row]);

  const mappings = useMemo(() => {
    if (!headers?.length || !row) return rawMappings;
    const rowData = Object.fromEntries(
      Object.entries(row).map(([k, v]) => [k, String(v ?? "")])
    );
    const planMonth = resolvePlanMonthFromRow(rowData, headers, {
      planText: pickHumanPlanFromRow(rowData),
    });
    return enrichPlanWeaponMappings(rawMappings, planMonth);
  }, [rawMappings, headers, row]);

  if (s === "extracting") {
    return <span className="text-xs text-violet-300">提取中…</span>;
  }
  if (s === "pending") {
    return <span className="text-slate-600">—</span>;
  }
  if (s === "empty") {
    return <span className="text-xs text-slate-500">{STATUS_LABEL.empty}</span>;
  }
  if (s === "error") {
    return (
      <span className="text-xs text-rose-400" title={error}>
        {error || STATUS_LABEL.error}
      </span>
    );
  }

  if (!mappings.length) {
    return <span className="text-xs text-slate-500">未识别到行动计划</span>;
  }

  const showCounter = Boolean(counter.counterCode || counter.counterName);

  return (
    <div className="max-w-lg space-y-2 text-xs">
      {showCounter ? (
        <div className="rounded border border-slate-700/60 bg-slate-900/40 px-2 py-1.5">
          <p className={META_LABEL}>专柜</p>
          <p className="mt-0.5 text-slate-200">
            <span className="font-mono text-cyan-300/90">{counter.counterCode || "—"}</span>
            {counter.counterName ? (
              <span className="text-slate-400"> · {counter.counterName}</span>
            ) : null}
          </p>
        </div>
      ) : null}

      <ul className="space-y-2">
        {mappings.map((m, idx) => (
          <li
            key={`${m.actionIndex}-${m.weapons[0] ?? idx}`}
            className="rounded border border-violet-500/25 bg-slate-900/50 p-2.5"
          >
            <p className="font-medium text-slate-100">
              行动{m.actionIndex}
              {m.actionSummary ? `：${m.actionSummary}` : null}
            </p>
            {m.actionQuote && m.actionQuote !== m.actionSummary ? (
              <p className="mt-1 text-slate-500 leading-relaxed" title={m.actionQuote}>
                {m.actionQuote}
              </p>
            ) : null}

            <div className="mt-2 grid gap-1.5 border-t border-slate-700/50 pt-2">
              <div>
                <p className={META_LABEL}>日期</p>
                <p className="mt-0.5 font-mono text-slate-200">
                  {m.startDate && m.endDate ? (
                    <>
                      {m.startDate}
                      <span className="text-slate-600"> ~ </span>
                      {m.endDate}
                    </>
                  ) : (
                    <span className="text-slate-500">—</span>
                  )}
                  {m.dateSource ? (
                    <span className="ml-1.5 rounded bg-slate-800 px-1 py-0.5 text-[10px] text-violet-300/90">
                      {dateSourceLabel(m.dateSource)}
                    </span>
                  ) : null}
                </p>
              </div>

              <div>
                <p className={META_LABEL}>目标与目标值</p>
                <GoalsBlock goals={m.goals ?? []} />
              </div>

              <div>
                <p className={META_LABEL}>武器（code · 名称）</p>
                <div className="mt-1 flex flex-wrap gap-1">
                  {m.weapons.length ? (
                    m.weapons.map((w) => {
                      const code = getWeaponCodeByName(w);
                      return (
                        <span key={w} className={WEAPON_BADGE} title={w}>
                          {code ? (
                            <span className="font-mono text-amber-200/80">{code}</span>
                          ) : null}
                          <span>{w}</span>
                        </span>
                      );
                    })
                  ) : (
                    <span className="text-slate-500">（未匹配标准武器）</span>
                  )}
                </div>
              </div>
            </div>

            {m.reasoning ? (
              <p className="mt-2 border-t border-slate-800 pt-1.5 text-[10px] text-slate-600">
                {m.reasoning}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
