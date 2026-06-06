import * as XLSX from "xlsx";
import { buildGapAiInputFromRow } from "./build-ai-input";
import type { ManualVerdict, ParsedSheet, WorkbenchRow } from "./types";
import { PLAN_WEAPON_MAPPING_COLUMN } from "./types";

function normalizeHeaderRow(headerRow: unknown[]): string[] {
  const base = headerRow.map((cell, idx) => {
    if (cell == null || String(cell).trim() === "") return `列_${idx + 1}`;
    return String(cell).trim();
  });
  const counts = new Map<string, number>();
  return base.map((h) => {
    const c = counts.get(h) ?? 0;
    counts.set(h, c + 1);
    if (c === 0) return h;
    return `${h}_${c + 1}`;
  });
}

function matrixToRows(headers: string[], matrix: unknown[][]): Record<string, string>[] {
  return matrix.map((cells) => {
    const arr = Array.isArray(cells) ? cells : [];
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      const raw = arr[idx];
      obj[h] = raw == null || raw === "" ? "" : String(raw);
    });
    return obj;
  });
}

function parseManualVerdict(raw: string): ManualVerdict {
  const v = raw.trim().toLowerCase();
  if (v === "agree" || v === "认同" || v === "✓" || v === "yes" || v === "y") return "agree";
  if (v === "disagree" || v === "不认同" || v === "✗" || v === "x" || v === "no" || v === "n") {
    return "disagree";
  }
  return "";
}

function appendWorkbenchFields(rawRows: Record<string, string>[]): WorkbenchRow[] {
  return rawRows.map((row, i) => ({
    ...row,
    _rowId: i,
    aiInput: buildGapAiInputFromRow(row),
    humanGapAnalysis: "",
    humanGapExtractSource: "pending" as const,
    scoreStatus: "pending" as const,
    finalScore: "",
    gapDiagnosis: "",
    manualVerdict: parseManualVerdict(String(row.manualVerdict ?? "")),
    manualReason: String(row.manualReason ?? "").trim(),
    processDetails: "",
    planWeaponMappingsJson: "[]",
    planWeaponExtractStatus: "pending" as const,
    planWeaponExtractError: "",
  }));
}

function parseWorkbook(wb: XLSX.WorkBook, filename: string): ParsedSheet {
  const sheetName = wb.SheetNames[0] ?? "";
  if (!sheetName) {
    return { filename, sheetName: "", headers: [], rows: [] };
  }

  const sheet = wb.Sheets[sheetName];
  const matrix = XLSX.utils.sheet_to_json<(string | number | boolean | null | undefined)[]>(
    sheet,
    { header: 1, defval: "", raw: false }
  ) as unknown[][];

  if (matrix.length === 0 || !matrix[0]) {
    return { filename, sheetName, headers: [], rows: [] };
  }

  const headers = normalizeHeaderRow(matrix[0] as unknown[]);
  const rawRows = matrixToRows(headers, matrix.slice(1) as unknown[][]);
  return { filename, sheetName, headers, rows: appendWorkbenchFields(rawRows) };
}

export function parseArrayBuffer(buffer: ArrayBuffer, filename: string): ParsedSheet {
  const wb = XLSX.read(buffer, { type: "array", cellDates: false });
  return parseWorkbook(wb, filename);
}

export function parseCsvText(text: string, filename: string): ParsedSheet {
  const wb = XLSX.read(text, { type: "string", cellDates: false });
  return parseWorkbook(wb, filename);
}

export function parseSpreadsheetFile(file: File): Promise<ParsedSheet> {
  const name = file.name;
  const isCsv = /\.csv$/i.test(name);

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("文件读取失败"));

    reader.onload = () => {
      try {
        if (isCsv) {
          resolve(parseCsvText(String(reader.result ?? ""), name));
        } else {
          resolve(parseArrayBuffer(reader.result as ArrayBuffer, name));
        }
      } catch (e) {
        reject(e instanceof Error ? e : new Error("解析失败"));
      }
    };

    if (isCsv) {
      reader.readAsText(file, "UTF-8");
    } else {
      reader.readAsArrayBuffer(file);
    }
  });
}

export function getTableColumns(headers: string[]): string[] {
  return [
    ...headers,
    "aiInput",
    PLAN_WEAPON_MAPPING_COLUMN,
    "scoreStatus",
    "finalScore",
    "gapDiagnosis",
    "processDetails",
  ];
}

/** 导出列：在 finalScore 后追加人工复核字段 */
export function getExportColumns(headers: string[]): string[] {
  return [
    ...headers,
    "aiInput",
    PLAN_WEAPON_MAPPING_COLUMN,
    "scoreStatus",
    "finalScore",
    "gapDiagnosis",
    "manualVerdict",
    "manualReason",
    "processDetails",
  ];
}
