import { appendFile, mkdir } from "fs/promises";
import path from "path";

/** 获取北京时间（UTC+8）的格式化字符串：YYYY-MM-DD HH:mm:ss */
function formatBeijingTime(date: Date = new Date()): string {
  // 转换为北京时间（UTC+8）
  const beijingTime = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  const year = beijingTime.getUTCFullYear();
  const month = String(beijingTime.getUTCMonth() + 1).padStart(2, "0");
  const day = String(beijingTime.getUTCDate()).padStart(2, "0");
  const hours = String(beijingTime.getUTCHours()).padStart(2, "0");
  const minutes = String(beijingTime.getUTCMinutes()).padStart(2, "0");
  const seconds = String(beijingTime.getUTCSeconds()).padStart(2, "0");
  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
}

/**
 * 日志目录解析顺序：
 * 1. EXCEL_REFEREE_LOG_DIR（可选；绝对路径，或相对 process.cwd()）
 * 2. 默认：项目根目录下 **logs/**（持久化到仓库内 `logs/`，与 `.gitignore` 中忽略的 `*.log` 一致，目录由 `.gitkeep` 保留）
 *
 * 说明：在无服务器只读文件系统上写入可能失败，可将 EXCEL_REFEREE_LOG_DIR 设为本机可写目录。
 */
function resolveLogDir(): string {
  const env = process.env.EXCEL_REFEREE_LOG_DIR?.trim();
  if (env) {
    return path.isAbsolute(env) ? env : path.resolve(process.cwd(), env);
  }
  return path.join(process.cwd(), "logs");
}

let cachedLogDir: string | null = null;
let didAnnouncePath = false;

function getLogDir(): string {
  if (!cachedLogDir) cachedLogDir = resolveLogDir();
  return cachedLogDir;
}

/** 当前日志文件绝对路径（与首次写入时使用的路径一致） */
export function getExcelRefereeLogFilePath(): string {
  return path.join(getLogDir(), "excel-referee.log");
}

const SEP = "=".repeat(76);
const SUB = "─".repeat(76);

function logFsError(context: string, logDir: string, logFile: string, err: unknown): void {
  const e = err as NodeJS.ErrnoException & { code?: string };
  console.error(
    `[excel-referee-logger] ${context} · logDir=${logDir} · file=${logFile}`,
    e?.code ?? "",
    e?.message ?? err
  );
}

function announceLogPathOnce(logDir: string, logFile: string): void {
  if (didAnnouncePath) return;
  didAnnouncePath = true;
  console.info(`[excel-referee-logger] excel-referee 日志：${logFile}（目录：${logDir}）`);
}

