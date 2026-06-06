import * as XLSX from "xlsx";
import { pickHumanPlanFromRow } from "./build-ai-input";
import {
  enrichPlanWeaponMappings,
  getRowCounterFields,
  getSourceHeadersExcludingCounter,
  resolvePlanMonthFromRow,
  stringifyPlanWeaponGoals,
} from "./plan-action-context";
import { getWeaponCodeByName } from "@/app/lib/marketing-weapon-catalog";
import { resolveCounterColumnsFromHeaders } from "@/app/lib/excel-referee";
import { parsePlanWeaponMappingsJson } from "./plan-weapon-mappings-json";
import type { PlanWeaponMappingItem, WorkbenchRow } from "./types";

const WEAPON_DETAIL_HEADERS = [
  "行动序号",
  "行动摘要",
  "行动原文",
  "武器code",
  "武器名称",
  "专柜号",
  "专柜名称",
  "目标与目标值",
  "开始日期",
  "结束日期",
  "日期来源",
  "匹配说明",
] as const;

export type PlanWeaponExportRow = Record<string, string>;

/** 一条源记录 × 每个行动 × 每个武器 → 多行 */
export function flattenRowsForPlanWeaponExport(
  headers: string[],
  rows: WorkbenchRow[]
): PlanWeaponExportRow[] {
  const counterCols = resolveCounterColumnsFromHeaders(headers);
  const sourceHeaders = getSourceHeadersExcludingCounter(headers, counterCols);

  const out: PlanWeaponExportRow[] = [];

  for (const row of rows) {
    const rowData = row as unknown as Record<string, string>;
    const planMonth = resolvePlanMonthFromRow(rowData, headers, {
      planText: pickHumanPlanFromRow(rowData),
    });
    const mappings = enrichPlanWeaponMappings(
      parsePlanWeaponMappingsJson(row.planWeaponMappingsJson),
      planMonth
    );
    const counter = getRowCounterFields(rowData, headers);
    const base: PlanWeaponExportRow = {
      数据行序号: String(row._rowId + 1),
      下步工作计划原文: pickHumanPlanFromRow(rowData),
      计划武器提取状态: row.planWeaponExtractStatus ?? "pending",
      提取失败说明: row.planWeaponExtractError ?? "",
    };
    for (const h of sourceHeaders) {
      base[h] = String(row[h] ?? "");
    }

    if (mappings.length === 0) {
      out.push(emptyWeaponExportRow(base, counter));
      continue;
    }

    for (const m of mappings) {
      out.push(...mappingToExportRows(base, m, counter));
    }
  }

  return out;
}

function emptyWeaponExportRow(
  base: PlanWeaponExportRow,
  counter: { counterCode: string; counterName: string }
): PlanWeaponExportRow {
  return {
    ...base,
    行动序号: "",
    行动摘要: "",
    行动原文: "",
    武器code: "",
    武器名称: "",
    专柜号: counter.counterCode,
    专柜名称: counter.counterName,
    目标与目标值: "[]",
    开始日期: "",
    结束日期: "",
    日期来源: "",
    匹配说明: "",
  };
}

function mappingToExportRows(
  base: PlanWeaponExportRow,
  mapping: PlanWeaponMappingItem,
  counter: { counterCode: string; counterName: string }
): PlanWeaponExportRow[] {
  const actionBase: PlanWeaponExportRow = {
    ...base,
    行动序号: String(mapping.actionIndex),
    行动摘要: mapping.actionSummary,
    行动原文: mapping.actionQuote,
    专柜号: counter.counterCode,
    专柜名称: counter.counterName,
    目标与目标值: stringifyPlanWeaponGoals(mapping.goals ?? []),
    开始日期: mapping.startDate ?? "",
    结束日期: mapping.endDate ?? "",
    日期来源:
      mapping.dateSource === "action_explicit"
        ? "行动内日期"
        : mapping.dateSource === "month_default"
          ? "整月默认"
          : "",
    匹配说明: mapping.reasoning ?? "",
  };

  if (!mapping.weapons.length) {
    return [{ ...actionBase, 武器code: "", 武器名称: "" }];
  }

  return mapping.weapons.map((weaponName) => ({
    ...actionBase,
    武器code: getWeaponCodeByName(weaponName) ?? "",
    武器名称: weaponName,
  }));
}

export function getPlanWeaponExportColumns(headers: string[]): string[] {
  const counterCols = resolveCounterColumnsFromHeaders(headers);
  const sourceHeaders = getSourceHeadersExcludingCounter(headers, counterCols);
  return [
    "数据行序号",
    ...sourceHeaders,
    "下步工作计划原文",
    "计划武器提取状态",
    "提取失败说明",
    ...WEAPON_DETAIL_HEADERS,
  ];
}

export function exportPlanWeaponsToXlsx(
  filename: string,
  sheetName: string,
  headers: string[],
  rows: WorkbenchRow[]
): { exportedRows: number; sourceRows: number } {
  const flatRows = flattenRowsForPlanWeaponExport(headers, rows);
  const columns = getPlanWeaponExportColumns(headers);
  const aoa: string[][] = [
    columns,
    ...flatRows.map((r) => columns.map((col) => r[col] ?? "")),
  ];

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const safeName =
    (sheetName || "计划武器").replace(/[\\/:*?\[\]]/g, "_").slice(0, 31) || "计划武器";
  XLSX.utils.book_append_sheet(wb, ws, safeName);

  const base = filename.replace(/\.(xlsx|xls|csv)$/i, "") || "export";
  XLSX.writeFile(wb, `${base}-plan-weapons.xlsx`);

  return { exportedRows: flatRows.length, sourceRows: rows.length };
}

/** 至少有一条已完成提取（success / empty） */
export function countPlanWeaponExportableRows(rows: WorkbenchRow[]): number {
  return rows.filter(
    (r) =>
      r.planWeaponExtractStatus === "success" ||
      r.planWeaponExtractStatus === "empty" ||
      parsePlanWeaponMappingsJson(r.planWeaponMappingsJson).length > 0
  ).length;
}
