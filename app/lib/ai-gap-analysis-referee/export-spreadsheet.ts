import * as XLSX from "xlsx";
import { formatPlanWeaponMappingsJsonForExport } from "./format-plan-weapon-mapping";
import type { ManualVerdict, WorkbenchRow } from "./types";
import { PLAN_WEAPON_MAPPING_COLUMN } from "./types";
import { getExportColumns } from "./parse-spreadsheet";

function formatManualVerdictForExport(verdict: ManualVerdict | string): string {
  if (verdict === "agree") return "认同";
  if (verdict === "disagree") return "不认同";
  return "";
}

function exportCellValue(row: WorkbenchRow, col: string): string {
  if (col === "manualVerdict") return formatManualVerdictForExport(String(row.manualVerdict ?? ""));
  if (col === PLAN_WEAPON_MAPPING_COLUMN) {
    return formatPlanWeaponMappingsJsonForExport(row.planWeaponMappingsJson);
  }
  return String(row[col] ?? "");
}

export function exportToXlsx(
  filename: string,
  sheetName: string,
  headers: string[],
  rows: WorkbenchRow[]
): void {
  const columns = getExportColumns(headers);
  const aoa: string[][] = [
    columns,
    ...rows.map((row) => columns.map((col) => exportCellValue(row, col))),
  ];

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const safeName =
    (sheetName || "Sheet1").replace(/[\\/:*?\[\]]/g, "_").slice(0, 31) || "Sheet1";
  XLSX.utils.book_append_sheet(wb, ws, safeName);

  const base = filename.replace(/\.(xlsx|xls|csv)$/i, "") || "export";
  XLSX.writeFile(wb, `${base}-gap-referee.xlsx`);
}

export function exportToCsv(
  filename: string,
  headers: string[],
  rows: WorkbenchRow[]
): void {
  const columns = getExportColumns(headers);
  const escape = (v: string) => {
    if (/[",\n\r]/.test(v)) return `"${v.replace(/"/g, '""')}"`;
    return v;
  };

  const lines = [
    columns.map(escape).join(","),
    ...rows.map((row) => columns.map((col) => escape(exportCellValue(row, col))).join(",")),
  ];

  const blob = new Blob(["\uFEFF" + lines.join("\n")], {
    type: "text/csv;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  const base = filename.replace(/\.(xlsx|xls|csv)$/i, "") || "export";
  a.download = `${base}-gap-referee.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