/** 格式化关键事件为可读文本 */
function formatEventToReadable(entry: Record<string, unknown>): string | null {
  const ev = typeof entry.event === "string" ? entry.event : "";
  const ts = formatBeijingTime();

  // referee_start 事件格式化
  if (ev === "referee_start") {
    const sheet = typeof entry.sheetName === "string" ? entry.sheetName : "—";
    const rowCount = typeof entry.sheetRowCount === "number" ? entry.sheetRowCount : 0;
    const indices = Array.isArray(entry.rowIndices) ? entry.rowIndices : [];
    const isSingle = indices.length === 1;
    const rowsDesc = isSingle ? `第 ${(indices[0] ?? 0) + 1} 行` : `${indices.length} 行`;
    const counter = (entry.counterColumnsResolved as { counterCodeColumn?: string; counterNameColumn?: string }) ?? {};
    const preview = entry.singleRowPreview as Record<string, unknown> | undefined;
    const counterCode = preview?.counterCode || "—";
    const counterName = preview?.counterName || "—";

    const lines = [
      "",
      SEP,
      `【裁判开始】${isSingle ? "单行" : "批量"} · ${rowsDesc}`,
      `时间: ${ts} · 表: ${sheet} · 总行数: ${rowCount}`,
      `专柜列: ${counter.counterCodeColumn || "—"} / ${counter.counterNameColumn || "—"}`,
    ];
    if (isSingle) {
      lines.push(`专柜: ${counterCode} / ${counterName}`);
    }
    lines.push(SEP);

    // 单行模式下，展开显示提交给大模型的原始内容
    // 步骤1人工打标：只显示人工内容
    // 步骤2AI打标：只显示AI内容
    // 步骤3咬合分析/完整流程：显示全部内容
    const step = typeof entry.step === "number" ? entry.step : undefined;
    const isStep1HumanOnly = step === 1;
    const isStep2AiOnly = step === 2;

    if (isSingle && preview) {
      const manualA = typeof preview.manualColumnA_full === "string" ? preview.manualColumnA_full : "";
      const manualB = typeof preview.manualColumnB_full === "string" ? preview.manualColumnB_full : "";
      const ai = typeof preview.aiColumn_full === "string" ? preview.aiColumn_full : "";
      const aLen = typeof preview.manualColumnA_len === "number" ? preview.manualColumnA_len : manualA.length;
      const bLen = typeof preview.manualColumnB_len === "number" ? preview.manualColumnB_len : manualB.length;
      const aiLen = typeof preview.aiColumn_len === "number" ? preview.aiColumn_len : ai.length;

      // 步骤2AI打标：只显示AI内容
      if (isStep2AiOnly && ai) {
        lines.push("");
        lines.push(SUB);
        lines.push(`【AI核心分析】(${aiLen}字符) - 步骤2：AI内容打标`);
        lines.push(SUB);
        lines.push(ai);
        lines.push("");
        lines.push(SEP);
        return lines.join("\n");
      }

      // 步骤1或其他：显示人工内容（步骤1不显示AI内容）
      if (manualA || manualB) {
        lines.push("");
        lines.push(SUB);
        const stepLabel = isStep1HumanOnly ? " - 步骤1：人工内容打标" : "";
        lines.push(`【业务员提交内容】(人工A+B，共${aLen + bLen}字符)${stepLabel}`);
        lines.push(SUB);
        if (manualA) {
          lines.push(`--- 上周执行（人工，${aLen}字符） ---`);
          lines.push(manualA);
          lines.push("");
        }
        if (manualB) {
          lines.push(`--- 下一步计划（人工，${bLen}字符） ---`);
          lines.push(manualB);
          lines.push("");
        }
      }

      // 只有非步骤1时才显示AI内容
      if (!isStep1HumanOnly && ai) {
        lines.push(SUB);
        lines.push(`【AI核心分析】(${aiLen}字符)`);
        lines.push(SUB);
        lines.push(ai);
        lines.push("");
      }

      lines.push(SEP);
    }

    return lines.join("\n");
  }

  // referee_done 事件格式化
  if (ev === "referee_done") {
    const mode = typeof entry.mode === "string" ? entry.mode : "—";
    const duration = typeof entry.durationMs === "number" ? `${entry.durationMs}ms` : "—";
    const results = Array.isArray(entry.results) ? entry.results : [];

    const lines = [
      "",
      SEP,
      `【裁判完成】模式: ${mode} · 耗时: ${duration}`,
      `时间: ${ts}`,
    ];

    for (const r of results.slice(0, 5)) {
      const rec = r as Record<string, unknown>;
      const rowIdx = typeof rec.rowIndex === "number" ? rec.rowIndex : 0;
      const result = typeof rec.AI_判定结果 === "string" ? rec.AI_判定结果 : "—";
      const reason = typeof rec.AI_采纳率得分 === "string" ? rec.AI_采纳率得分 : "—";
      lines.push(`  行${rowIdx + 1}: ${result} · ${reason.slice(0, 30)}${reason.length > 30 ? "…" : ""}`);
    }
    if (results.length > 5) {
      lines.push(`  … 共 ${results.length} 条结果`);
    }
    lines.push(SEP);
    return lines.join("\n");
  }

  return null;
}

/** 剔除 singleRowPreview 中的 *_full 大段内容（避免 JSON 行过大） */
function stripFullContentFromEntry(entry: Record<string, unknown>): Record<string, unknown> {
  const preview = entry.singleRowPreview as Record<string, unknown> | undefined;
  if (!preview) return entry;

  const { manualColumnA_full, manualColumnB_full, aiColumn_full, ...restPreview } = preview;
  void manualColumnA_full;
  void manualColumnB_full;
  void aiColumn_full;
  return {
    ...entry,
    singleRowPreview: restPreview,
  };
}

