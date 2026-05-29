import * as XLSX from "xlsx";
import type { WorkbenchRow } from "./types";
import { getTableColumns } from "./parse-spreadsheet";

export function exportToXlsx(
  filename: string,
  sheetName: string,
  headers: string[],
  rows: WorkbenchRow[]
): void {
  const columns = getTableColumns(headers);
  const aoa: string[][] = [
    columns,
    ...rows.map((row) => columns.map((col) => String(row[col] ?? ""))),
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
  const columns = getTableColumns(headers);
  const escape = (v: string) => {
    if (/[",\n\r]/.test(v)) return `"${v.replace(/"/g, '""')}"`;
    return v;
  };

  const lines = [
    columns.map(escape).join(","),
    ...rows.map((row) => columns.map((col) => escape(String(row[col] ?? ""))).join(",")),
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