/** 单行 JSON 结构化日志（短记录用） */
export async function writeExcelRefereeJsonLine(entry: Record<string, unknown>): Promise<void> {
  const logDir = getLogDir();
  const logFile = path.join(logDir, "excel-referee.log");
  const ev = typeof entry.event === "string" ? entry.event : "event";

  // 关键事件使用可读格式
  const readable = formatEventToReadable(entry);
  if (readable) {
    // 同时写入可读格式和 JSON（JSON 剔除大段内容，避免重复；JSON 放在可读格式之后，便于机器解析）
    const slimEntry = stripFullContentFromEntry(entry);
    const jsonLine = JSON.stringify({ ts: formatBeijingTime(), ...slimEntry });
    try {
      await mkdir(logDir, { recursive: true });
      await appendFile(logFile, `${readable}\n${jsonLine}\n`, "utf8");
      announceLogPathOnce(logDir, logFile);
    } catch (e) {
      logFsError("write file failed", logDir, logFile, e);
    }
    console.info(`[excel-referee] ${ev} · 详见日志文件`);
    return;
  }

  // 其他事件使用单行 JSON
  const line = JSON.stringify({ ts: formatBeijingTime(), ...entry });
  try {
    await mkdir(logDir, { recursive: true });
    await appendFile(logFile, `${line}\n`, "utf8");
    announceLogPathOnce(logDir, logFile);
  } catch (e) {
    logFsError("write file failed", logDir, logFile, e);
  }

  if (line.length > 8192) {
    console.info(`[excel-referee] ${ev} (${line.length} chars) · 详见文件 ${logFile}`);
  } else {
    console.info(`[excel-referee] ${line}`);
  }
}

/**
 * 人类可读大块（换行正文，不占一行 JSON）。
 * 与 writeExcelRefereeJsonLine 可混写同一文件：`referee_*` 用 JSON，`llm_*` 用大段可读格式。
 */
export async function appendExcelRefereeReadableRecord(options: {
  title: string;
  metaLines: string[];
  sections: readonly { heading: string; body: string; charCount?: number }[];
}): Promise<void> {
  const logDir = getLogDir();
  const logFile = path.join(logDir, "excel-referee.log");
  const ts = formatBeijingTime();
  const parts: string[] = [
    "\n",
    SEP,
    `${options.title}`,
    `时间: ${ts}`,
    ...options.metaLines,
    SEP,
    "",
  ];

  for (const sec of options.sections) {
    const n = sec.charCount ?? sec.body.length;
    parts.push(SUB);
    parts.push(`${sec.heading}（${n} 字符）`);
    parts.push(SUB);
    parts.push(sec.body.trimEnd());
    parts.push("", "");
  }

  parts.push(SEP, "\n");
  const blob = parts.join("\n");

  try {
    await mkdir(logDir, { recursive: true });
    await appendFile(logFile, blob, "utf8");
    announceLogPathOnce(logDir, logFile);
  } catch (e) {
    logFsError("append readable failed", logDir, logFile, e);
  }
  console.info(
    `[excel-referee] 已写入可读段落「${options.title}」(${blob.length} 字符)，见 ${logFile}`
  );
}

/** JSON 若为合法对象则格式化，便于肉眼阅读模型返回 */
export function prettifyPossibleJson(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return raw;
  try {
    const v = JSON.parse(trimmed);
    return JSON.stringify(v, null, 2);
  } catch {
    return raw;
  }
}

/** 日志里单行摘要用：压成一行并截断 */
export function clipLogText(s: string | undefined | null, max = 320): string {
  if (!s) return "(空)";
  const t = s.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  return `${t.slice(0, max)}…(共${s.length}字符)`;
}

/**
 * 完整写入日志用大段文本时的截断策略。
 * - 不设或 ≤0：**不截断**（与大模型完全一致）
 * - 设为正整数：每段最多保留该字符数（防单条日志超大）
 */
export function truncatePromptForLog(s: string): string {
  const n = Number(process.env.EXCEL_REFEREE_LOG_PROMPT_MAX ?? "");
  if (!Number.isFinite(n) || n <= 0) return s;
  const cap = Math.min(Math.floor(n), 10_000_000);
  if (s.length <= cap) return s;
  return `${s.slice(0, cap)}\n…[LOG 截断：原文 ${String(s.length)} 字符；可调大 EXCEL_REFEREE_LOG_PROMPT_MAX]`;
}

/** 单行 JSON（与旧的 writeExcelRefereeLog 等价，供 route / 简短事件使用） */
export async function writeExcelRefereeLog(entry: Record<string, unknown>): Promise<void> {
  return writeExcelRefereeJsonLine(entry);
}
