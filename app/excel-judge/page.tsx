"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as XLSX from "xlsx";
import { EXPORT_EXTRA_COLUMNS, mergeManualColumns } from "@/app/lib/excel-referee";

/** localStorage 缓存 key */
const LS_CACHE_KEY = "excel-judge-cache";

/** 缓存数据结构 */
type CachedData = {
  filename: string;
  parsed: ParsedWorkbook;
  exposedMap: Record<string, boolean>;
  manualColumnA: string;
  manualColumnB: string;
  aiColumn: string;
  counterFilterColumn: string;
  manualReviewByRowId?: Record<number, string>;
  timestamp: number;
};

type ParsedWorkbook = {
  sheetName: string;
  headers: string[];
  rows: Record<string, string>[];
};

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

function parseFirstSheet(arrayBuffer: ArrayBuffer): ParsedWorkbook {
  const wb = XLSX.read(arrayBuffer, { type: "array", cellDates: false });
  const sheetName = wb.SheetNames[0] ?? "";
  if (!sheetName) {
    return { sheetName: "", headers: [], rows: [] };
  }
  const sheet = wb.Sheets[sheetName];
  const matrix = XLSX.utils.sheet_to_json<(string | number | boolean | null | undefined)[]>(sheet, {
    header: 1,
    defval: "",
    raw: false,
  }) as unknown[][];

  if (matrix.length === 0 || !matrix[0]) {
    return { sheetName, headers: [], rows: [] };
  }

  const headers = normalizeHeaderRow(matrix[0] as unknown[]);
  const dataRows = matrix.slice(1) as unknown[][];

  const rows = dataRows.map((cells) => {
    const arr = Array.isArray(cells) ? cells : [];
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      const raw = arr[idx];
      obj[h] = raw == null || raw === "" ? "" : String(raw);
    });
    return obj;
  });

  return { sheetName, headers, rows };
}

/** 表头归一化（用于默认列名匹配：去空白、统一括号、忽略大小写） */
function normHeaderKey(s: string): string {
  return s
    .trim()
    .replace(/\s+/g, "")
    .replace(/[（]/g, "(")
    .replace(/[）]/g, ")")
    .toLowerCase();
}

/**
 * 默认勾选：与业务表常见列名一致；每组命中表头中第一条。
 * 若整表无一组命中，则回退为「全选」（避免空白体验）。
 */
const DEFAULT_EXPOSED_GROUPS: readonly (readonly string[])[] = [
  ["门店名称"],
  ["专柜号"],
  ["专柜名称"],
  ["上周执行（人工）", "上周执行(人工)"],
  ["下一步计划（人工）", "下一步计划(人工)"],
  ["操作人"],
  ["核心分析ai", "核心分析AI"],
  ["缺口分析是否采纳"],
] as const;

function buildDefaultExposedMap(headers: string[]): Record<string, boolean> {
  const exposed: Record<string, boolean> = Object.fromEntries(headers.map((h) => [h, false]));
  const withNorm = headers.map((h) => ({ h, n: normHeaderKey(h) }));

  let hits = 0;
  for (const group of DEFAULT_EXPOSED_GROUPS) {
    const targets = new Set(group.map(normHeaderKey));
    const hit = withNorm.find((x) => targets.has(x.n));
    if (hit) {
      exposed[hit.h] = true;
      hits += 1;
    }
  }

  if (hits === 0) {
    for (const h of headers) exposed[h] = true;
  }
  return exposed;
}

/**
 * 预览表专用虚拟列（非 Excel 原列）。
 * 在「AI 生成列」左侧**额外**插入一列，展示 A、B 按送模规则合并后的内容；**不透出、不映射的列不变**，A、B 原列若已勾选则照常显示。
 */
const PREVIEW_MERGED_MANUAL_HEADER = "人工 A+B（预览合并）";

/** 模型 JSON 字段在预览表中的展示列（紧邻对应源内容列右侧） */
const PREVIEW_REF_HUMAN_ACTIONS = "人工认知与行动（裁判）";
const PREVIEW_REF_AI_DIMENSIONS = "AI缺口维度（裁判）";
const PREVIEW_MAPPING_ANALYSIS = "映射咬合分析（裁判）";

function insertAfterColumn(cols: readonly string[], target: string, newCol: string): string[] {
  const list = [...cols];
  if (list.includes(newCol)) return list;
  const i = list.indexOf(target);
  if (i < 0) return list;
  list.splice(i + 1, 0, newCol);
  return list;
}

/** 在「人工 A+B（预览合并）」与 AI 映射列右侧各插一列；若某源列未透出则把对应裁判列贴在表尾（仍在判定列之前） */
function appendRefereeExtractPreviewColumns(
  cols: string[],
  mappingValid: boolean,
  aiColumn: string
): string[] {
  if (!mappingValid) return cols;
  let out = insertAfterColumn(cols, PREVIEW_MERGED_MANUAL_HEADER, PREVIEW_REF_HUMAN_ACTIONS);
  if (!out.includes(PREVIEW_REF_HUMAN_ACTIONS)) {
    out = [...out, PREVIEW_REF_HUMAN_ACTIONS];
  }
  out = insertAfterColumn(out, aiColumn, PREVIEW_REF_AI_DIMENSIONS);
  if (!out.includes(PREVIEW_REF_AI_DIMENSIONS)) {
    out = [...out, PREVIEW_REF_AI_DIMENSIONS];
  }
  // 映射咬合分析列放在最后
  if (!out.includes(PREVIEW_MAPPING_ANALYSIS)) {
    out = [...out, PREVIEW_MAPPING_ANALYSIS];
  }
  return out;
}

function buildPreviewTableColumns(
  exposedList: string[],
  options: {
    mappingValid: boolean;
    aiColumn: string;
    appendJudgeExtras: boolean;
  }
): string[] {
  const extras = [...EXPORT_EXTRA_COLUMNS];
  const { mappingValid, aiColumn } = options;

  if (!mappingValid) {
    return options.appendJudgeExtras ? [...exposedList, ...extras] : [...exposedList];
  }

  const cols = [...exposedList];
  const merged = PREVIEW_MERGED_MANUAL_HEADER;
  const ixAi = cols.indexOf(aiColumn);
  if (ixAi >= 0) {
    cols.splice(ixAi, 0, merged);
  } else {
    cols.push(merged);
  }

  return options.appendJudgeExtras ? [...cols, ...extras] : [...cols];
}

/** 按候选名顺序在表头中取第一个匹配的实际列名 */
function pickHeaderByCandidates(headers: string[], candidates: readonly string[]): string {
  const withNorm = headers.map((h) => ({ h, n: normHeaderKey(h) }));
  for (const c of candidates) {
    const cn = normHeaderKey(c);
    const hit = withNorm.find((x) => x.n === cn);
    if (hit) return hit.h;
  }
  return "";
}

function defaultRefereeMapping(headers: string[]): {
  manualA: string;
  manualB: string;
  ai: string;
} {
  const manualA = pickHeaderByCandidates(headers, ["上周执行（人工）", "上周执行(人工)"]);
  const manualB = pickHeaderByCandidates(headers, ["下一步计划（人工）", "下一步计划(人工)"]);
  const ai = pickHeaderByCandidates(headers, ["核心分析ai", "核心分析AI"]);

  if (
    manualA &&
    manualB &&
    ai &&
    manualA !== manualB &&
    manualA !== ai &&
    manualB !== ai
  ) {
    return { manualA, manualB, ai };
  }

  if (headers.length >= 3) {
    return { manualA: headers[0], manualB: headers[1], ai: headers[2] };
  }

  return { manualA: "", manualB: "", ai: "" };
}

/** 预览表单元格：避免 200px 压扁长文；判定列适中；可横向滚动浏览 */
function previewColumnCellClass(col: string): string {
  const base =
    "border border-slate-800 px-3 py-2.5 align-top text-slate-300 whitespace-pre-wrap break-words leading-relaxed";
  const extra = EXPORT_EXTRA_COLUMNS as readonly string[];
  if (extra.includes(col)) {
    return `${base} min-w-[9rem] max-w-[18rem]`;
  }
  if (col === PREVIEW_MERGED_MANUAL_HEADER) {
    return `${base} min-w-[min(42rem,92vw)]`;
  }
  if (col === PREVIEW_REF_AI_DIMENSIONS || col === PREVIEW_REF_HUMAN_ACTIONS || col === PREVIEW_MAPPING_ANALYSIS) {
    return `${base} min-w-[min(38rem,88vw)]`;
  }
  if (/核心|分析|AI|计划|执行|描述|备注|缺口|概览|复盘|行动|系统/i.test(col)) {
    return `${base} min-w-[min(42rem,92vw)]`;
  }
  return `${base} min-w-[11rem] max-w-[22rem]`;
}

function previewColumnHeaderClass(col: string): string {
  const wide =
    col === PREVIEW_MERGED_MANUAL_HEADER ||
    col === PREVIEW_REF_AI_DIMENSIONS ||
    col === PREVIEW_REF_HUMAN_ACTIONS ||
    col === PREVIEW_MAPPING_ANALYSIS ||
    /核心|分析|AI|计划|执行|描述|备注|缺口|概览|复盘|行动|系统/i.test(col);
  const extra = EXPORT_EXTRA_COLUMNS as readonly string[];
  const w = extra.includes(col)
    ? "min-w-[9rem] max-w-[18rem]"
    : wide
      ? "min-w-[min(42rem,92vw)]"
      : "min-w-[11rem] max-w-[22rem]";
  return `border border-slate-700 px-3 py-3 text-left text-sm font-semibold ${w}`;
}

/** 缺口分析维度标签统一颜色（蓝色系） */
const DIMENSION_TAG_STYLE = "bg-blue-500/20 text-blue-300 border-blue-500/40";

/** 营销武器标签统一颜色（琥珀色系） */
const WEAPON_TAG_STYLE = "bg-amber-500/20 text-amber-300 border-amber-500/40";

/** 缺口分析维度标签颜色映射 - 统一使用蓝色 */
const DIMENSION_COLORS: Record<string, string> = {
  渠道维度: DIMENSION_TAG_STYLE,
  品类维度: DIMENSION_TAG_STYLE,
  货品折扣维度: DIMENSION_TAG_STYLE,
  新客维度: DIMENSION_TAG_STYLE,
  老客维度: DIMENSION_TAG_STYLE,
  导购员维度: DIMENSION_TAG_STYLE,
  营销券维度: DIMENSION_TAG_STYLE,
  // 以下维度保留用于营销武器分类展示，但不在缺口分析维度标签中
  导购维度: DIMENSION_TAG_STYLE,
  场维度: DIMENSION_TAG_STYLE,
  货品维度: DIMENSION_TAG_STYLE,
  顾客维度: DIMENSION_TAG_STYLE,
};

/** 维度关键词映射（用于从文本中提取维度） */
const DIMENSION_KEYWORDS: Record<string, string[]> = {
  渠道维度: ["渠道缺口", "线上缺口", "线下缺口", "渠道不足", "线上渠道", "线下渠道", "渠道销售", "喵街", "抖音", "小红书", "大众点评"],
  品类维度: [
    "类目缺口",
    "类目不足",
    "类目占比",
    "类目结构",
    "品类缺口",
    "品类不足",
    "男装品类",
    "女装品类",
    "童装品类",
    "上衣",
    "裤子",
    "裤装",
    "裙装",
    "外套",
    "下装",
    "针织类",
    "羽绒类",
  ],
  货品折扣维度: ["折扣缺口", "折扣不足", "折扣力度", "折扣时机", "折扣策略", "折扣商品", "折扣效果", "高折扣", "低折扣", "折扣区间"],
  新客维度: ["新客缺口", "新客流失", "新客不足", "新客负增长", "新客", "拉新"],
  老客维度: ["老客缺口", "老客流失", "老客维护", "老客负增长", "老客", "回访", "复购"],
  导购员维度: ["导购员缺口", "导购人均产出", "导购销售", "导购能力", "导购培训", "导购激励", "导购流失", "导购缺口"],
  营销券维度: ["营销券", "优惠券", "券核销", "券金额", "券转化", "发券", "用券"],
  场维度: ["场缺口", "客流缺口", "引流缺口"],
  货品维度: [
    "货品缺口",
    "库存缺口",
    "缺货",
    "断码",
    "畅销款",
    "热销款",
    "热销货品",
    "缓滞留",
    "缓滞款",
    "新品占比",
    "补销比",
    "货品结构",
    "库存深度",
    "可售库存",
    "供应",
    "畅滞销",
  ],
  导购维度: ["导购缺口", "人员缺口"],
  顾客维度: ["顾客缺口", "客流缺口"],
};

/** 武器名称列表（用于匹配） */
const WEAPON_NAMES = [
  "品类互粉",
  "邻里莲荷",
  "一日店长",
  "VIC沙龙/品鉴会",
  "电话邀约",
  "代客打车",
  "宝贝锦囊",
  "ITM",
  "分佣",
  "千元日薪",
  "导购引进",
  "挖导购",
  "畅销款补货",
  "缓滞款促销",
  "换货",
  "新品补货",
  "抢货",
  "场内资源位",
  "快闪",
  "巡展",
  "搭台",
  "喵街资源位",
  "全域渠道引流",
  "到柜礼",
  "小票当钱花",
];

/**
 * 渲染维度标签和武器徽章
 * 从文本中提取维度标签和武器名称并用彩色徽章展示
 * 
 * 注意：
 * - AI缺口维度列（PREVIEW_REF_AI_DIMENSIONS）：展示维度标签
 * - 人工认知与行动列（PREVIEW_REF_HUMAN_ACTIONS）：只展示武器标签，不展示维度标签
 */
function DimensionTagsDisplay({ text, columnType }: { text: string; columnType: string }) {
  if (!text || text === "—") {
    return <span className="text-slate-600">—</span>;
  }

  // 判断列类型
  const isAiDimensionsColumn = columnType === PREVIEW_REF_AI_DIMENSIONS;
  const isHumanActionsColumn = columnType === PREVIEW_REF_HUMAN_ACTIONS;

  // 提取维度标签（只在AI缺口维度列展示）
  // 从 "缺口标签：xxx、xxx" 部分提取真正的维度标签
  const foundDimensions: string[] = [];
  if (isAiDimensionsColumn) {
    // 匹配 "缺口标签：" 后面的内容
    const tagMatch = text.match(/缺口标签[：:]([^；]+)/);
    if (tagMatch) {
      const tagSection = tagMatch[1];
      // 提取顿号或逗号分隔的维度名称
      const allDimensions = Object.keys(DIMENSION_COLORS);
      for (const dim of allDimensions) {
        // 检查维度名称是否在标签段中（确保是独立的标签）
        const dimPattern = new RegExp(`(^|[、,])${dim}($|[、,])`);
        if (dimPattern.test(tagSection) || tagSection.includes(dim)) {
          foundDimensions.push(dim);
        }
      }
    }
  }

  // 提取武器名称（按长度降序匹配，优先匹配长名称）
  const foundWeapons: string[] = [];
  const sortedWeapons = [...WEAPON_NAMES].sort((a, b) => b.length - a.length);
  let remainingText = text;
  for (const weapon of sortedWeapons) {
    if (remainingText.includes(weapon)) {
      foundWeapons.push(weapon);
      remainingText = remainingText.replace(weapon, "");
    }
  }

  // 如果没有找到任何标签，直接展示原文本
  if (foundDimensions.length === 0 && foundWeapons.length === 0) {
    return <span className="text-slate-300">{text}</span>;
  }

  // 提取括号内的维度标注（如"（场维度）"）
  const bracketMatches = text.match(/（[^）]+维度[^）]*）/g) || [];

  // 清理剩余文本（去掉已识别的维度和武器）
  let cleanText = text;
  foundDimensions.forEach((d) => {
    cleanText = cleanText.replace(d, "");
  });
  foundWeapons.forEach((w) => {
    cleanText = cleanText.replace(w, "");
  });
  bracketMatches.forEach((b) => {
    cleanText = cleanText.replace(b, "");
  });
  cleanText = cleanText.replace(/[\/]/g, "").trim();

  return (
    <div className="flex flex-col gap-1.5">
      {/* 缺口分析维度标签行（只在AI缺口维度列展示） */}
      {isAiDimensionsColumn && foundDimensions.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] text-slate-500 uppercase">缺口分析维度</span>
          {foundDimensions.map((dim) => (
            <span
              key={dim}
              className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                DIMENSION_COLORS[dim] || "bg-slate-500/20 text-slate-300 border-slate-500/40"
              }`}
            >
              {dim}
            </span>
          ))}
        </div>
      )}

      {/* 营销武器行 */}
      {foundWeapons.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] text-slate-500 uppercase">营销武器</span>
          {foundWeapons.map((weapon) => (
            <span
              key={weapon}
              className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium border ${WEAPON_TAG_STYLE}`}
            >
              {weapon}
            </span>
          ))}
        </div>
      )}

      {/* 原始描述文本 */}
      {cleanText && (
        <div className="text-xs text-slate-400 mt-1 border-t border-slate-700/50 pt-1">
          {cleanText}
        </div>
      )}
    </div>
  );
}

/**
 * 原文映射标签展示
 * 在「人工 A+B」原文每句话结束后标注对应的维度标签和武器
 * 根据 text_segmentation 切分结果，只在对应区域内打标（缺口区域只打维度标签，行动区域只打武器标签）
 */
function HighlightedMergedContent({
  text,
  extractedDimensions,
  extractedWeapons,
  textSegmentation,
}: {
  text: string;
  extractedDimensions: string[];
  extractedWeapons: string[];
  textSegmentation?: {
    identified_gaps_text?: string;
    identified_actions_text?: string;
  };
}) {
  if (!text) return <span className="text-slate-300">{text}</span>;

  // DEBUG: 输出到控制台查看提取的维度
  console.log("[DEBUG] HighlightedMergedContent extractedDimensions:", extractedDimensions);
  console.log("[DEBUG] HighlightedMergedContent extractedWeapons:", extractedWeapons);

  const hasExtractions = extractedDimensions.length > 0 || extractedWeapons.length > 0;

  if (!hasExtractions) {
    return <span className="text-slate-300 whitespace-pre-wrap">{text}</span>;
  }

  // 获取切分后的区域文本（用于限制打标范围）
  const gapsText = textSegmentation?.identified_gaps_text || "";
  const actionsText = textSegmentation?.identified_actions_text || "";

  // 武器关键词映射
  const weaponKeywords: Record<string, string[]> = {
    畅销款补货: ["畅销款", "补货"],
    缓滞款促销: ["缓滞款", "促销", "折扣款", "折扣", "滞销品", "清库存", "清理库存"],
    换货: ["换货", "退换货"],
    新品补货: ["新品", "新品补货"],
    抢货: ["抢货"],
    场内资源位: ["场内资源位", "VP点位", "VP点", "DP点", "资源位", "引流进柜", "引流"],
    快闪: ["快闪", "巡展", "搭台"],
    喵街资源位: ["喵街", "喵街核销", "天天双11", "超值闪购", "喵街券"],
    全域渠道引流: ["全域渠道", "渠道引流"],
    到柜礼: ["到柜礼", "扭蛋机", "品牌券"],
    小票当钱花: ["小票当钱花", "车票", "地铁票"],
    品类互粉: ["品类互粉", "互粉"],
    邻里莲荷: ["邻里莲荷", "莲荷"],
    一日店长: ["一日店长"],
    "VIC沙龙/品鉴会": ["VIC沙龙", "品鉴会", "沙龙", "开业活动", "店庆活动", "免费游玩", "专属体验", "私享活动"],
    电话邀约: ["电话邀约", "邀约", "电话"],
    代客打车: ["代客打车", "打车"],
    宝贝锦囊: ["宝贝锦囊", "锦囊"],
    ITM: ["ITM"],
    分佣: ["分佣"],
    千元日薪: ["千元日薪"],
    导购引进: ["导购引进", "挖导购"],
  };

  // 使用模块级别的维度关键词映射

  // 按行分割文本（保留换行结构）
  const lines = text.split("\n");

  return (
    <div className="whitespace-pre-wrap text-sm text-slate-300 leading-relaxed">
      {lines.map((line, lineIdx) => {
        // 每行内再按句号分割句子
        const sentences = line.split(/(。)/).filter((s) => s.trim() || s === "。");

        return (
          <div key={lineIdx} className="mb-2 last:mb-0">
            {sentences.map((sentence, idx) => {
              // 跳过纯句号（作为分隔符保留）
              if (sentence === "。") {
                return <span key={idx}>。</span>;
              }

              const foundDimensions: string[] = [];
              const foundWeapons: string[] = [];

              // 判断当前句子属于哪个区域
              let isInGapsRegion = false;
              let isInActionsRegion = false;

              // 关键规则：以序号（如 "4."）开头的句子，100%属于行动计划
              const startsWithNumber = /^\d+[\.、]/.test(sentence.trim());

              // 行动关键词：句子中包含这些词，强烈倾向于行动计划
              const actionKeywords = ["立即", "启动", "执行", "开展", "本周", "下周", "本周内", "下周内", "本周启动", "下周启动", "每日", "每日至少", "紧急", "调拨", "清理", "引导", "赠送", "提升", "核销", "联动", "开业", "店庆"];
              const hasStrongActionKeyword = ["启动", "执行", "开展", "引导", "确保", "提升", "联动", "赠送", "开业"].some((kw) => sentence.includes(kw));
              const hasActionKeyword = actionKeywords.some((kw) => sentence.includes(kw));

              if (gapsText) {
                // 严格匹配：句子的大部分内容必须在gapsText中
                isInGapsRegion = gapsText.includes(sentence) ||
                  (sentence.length > 15 && gapsText.includes(sentence.slice(0, 15)));
              }

              if (actionsText) {
                // 严格匹配：句子的大部分内容必须在actionsText中
                isInActionsRegion = actionsText.includes(sentence) ||
                  (sentence.length > 15 && actionsText.includes(sentence.slice(0, 15)));
              }

              // 关键规则：以序号开头的句子，强制视为行动区域（用于打武器标）
              if (startsWithNumber) {
                isInGapsRegion = false;
                isInActionsRegion = true;
              }

              // 如果句子包含强行动关键词，即使同时在gapsText中，也视为行动区域
              if (hasStrongActionKeyword) {
                isInActionsRegion = true;
              }

              // 如果句子包含行动关键词且没有明确匹配到gapsText，优先视为行动区域
              if (hasActionKeyword && !gapsText?.includes(sentence.slice(0, 10))) {
                isInGapsRegion = false;
                isInActionsRegion = true;
              }

              const allowAllTags = !gapsText && !actionsText;

              // DEBUG: 输出句子诊断信息
              if (sentence.includes("新客") || sentence.includes("老客")) {
                console.log("[DEBUG] Sentence:", sentence);
                console.log("[DEBUG] isInGapsRegion:", isInGapsRegion, "gapsText:", gapsText?.slice(0, 100));
                console.log("[DEBUG] extractedDimensions:", extractedDimensions);
              }

              // 检查维度（仅在缺口区域内打标）
              if (isInGapsRegion || allowAllTags) {
                for (const dim of extractedDimensions) {
                  const keywords = DIMENSION_KEYWORDS[dim] || [dim];
                  if (keywords.some((kw) => sentence.includes(kw))) {
                    foundDimensions.push(dim);
                  }
                }
              }

              // 检查武器（仅在行动区域内打标）
              // 遍历所有武器，检查关键词匹配
              if (isInActionsRegion || allowAllTags) {
                for (const weapon of WEAPON_NAMES) {
                  // 检查武器名称本身是否匹配
                  if (sentence.includes(weapon)) {
                    foundWeapons.push(weapon);
                    continue;
                  }
                  // 检查关键词是否匹配
                  const keywords = weaponKeywords[weapon] || [];
                  if (keywords.some((kw) => sentence.includes(kw))) {
                    foundWeapons.push(weapon);
                  }
                }
              }

              // DEBUG: 输出结果
              if (sentence.includes("新客") || sentence.includes("老客")) {
                console.log("[DEBUG] foundDimensions:", foundDimensions, "hasTags:", foundDimensions.length > 0 || foundWeapons.length > 0);
              }

              const hasTags = foundDimensions.length > 0 || foundWeapons.length > 0;

              if (!hasTags) {
                return <span key={idx}>{sentence}</span>;
              }

              return (
                <span key={idx} className="inline">
                  {sentence}
                  {/* 在句子后面标注标签 */}
                  <span className="inline-flex items-center gap-1 ml-1">
                    {foundDimensions.map((dim) => (
                      <span
                        key={dim}
                        className={`inline-flex items-center rounded border px-1 py-0 text-[10px] font-medium ${
                          DIMENSION_COLORS[dim] || "bg-slate-500/20 text-slate-300 border-slate-500/40"
                        }`}
                      >
                        {dim}
                      </span>
                    ))}
                    {foundWeapons.map((weapon) => (
                      <span
                        key={weapon}
                        className={`inline-flex items-center rounded px-1 py-0 text-[10px] font-medium border ${WEAPON_TAG_STYLE}`}
                      >
                        {weapon}
                      </span>
                    ))}
                  </span>
                </span>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

/**
 * AI原文高亮展示组件
 * 在AI核心分析原文中标注提取出的维度标签
 */
function HighlightedAiContent({
  text,
  extractedDimensions,
  textSegmentation,
}: {
  text: string;
  extractedDimensions: string[];
  textSegmentation?: {
    ai_source_text?: string;
  };
}) {
  if (!text) return <span className="text-slate-300">{text}</span>;

  const hasExtractions = extractedDimensions.length > 0;

  if (!hasExtractions) {
    return <span className="text-slate-300 whitespace-pre-wrap">{text}</span>;
  }

  // 获取用于高亮的参考文本片段（每个维度对应的原文证据）
  const gapsText = textSegmentation?.ai_source_text || "";

  // 将原文按行分割（保留Markdown结构）
  const lines = text.split("\n");

  return (
    <div className="whitespace-pre-wrap text-sm text-slate-300 leading-relaxed">
      {lines.map((line, lineIdx) => {
        // 跳过空行
        if (!line.trim()) {
          return <div key={lineIdx} className="h-2" />;
        }

        // 找到当前行中匹配的维度标签
        const foundDimensions: string[] = [];

        for (const dim of extractedDimensions) {
          const keywords = DIMENSION_KEYWORDS[dim] || [dim];
          // 检查整行是否包含维度关键词
          if (keywords.some((kw) => line.includes(kw))) {
            foundDimensions.push(dim);
          }
        }

        // 检查是否是高亮区域（该段落是否在gapsText中被引用）
        const isHighlightRegion = gapsText && (
          gapsText.includes(line.trim()) ||
          (line.length > 10 && gapsText.includes(line.trim().slice(0, 30)))
        );

        const hasTags = foundDimensions.length > 0;

        if (!hasTags) {
          return (
            <div
              key={lineIdx}
              className={isHighlightRegion ? "bg-blue-500/10 rounded px-1" : ""}
            >
              {line}
            </div>
          );
        }

        return (
          <div
            key={lineIdx}
            className={`mb-1 ${isHighlightRegion ? "bg-blue-500/10 rounded px-1" : ""}`}
          >
            <span>{line}</span>
            {/* 在行后标注标签 */}
            <span className="inline-flex items-center gap-1 ml-2">
              {foundDimensions.map((dim) => (
                <span
                  key={dim}
                  className={`inline-flex items-center rounded border px-1 py-0 text-[10px] font-medium ${
                    DIMENSION_COLORS[dim] || "bg-slate-500/20 text-slate-300 border-slate-500/40"
                  }`}
                >
                  {dim}
                </span>
              ))}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/**
 * 渲染映射咬合分析
 * 展示映射A（认知咬合）和映射B（行为承接）的分析结果
 */
function MappingAnalysisDisplay({ text }: { text: string }) {
  if (!text || text === "—") {
    return <span className="text-slate-600">—</span>;
  }

  // 解析映射A和映射B
  const mappingA = text.match(/映射A[：:]([^；;。]*)/)?.[1]?.trim() || "";
  const mappingB = text.match(/映射B[：:]([^；;。]*)/)?.[1]?.trim() || "";
  const otherText = text
    .replace(/映射A[：:][^；;。]*[；;。]?/, "")
    .replace(/映射B[：:][^；;。]*[；;。]?/, "")
    .trim();

  return (
    <div className="flex flex-col gap-1.5 text-xs">
      {mappingA && (
        <div className="flex items-start gap-1.5">
          <span className="text-[10px] text-slate-500 uppercase whitespace-nowrap mt-0.5">映射A</span>
          <span className="text-slate-300">{mappingA}</span>
        </div>
      )}
      {mappingB && (
        <div className="flex items-start gap-1.5">
          <span className="text-[10px] text-slate-500 uppercase whitespace-nowrap mt-0.5">映射B</span>
          <span className="text-slate-300">{mappingB}</span>
        </div>
      )}
      {otherText && (
        <div className="text-slate-400 mt-1 border-t border-slate-700/50 pt-1">
          {otherText}
        </div>
      )}
      {!mappingA && !mappingB && (
        <span className="text-slate-300">{text}</span>
      )}
    </div>
  );
}

export default function ExcelJudgePage() {
  type RefereeApiRowResult = {
    rowIndex: number;
    AI_判定结果: string;
    AI_采纳率得分: string;
    extracted_ai_dimensions?: string;
    extracted_human_actions?: string;
    mapping_analysis?: string;
    text_segmentation?: {
      identified_gaps_text?: string;
      identified_actions_text?: string;
      ai_source_text?: string; // 步骤2返回的AI原文证据
    };
  };

  type RefereeApiPayload = {
    ok?: boolean;
    mode?: string;
    summary?: {
      rowCount?: number;
      processedCount?: number;
      targetRowIndices?: number[];
      model?: string;
      hint?: string;
      extraColumns?: string[];
    };
    results?: RefereeApiRowResult[];
    error?: string;
  };

  const [parsed, setParsed] = useState<ParsedWorkbook | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [filename, setFilename] = useState<string>("");

  const [exposedMap, setExposedMap] = useState<Record<string, boolean>>({});
  const [manualColumnA, setManualColumnA] = useState("");
  const [manualColumnB, setManualColumnB] = useState("");
  const [aiColumn, setAiColumn] = useState("");

  const [loading, setLoading] = useState(false);
  /** 单行分步骤加载状态：rowIndex -> 正在执行的步骤（1/2/3） */
  const [rowStepLoading, setRowStepLoading] = useState<Record<number, 1 | 2 | 3>>({});
  const [refereeRaw, setRefereeRaw] = useState<unknown>(null);
  const [stubOnly, setStubOnly] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);

  /** 专柜筛选：筛列名 + 取值；空取值表示「全部】 */
  const [counterFilterColumn, setCounterFilterColumn] = useState("");
  const [counterFilterValue, setCounterFilterValue] = useState("");
  /** 行号区间筛选：起始行和结束行（1-based，输入框使用） */
  const [rowRangeStart, setRowRangeStart] = useState<string>("");
  const [rowRangeEnd, setRowRangeEnd] = useState<string>("");
  /** 批量执行加载状态 */
  const [batchLoading, setBatchLoading] = useState(false);
  /** 批量执行取消控制器 */
  const abortControllerRef = useRef<AbortController | null>(null);
  /** 标记是否已请求停止 */
  const stopRequestedRef = useRef(false);
  /** 按「原始行下标」累加裁判结果，支持逐条与分批混合 */
  const [judgeByRowId, setJudgeByRowId] = useState<Record<number, RefereeApiRowResult>>({});
  /** 人工复核结果（按原始行下标存储） */
  const [manualReviewByRowId, setManualReviewByRowId] = useState<Record<number, string>>({});

  /** 最近一次成功的原始行数据快照（导出用） */
  const [snapshotForExport, setSnapshotForExport] = useState<{
    headers: string[];
    rows: Record<string, string>[];
    sheetName: string;
  } | null>(null);

  /** 缓存状态提示 */
  const [cacheMessage, setCacheMessage] = useState<string | null>(null);

  /** 从 localStorage 加载缓存 */
  useEffect(() => {
    try {
      const raw = localStorage.getItem(LS_CACHE_KEY);
      if (!raw) return;
      const cached = JSON.parse(raw) as CachedData;
      // 检查缓存是否过期（7天）
      const maxAge = 7 * 24 * 60 * 60 * 1000;
      if (Date.now() - cached.timestamp > maxAge) {
        localStorage.removeItem(LS_CACHE_KEY);
        return;
      }
      // 恢复状态
      setFilename(cached.filename);
      setParsed(cached.parsed);
      setExposedMap(cached.exposedMap);
      setManualColumnA(cached.manualColumnA);
      setManualColumnB(cached.manualColumnB);
      setAiColumn(cached.aiColumn);
      setCounterFilterColumn(cached.counterFilterColumn);
      if (cached.manualReviewByRowId) {
        setManualReviewByRowId(cached.manualReviewByRowId);
      }
      setCacheMessage(`已恢复缓存：${cached.filename}（${new Date(cached.timestamp).toLocaleString("zh-CN")}）`);
    } catch {
      // 缓存损坏，忽略
    }
  }, []);

  /** 保存到 localStorage */
  const saveToCache = (data: Omit<CachedData, "timestamp">) => {
    try {
      const toSave: CachedData = { ...data, timestamp: Date.now() };
      localStorage.setItem(LS_CACHE_KEY, JSON.stringify(toSave));
    } catch (e) {
      // localStorage 可能已满
      console.warn("[excel-judge] 缓存失败（可能超出存储限制）:", e);
    }
  };

  /** 清除缓存 */
  const clearCache = () => {
    localStorage.removeItem(LS_CACHE_KEY);
    setCacheMessage(null);
    setManualReviewByRowId({});
  };

  const mergeJudgeIntoState = (list: RefereeApiRowResult[], step?: 1 | 2 | 3) => {
    if (list.length === 0) return;
    setJudgeByRowId((prev) => {
      const next = { ...prev };
      for (const r of list) {
        const existing = next[r.rowIndex];
        if (existing) {
          // 增量合并：保留已有字段，添加新字段
          const merged: RefereeApiRowResult = {
            ...existing,
            ...r,
          };
          
          // 特殊处理 text_segmentation：步骤1和步骤2的数据分别保留，不互相覆盖
          if (step === 1 && r.text_segmentation) {
            // 步骤1返回人工文本切分
            merged.text_segmentation = {
              ...existing.text_segmentation,
              identified_gaps_text: r.text_segmentation.identified_gaps_text ?? existing.text_segmentation?.identified_gaps_text,
              identified_actions_text: r.text_segmentation.identified_actions_text ?? existing.text_segmentation?.identified_actions_text,
            };
          } else if (step === 2 && r.text_segmentation) {
            // 步骤2返回AI原文证据，存入独立字段避免覆盖人工切分
            merged.text_segmentation = {
              ...existing.text_segmentation,
              // 步骤2的 gaps_text 用于AI列高亮，不覆盖人工的 identified_gaps_text
              ai_source_text: r.text_segmentation.identified_gaps_text,
            };
          } else {
            // 其他情况正常合并
            merged.text_segmentation = {
              ...existing.text_segmentation,
              ...r.text_segmentation,
            };
          }
          
          next[r.rowIndex] = merged;
        } else {
          next[r.rowIndex] = r;
        }
      }
      return next;
    });
  };

  const accumulatedJudgeList = useMemo((): RefereeApiRowResult[] => {
    const list = Object.values(judgeByRowId);
    if (list.length === 0) return [];
    return list.sort((a, b) => a.rowIndex - b.rowIndex);
  }, [judgeByRowId]);

  const lastJudgeResults: RefereeApiRowResult[] | null =
    accumulatedJudgeList.length > 0 ? accumulatedJudgeList : null;

  const exposedList = useMemo(() => parsed?.headers.filter((h) => exposedMap[h]) ?? [], [parsed?.headers, exposedMap]);

  const distinctCounterOptions = useMemo(() => {
    if (!parsed || !counterFilterColumn || !parsed.headers.includes(counterFilterColumn)) return [];
    const s = new Set<string>();
    for (const row of parsed.rows) {
      const t = String(row[counterFilterColumn] ?? "").trim();
      if (t) s.add(t);
    }
    return [...s].sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
  }, [parsed, counterFilterColumn]);

  /** 获取行号区间筛选后的原始行下标列表 */
  const rowRangeIndices = useMemo(() => {
    if (!parsed) return [];

    const start = parseInt(rowRangeStart, 10);
    const end = parseInt(rowRangeEnd, 10);

    // 如果输入了有效的行号区间，则使用区间筛选
    if (!isNaN(start) && !isNaN(end) && start >= 1 && end >= start && start <= parsed.rows.length) {
      const actualEnd = Math.min(end, parsed.rows.length);
      return Array.from({ length: actualEnd - start + 1 }, (_, i) => start - 1 + i);
    }

    return [];
  }, [parsed, rowRangeStart, rowRangeEnd]);

  /** 筛选后参与预览与批量裁判的「原始行下标」列表（优先使用行号区间） */
  const filteredIndices = useMemo(() => {
    if (!parsed) return [];

    // 如果设置了行号区间，优先使用行号区间筛选
    if (rowRangeIndices.length > 0) {
      return rowRangeIndices;
    }

    // 否则使用专柜筛选
    if (!counterFilterColumn || !parsed.headers.includes(counterFilterColumn)) {
      return parsed.rows.map((_, i) => i);
    }
    const v = counterFilterValue.trim();
    if (v === "") return parsed.rows.map((_, i) => i);
    return parsed.rows
      .map((row, i) => (String(row[counterFilterColumn] ?? "").trim() === v ? i : -1))
      .filter((i): i is number => i >= 0);
  }, [parsed, counterFilterColumn, counterFilterValue, rowRangeIndices]);

  /** 获取批量执行使用的行下标列表（同 filteredIndices） */
  const getRowRangeIndices = useCallback(() => {
    return filteredIndices;
  }, [filteredIndices]);

  const hasAnyJudgeResult = accumulatedJudgeList.length > 0;

  const showJudgeColumnsInPreview = hasAnyJudgeResult;

  const mappingValid = Boolean(
    parsed &&
      parsed.headers.length >= 3 &&
      manualColumnA &&
      manualColumnB &&
      aiColumn &&
      manualColumnA !== manualColumnB &&
      manualColumnA !== aiColumn &&
      manualColumnB !== aiColumn &&
      parsed.headers.includes(manualColumnA) &&
      parsed.headers.includes(manualColumnB) &&
      parsed.headers.includes(aiColumn) &&
      exposedList.length > 0
  );

  const previewColumns = useMemo(() => {
    const base = buildPreviewTableColumns(exposedList, {
      mappingValid,
      aiColumn,
      appendJudgeExtras: false,
    });
    const withRef = appendRefereeExtractPreviewColumns(base, mappingValid, aiColumn);
    // 始终显示 AI_判定结果、AI_采纳率得分、人工复核结果 三列（无论是否有裁判结果）
    return [...withRef, ...EXPORT_EXTRA_COLUMNS];
  }, [exposedList, mappingValid, aiColumn]);

  const previewRows = useMemo(() => {
    if (!parsed) return [] as { sourceIndex: number; cells: Record<string, string>; rawManualA?: string; rawManualB?: string; rawMerged?: string; rawAiText?: string; extractedDimensions?: string[]; extractedWeapons?: string[]; extractedAiDimensions?: string[]; textSegmentation?: { identified_gaps_text?: string; identified_actions_text?: string }; aiTextSegmentation?: { ai_source_text?: string } }[];

    const extraCols = EXPORT_EXTRA_COLUMNS as readonly string[];

    return filteredIndices.slice(0, 20).map((sourceIndex) => {
      const row = parsed.rows[sourceIndex];
      const out: Record<string, string> = {};
      const jr = judgeByRowId[sourceIndex];

      // 提取人工维度和武器用于高亮（步骤1结果）
      // 维度标签只从 identified_gaps_text（缺口区域）提取
      // 武器标签只从 identified_actions_text（行动区域）提取
      const extractedDimensions: string[] = [];
      const extractedWeapons: string[] = [];

      // 从缺口区域文本提取维度标签
      const gapsText = jr?.text_segmentation?.identified_gaps_text ?? "";
      if (gapsText) {
        const allDimensions = Object.keys(DIMENSION_COLORS);
        for (const dim of allDimensions) {
          // 检查维度名称本身
          if (gapsText.includes(dim)) {
            extractedDimensions.push(dim);
          } else {
            // 检查关键词是否匹配
            const keywords = DIMENSION_KEYWORDS[dim];
            if (keywords && keywords.some((kw) => gapsText.includes(kw))) {
              extractedDimensions.push(dim);
            }
          }
        }
      }

      // 从行动区域文本提取武器标签
      const actionsText = jr?.text_segmentation?.identified_actions_text ?? "";
      if (actionsText) {
        for (const weapon of WEAPON_NAMES) {
          if (actionsText.includes(weapon)) {
            extractedWeapons.push(weapon);
          }
        }
      }

      const rawAiText = String(row[aiColumn] ?? "");

      // 提取 AI 维度用于正文高亮：步骤 2 标签串 + 基于 DIMENSION_KEYWORDS 回扫 AI 原文（避免步骤 2 漏标时正文无法打标，如畅销款归货品维度）
      const extractedAiDimensions: string[] = [];
      const aiDimensionsText = jr?.extracted_ai_dimensions ?? "";
      const allAiDims = Object.keys(DIMENSION_COLORS);
      for (const dim of allAiDims) {
        const fromStep2 = aiDimensionsText.includes(dim);
        const keywords = DIMENSION_KEYWORDS[dim];
        const fromKeywords =
          rawAiText.trim().length > 0 &&
          keywords &&
          keywords.some((kw) => rawAiText.includes(kw));
        if (fromStep2 || fromKeywords) {
          extractedAiDimensions.push(dim);
        }
      }

      const manualA = row[manualColumnA] ?? "";
      const manualB = row[manualColumnB] ?? "";
      const merged = mappingValid ? mergeManualColumns([manualA, manualB]) : "";

      for (const col of previewColumns) {
        if (extraCols.includes(col)) continue;
        if (col === PREVIEW_REF_AI_DIMENSIONS) {
          out[col] = jr?.extracted_ai_dimensions ?? "";
          continue;
        }
        if (col === PREVIEW_REF_HUMAN_ACTIONS) {
          out[col] = jr?.extracted_human_actions ?? "";
          continue;
        }
        if (col === PREVIEW_MAPPING_ANALYSIS) {
          out[col] = jr?.mapping_analysis ?? "";
          continue;
        }
        if (mappingValid && col === PREVIEW_MERGED_MANUAL_HEADER) {
          out[col] = merged;
        } else {
          out[col] = row[col] ?? "";
        }
      }
      // 始终填充 AI 判定列（无结果时为空）
      out["AI_判定结果"] = jr?.AI_判定结果 ?? "";
      out["AI_采纳率得分"] = jr?.AI_采纳率得分 ?? "";
      out["人工复核结果"] = manualReviewByRowId[sourceIndex] ?? "";
      return {
        sourceIndex,
        cells: out,
        rawManualA: manualA,
        rawManualB: manualB,
        rawMerged: merged,
        rawAiText,
        extractedDimensions,
        extractedWeapons,
        extractedAiDimensions,
        textSegmentation: jr?.text_segmentation,
        aiTextSegmentation: jr?.text_segmentation
          ? { ai_source_text: jr.text_segmentation.ai_source_text }
          : undefined,
      };
    });
  }, [
    parsed,
    filteredIndices,
    previewColumns,
    judgeByRowId,
    manualReviewByRowId,
    mappingValid,
    manualColumnA,
    manualColumnB,
  ]);

  const resetSelectionOnParse = (p: ParsedWorkbook, fileName: string) => {
    const exposed = buildDefaultExposedMap(p.headers);
    const { manualA, manualB, ai } = defaultRefereeMapping(p.headers);
    const fc = pickHeaderByCandidates(p.headers, ["专柜名称", "专柜号", "专柜"]);

    setExposedMap(exposed);
    setManualColumnA(manualA);
    setManualColumnB(manualB);
    setAiColumn(ai);
    setCounterFilterColumn(fc || p.headers[0] || "");
    setCounterFilterValue("");
    setJudgeByRowId({});
    setManualReviewByRowId({});
    setRefereeRaw(null);
    setApiError(null);
    setSnapshotForExport(null);

    // 保存到缓存
    saveToCache({
      filename: fileName,
      parsed: p,
      exposedMap: exposed,
      manualColumnA: manualA,
      manualColumnB: manualB,
      aiColumn: ai,
      counterFilterColumn: fc || p.headers[0] || "",
    });
    setCacheMessage(`已缓存：${fileName}`);
  };

  const handleFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    setParseError(null);
    setParsed(null);
    if (!file) return;

    if (!/\.(xlsx|xls)$/i.test(file.name)) {
      setParseError("请上传 .xlsx 或 .xls");
      setFilename("");
      return;
    }

    setFilename(file.name);

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const ab = reader.result as ArrayBuffer;
        const p = parseFirstSheet(ab);
        if (!p.sheetName || p.headers.length === 0) {
          setParseError("首张工作表无表头或为空");
          return;
        }
        setParsed(p);
        resetSelectionOnParse(p, file.name);
      } catch (e) {
        setParsed(null);
        setParseError(e instanceof Error ? e.message : "解析失败");
        setFilename("");
      }
    };
    reader.readAsArrayBuffer(file);
  };

  const toggleExposed = (h: string) => {
    setExposedMap((prev) => ({ ...prev, [h]: !prev[h] }));
  };

  const handleExportFiltered = () => {
    if (!parsed || exposedList.length === 0) return;
    const capped = parsed.rows.slice(0, 100).map((row) => {
      const out: Record<string, string> = {};
      for (const col of exposedList) out[col] = row[col] ?? "";
      return out;
    });
    const blob = new Blob(
      [
        JSON.stringify({ sheetName: parsed.sheetName, columns: exposedList, rows: capped }, null, 2),
      ],
      { type: "application/json;charset=utf-8" }
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `excel-exposed-${parsed.sheetName || "sheet"}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportWithJudge = () => {
    const snap = snapshotForExport;
    const results = lastJudgeResults;
    if (!snap) return;

    const extra = [...EXPORT_EXTRA_COLUMNS];
    const headers = [...snap.headers];
    for (const h of extra) {
      if (!headers.includes(h)) headers.push(h);
    }

    const byIdx = new Map(results?.map((r) => [r.rowIndex, r]) ?? []);
    const aoa: string[][] = [headers];
    for (let i = 0; i < snap.rows.length; i += 1) {
      const row = snap.rows[i];
      const jr = byIdx.get(i);
      const line = headers.map((h) => {
        if (h === "AI_判定结果") return jr?.AI_判定结果 ?? "";
        if (h === "AI_采纳率得分") return jr?.AI_采纳率得分 ?? "";
        if (h === "人工复核结果") return manualReviewByRowId[i] ?? "";
        return row[h] ?? "";
      });
      aoa.push(line);
    }

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    const safeName = (
      (snap.sheetName || "Sheet1").replace(/[\\/:*?\[\]]/g, "_").slice(0, 31) || "Sheet1"
    );
    XLSX.utils.book_append_sheet(wb, ws, safeName || "Sheet1");

    const base = (filename || "export").replace(/\.(xlsx|xls)$/i, "") || "export";
    XLSX.writeFile(wb, `${base}-裁判导出.xlsx`);
  };

  const busy = loading || batchLoading || Object.keys(rowStepLoading).length > 0;

  const ensureExportSnapshot = () => {
    setSnapshotForExport((prev) =>
      prev ??
      (parsed
        ? {
            headers: [...parsed.headers],
            rows: parsed.rows.map((r) => ({ ...r })),
            sheetName: parsed.sheetName,
          }
        : null)
    );
  };

  const callRefereeApi = async (
    indices: number[],
    step?: 1 | 2 | 3,
    signal?: AbortSignal
  ): Promise<RefereeApiPayload> => {
    if (!parsed || indices.length === 0) {
      throw new Error("无待裁判行");
    }
    const response = await fetch("/api/excel-judge/referee", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sheetName: parsed.sheetName,
        manualColumnA,
        manualColumnB,
        aiColumn,
        exposedColumns: exposedList,
        rows: parsed.rows,
        stubOnly,
        rowIndices: indices,
        step, // 分步骤执行：1=人工打标 2=AI打标 3=咬合分析
      }),
      signal,
    });
    const payload = (await response.json()) as RefereeApiPayload;
    if (!response.ok || payload.ok === false) {
      const msg = typeof payload.error === "string" ? payload.error : `HTTP ${response.status}`;
      throw new Error(msg);
    }
    return payload;
  };

  const handleRunJudge = async () => {
    if (!parsed || !mappingValid || busy) return;
    if (filteredIndices.length === 0) {
      setApiError("当前筛选下没有数据行");
      return;
    }
    setLoading(true);
    setApiError(null);
    try {
      const payload = await callRefereeApi(filteredIndices);
      setRefereeRaw(payload);
      mergeJudgeIntoState(payload.results ?? []);
      ensureExportSnapshot();
    } catch (e) {
      setApiError(e instanceof Error ? e.message : "请求失败");
    } finally {
      setLoading(false);
    }
  };

  /** 分步骤执行单行处理 */
  const handleRunRowStep = async (sourceIndex: number, step: 1 | 2 | 3) => {
    if (!parsed || !mappingValid) return;
    setRowStepLoading((prev) => ({ ...prev, [sourceIndex]: step }));
    setApiError(null);
    try {
      const payload = await callRefereeApi([sourceIndex], step);
      setRefereeRaw(payload);
      mergeJudgeIntoState(payload.results ?? [], step);
      ensureExportSnapshot();
    } catch (e) {
      setApiError(e instanceof Error ? e.message : "请求失败");
    } finally {
      setRowStepLoading((prev) => {
        const next = { ...prev };
        delete next[sourceIndex];
        return next;
      });
    }
  };

  /** 带并发控制的Promise.all，限制同时执行的任务数，支持中止 */
  const promiseAllWithConcurrency = async <T,>(
    tasks: (() => Promise<T>)[],
    concurrency: number,
    shouldStop?: () => boolean
  ): Promise<T[]> => {
    const results: T[] = new Array(tasks.length);
    let index = 0;

    const runNext = async (): Promise<void> => {
      // 检查是否已请求停止
      if (shouldStop?.()) {
        return;
      }
      const currentIndex = index++;
      if (currentIndex >= tasks.length) return;
      try {
        results[currentIndex] = await tasks[currentIndex]();
      } catch (e) {
        // 如果是中止错误，直接返回不再继续
        if (e instanceof Error && e.name === "AbortError") {
          return;
        }
        throw e;
      }
      await runNext();
    };

    const workers = Array.from({ length: concurrency }, () => runNext());
    await Promise.all(workers);
    return results;
  };

  /** 停止批量执行 */
  const stopBatchRun = useCallback(() => {
    stopRequestedRef.current = true;
    abortControllerRef.current?.abort();
    setBatchLoading(false);
    setRowStepLoading({});
    setApiError("已手动停止执行");
  }, []);

  /** 批量执行：步骤1和2并行，步骤3等待完成后执行 */
  const handleBatchRun = async () => {
    if (!parsed || !mappingValid || busy) return;

    const indices = getRowRangeIndices();
    if (indices.length === 0) {
      setApiError("当前筛选下没有数据行");
      return;
    }

    // 创建新的 AbortController
    abortControllerRef.current = new AbortController();
    stopRequestedRef.current = false;

    setBatchLoading(true);
    setApiError(null);

    // 限制并发数，避免API过载
    const concurrency = 5;
    const signal = abortControllerRef.current.signal;

    // 检查是否已请求停止的辅助函数
    const shouldStop = () => stopRequestedRef.current || signal.aborted;

    try {
      // 第一阶段：步骤1和步骤2并行执行（它们是独立的）
      // 设置所有行为"步骤1+2"加载状态
      setRowStepLoading((prev) => {
        const next = { ...prev };
        indices.forEach((idx) => (next[idx] = 1));
        return next;
      });

      // 如果已请求停止，直接退出
      if (shouldStop()) {
        setBatchLoading(false);
        setRowStepLoading({});
        return;
      }

      // 并行发起步骤1和步骤2的请求
      const step1Tasks = indices.map(
        (rowIndex) => () => callRefereeApi([rowIndex], 1, signal)
      );
      const step2Tasks = indices.map(
        (rowIndex) => () => callRefereeApi([rowIndex], 2, signal)
      );

      const [step1Results, step2Results] = await Promise.all([
        promiseAllWithConcurrency(step1Tasks, concurrency, shouldStop),
        promiseAllWithConcurrency(step2Tasks, concurrency, shouldStop),
      ]);

      // 如果已请求停止，不再处理结果
      if (shouldStop()) {
        setBatchLoading(false);
        setRowStepLoading({});
        return;
      }

      step1Results.forEach((payload) => {
        if (payload) mergeJudgeIntoState(payload.results ?? [], 1);
      });
      step2Results.forEach((payload) => {
        if (payload) mergeJudgeIntoState(payload.results ?? [], 2);
      });

      // 第二阶段：步骤3需要步骤1和2的结果
      setRowStepLoading((prev) => {
        const next = { ...prev };
        indices.forEach((idx) => (next[idx] = 3));
        return next;
      });

      // 如果已请求停止，直接退出
      if (shouldStop()) {
        setBatchLoading(false);
        setRowStepLoading({});
        return;
      }

      // 并行执行步骤3（限制并发数）
      const step3Tasks = indices.map(
        (rowIndex) => () => callRefereeApi([rowIndex], 3, signal)
      );
      const step3Results = await promiseAllWithConcurrency(step3Tasks, concurrency, shouldStop);

      // 如果已请求停止，不再处理结果
      if (shouldStop()) {
        setBatchLoading(false);
        setRowStepLoading({});
        return;
      }

      step3Results.forEach((payload) => {
        if (payload) mergeJudgeIntoState(payload.results ?? [], 3);
      });

      // 更新最后一次结果
      const validResults = step3Results.filter((r): r is RefereeApiPayload => r != null);
      if (validResults.length > 0) {
        setRefereeRaw(validResults[validResults.length - 1]);
      }

      // 清除所有加载状态
      setRowStepLoading((prev) => {
        const next = { ...prev };
        indices.forEach((idx) => delete next[idx]);
        return next;
      });

      ensureExportSnapshot();
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") {
        // 用户主动停止，不显示错误
        setApiError("已手动停止执行");
      } else {
        setApiError(e instanceof Error ? e.message : "批量执行失败");
      }
    } finally {
      // 重置状态
      stopRequestedRef.current = false;
      abortControllerRef.current = null;
      setBatchLoading(false);
      setRowStepLoading({});
    }
  };

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100">
      <div className="mx-auto w-full max-w-[min(1680px,calc(100vw-1.25rem))] space-y-6 px-3 py-6 pb-10 sm:px-5 lg:px-8 lg:py-8">
        <nav className="flex gap-4 text-sm">
          <Link href="/" className="text-cyan-400 underline-offset-4 hover:text-cyan-300 hover:underline">
            返回 STT 调试页
          </Link>
          <Link href="/feedback" className="text-rose-300/90 underline-offset-4 hover:text-rose-200 hover:underline">
            一键吐槽 Demo
          </Link>
        </nav>

        <header className="space-y-2">
          <h1 className="font-mono text-2xl font-semibold tracking-wide text-cyan-300">
            Excel · AI 裁判
          </h1>
          <p className="max-w-2xl text-sm text-slate-400">
            上传后可在「专柜筛选」中限定行范围；预览表支持「单行裁判」逐条调用模型，「运行 AI 裁判」仅针对当前筛选后的行。人工字段 A 与 B 会合并为「实际提交内容」与 AI 对比；预览表另有合并列展示。服务端优先使用{' '}
            <code className="text-emerald-300/90">AIHUBMIX_API_KEY</code>（Gemini，默认{' '}
            <code className="text-emerald-300/90">gemini-3-pro-preview</code>），否则回退百炼{' '}
            <code className="text-emerald-300/90">BAILIAN_API_KEY</code> /{' '}
            <code className="text-emerald-300/90">DASHSCOPE_API_KEY</code>（默认{' '}
            <code className="text-emerald-300/90">qwen3.6-plus</code>）；可用{' '}
            <code className="text-emerald-300/90">EXCEL_REFEREE_MODEL</code> 覆盖模型名。全表行数过多时请分批或使用{' '}
            <code className="text-emerald-300/90">EXCEL_REFEREE_MAX_ROWS</code>。
          </p>
          <p className="text-xs text-slate-500">
            知识库引用：「缺口分析维度标签」+「营销武器与核心指标」已注入裁判 Prompt，用于标准化维度提取和武器识别。
          </p>
        </header>

        <section className="rounded-xl border border-slate-700 bg-slate-900/60 p-4">
          <h2 className="mb-3 font-mono text-sm uppercase tracking-wide text-slate-400">1 / 上传</h2>
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-600 bg-slate-800 px-4 py-2 text-sm hover:border-cyan-500/60">
              <input type="file" accept=".xlsx,.xls,application/vnd.ms-excel" className="hidden" onChange={handleFile} />
              选择 Excel
            </label>
            {cacheMessage && (
              <button
                type="button"
                onClick={clearCache}
                className="rounded border border-rose-600/50 bg-rose-950/30 px-3 py-1 text-xs text-rose-300 hover:bg-rose-900/40"
                title="清除本地缓存"
              >
                清除缓存
              </button>
            )}
          </div>
          <p className="mt-2 text-xs text-slate-500">{filename ? `当前文件：${filename}` : "未选择文件"}</p>
          {cacheMessage && <p className="mt-1 text-xs text-emerald-400">{cacheMessage}</p>}
          {parseError ? <p className="mt-2 text-sm text-rose-400">{parseError}</p> : null}
        </section>

        {parsed ? (
          <>
            <section className="rounded-xl border border-slate-700 bg-slate-900/60 p-4">
              <h2 className="mb-3 font-mono text-sm uppercase tracking-wide text-slate-400">
                2 / 透出列（勾选后参与预览与导出）
              </h2>
              <p className="mb-3 text-xs text-slate-500">
                默认勾选业务常用 8 列（表头模糊匹配括号与大小写）；若完全匹配不到任何一列则退回「全列勾选」。
              </p>
              <div className="flex flex-wrap gap-3">
                {parsed.headers.map((h) => (
                  <label key={h} className="flex cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={Boolean(exposedMap[h])}
                      onChange={() => toggleExposed(h)}
                      className="rounded border-slate-600 bg-slate-900"
                    />
                    <span className="font-mono text-slate-200">{h}</span>
                  </label>
                ))}
              </div>
              <button
                type="button"
                onClick={handleExportFiltered}
                disabled={exposedList.length === 0}
                className="mt-4 rounded-lg border border-slate-600 px-3 py-1.5 text-xs hover:border-emerald-500/50 disabled:opacity-40"
              >
                导出透出列 JSON（前 100 行）
              </button>
            </section>

            <section className="rounded-xl border border-slate-700 bg-slate-900/60 p-4">
              <h2 className="mb-3 font-mono text-sm uppercase tracking-wide text-slate-400">
                3 / 裁判列映射（三列须互不相同）
              </h2>
              <p className="mb-3 text-xs text-slate-500">
                预览表会在「AI 生成列」左侧**额外增加**一列「{PREVIEW_MERGED_MANUAL_HEADER}」，内容与送裁判时的人工 A+B 合并一致；已勾选透出的人工 A、B 等原始列仍会原样保留显示。
              </p>
              <div className="grid gap-4 sm:grid-cols-3">
                <label className="flex flex-col gap-1 text-xs text-slate-400">
                  人工字段 A
                  <select
                    value={manualColumnA}
                    onChange={(e) => setManualColumnA(e.target.value)}
                    className="rounded-lg border border-slate-600 bg-slate-950 px-2 py-2 text-sm text-slate-100"
                  >
                    {parsed.headers.map((h) => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-xs text-slate-400">
                  人工字段 B
                  <select
                    value={manualColumnB}
                    onChange={(e) => setManualColumnB(e.target.value)}
                    className="rounded-lg border border-slate-600 bg-slate-950 px-2 py-2 text-sm text-slate-100"
                  >
                    {parsed.headers.map((h) => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-xs text-slate-400">
                  AI 生成列
                  <select
                    value={aiColumn}
                    onChange={(e) => setAiColumn(e.target.value)}
                    className="rounded-lg border border-slate-600 bg-slate-950 px-2 py-2 text-sm text-slate-100"
                  >
                    {parsed.headers.map((h) => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </section>

            <section className="rounded-xl border border-slate-700 bg-slate-900/60 p-4">
              <h2 className="mb-3 font-mono text-sm uppercase tracking-wide text-slate-400">
                专柜与行号筛选（预览与「运行 AI 裁判」仅针对筛选后的行）
              </h2>

              {/* 专柜筛选 */}
              <div className="mb-4">
                <p className="mb-2 text-xs text-slate-500">
                  按「专柜号」筛选，输入要匹配的专柜号，留空表示显示全部。
                </p>
                <div className="flex items-center gap-4">
                  <div className="text-xs text-slate-400">
                    筛选列：<span className="font-mono text-slate-300">{counterFilterColumn || "—"}</span>
                  </div>
                  <label className="flex flex-1 flex-col gap-1 text-xs text-slate-400">
                    专柜号（匹配整格文本）
                    <input
                      type="text"
                      value={counterFilterValue}
                      onChange={(e) => setCounterFilterValue(e.target.value)}
                      placeholder="输入专柜号，留空表示全部"
                      className="rounded-lg border border-slate-600 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600"
                    />
                  </label>
                </div>
              </div>

              {/* 行号区间筛选 */}
              <div className="mb-4 rounded-lg border border-slate-700/50 bg-slate-800/40 p-3">
                <p className="mb-2 text-xs text-slate-400">
                  <span className="font-medium text-cyan-300">行号区间批量执行</span> · 输入起始-结束行号（如 1-10），留空则使用当前筛选结果
                </p>
                <div className="flex items-center gap-3">
                  <label className="flex flex-col gap-1 text-xs text-slate-400">
                    起始行（1-based）
                    <input
                      type="number"
                      min={1}
                      max={parsed.rows.length}
                      value={rowRangeStart}
                      onChange={(e) => setRowRangeStart(e.target.value)}
                      placeholder="如: 1"
                      className="w-28 rounded-lg border border-slate-600 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600"
                    />
                  </label>
                  <span className="mt-5 text-slate-500">-</span>
                  <label className="flex flex-col gap-1 text-xs text-slate-400">
                    结束行（1-based）
                    <input
                      type="number"
                      min={1}
                      max={parsed.rows.length}
                      value={rowRangeEnd}
                      onChange={(e) => setRowRangeEnd(e.target.value)}
                      placeholder={`如: ${Math.min(10, parsed.rows.length)}`}
                      className="w-28 rounded-lg border border-slate-600 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600"
                    />
                  </label>
                  <div className="flex-1" />
                  {batchLoading ? (
                    <button
                      type="button"
                      onClick={stopBatchRun}
                      className="mt-5 whitespace-nowrap rounded-lg border border-rose-600/60 bg-rose-950/40 px-4 py-2 text-sm font-medium text-rose-200 hover:bg-rose-900/50"
                      title="停止批量执行"
                    >
                      停止执行
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleBatchRun()}
                      disabled={!mappingValid || busy}
                      className="mt-5 whitespace-nowrap rounded-lg border border-cyan-600/60 bg-cyan-950/40 px-4 py-2 text-sm font-medium text-cyan-200 hover:bg-cyan-900/50 disabled:cursor-not-allowed disabled:opacity-40"
                      title="按顺序执行步骤1→2→3，每行单独调用模型"
                    >
                      批量执行（步骤1+2并行→3）
                    </button>
                  )}
                </div>
                <p className="mt-2 text-xs text-slate-500">
                  区间行数：<span className="font-mono text-slate-300">{getRowRangeIndices().length}</span> 行
                  {getRowRangeIndices().length > 0 && (
                    <span className="ml-2 text-slate-600">
                      (行 {getRowRangeIndices()[0] + 1} 到行 {getRowRangeIndices()[getRowRangeIndices().length - 1] + 1})
                    </span>
                  )}
                </p>
              </div>

              <p className="text-xs text-slate-500">
                当前筛选：<span className="font-mono text-slate-300">{filteredIndices.length}</span> 行 · 全表{" "}
                <span className="font-mono text-slate-300">{parsed.rows.length}</span> 行 · 预览至多展示 20 行
              </p>
            </section>

            <section className="rounded-xl border border-slate-700 bg-slate-900/60 p-5 lg:p-6">
              <h2 className="mb-4 font-mono text-sm uppercase tracking-wide text-slate-400">
                4 / 预览（筛选结果前 20 行
                {showJudgeColumnsInPreview ? "；表尾追加判定列" : ""}；可点「单行裁判」逐条调用模型）
              </h2>
              <div className="debug-scroll max-h-[min(76vh,940px)] overflow-auto rounded-xl border border-slate-600/80 bg-[#0a0f1a] p-4 shadow-inner sm:p-5">
                <table className="min-w-max border-separate border-spacing-0 text-sm">
                  <thead className="sticky top-0 z-10 bg-[#121a2c] shadow-[0_1px_0_rgba(71,85,105,0.5)]">
                    <tr>
                      <th
                        className="sticky left-0 z-20 min-w-[3.25rem] border border-slate-700 bg-[#121a2c] px-3 py-3 text-left text-sm font-semibold text-slate-400 shadow-[1px_0_0_rgba(71,85,105,0.4)]"
                        title="源表中的数据行序号（第 1 行数据为 1）"
                      >
                        行#
                      </th>
                      <th className="min-w-[6.75rem] border border-slate-700 bg-[#121a2c] px-2 py-3 text-left text-sm font-semibold text-sky-300/95">
                        操作
                      </th>
                      {previewColumns.map((col) => {
                        const isExtra = (EXPORT_EXTRA_COLUMNS as readonly string[]).includes(col);
                        const isRefExtract =
                          col === PREVIEW_REF_AI_DIMENSIONS || col === PREVIEW_REF_HUMAN_ACTIONS || col === PREVIEW_MAPPING_ANALYSIS;
                        const tone = isExtra
                          ? "text-amber-300/95"
                          : isRefExtract
                            ? "text-violet-300/95"
                            : "text-emerald-300/95";
                        return (
                          <th
                            key={col}
                            className={`${previewColumnHeaderClass(col)} ${tone} bg-[#121a2c]`}
                          >
                            {col}
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {previewRows.map((entry, idx) => (
                      <tr key={`${entry.sourceIndex}-${idx}`} className="odd:bg-[#0d121c]/80 even:bg-[#0a0f1a]">
                        <td
                          className="sticky left-0 z-[1] border border-slate-800 bg-[#0f1522] px-3 py-2.5 font-mono text-slate-400 shadow-[1px_0_0_rgba(30,41,59,0.6)]"
                          title={`原始行下标（0-based）${entry.sourceIndex}`}
                        >
                          {entry.sourceIndex + 1}
                        </td>
                        <td className="border border-slate-800 px-2 py-2 align-top">
                          <div className="flex flex-col gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleRunRowStep(entry.sourceIndex, 1)}
                              disabled={!mappingValid || busy}
                              className="whitespace-nowrap rounded border border-emerald-600/60 bg-emerald-950/40 px-2 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-900/50 disabled:cursor-not-allowed disabled:opacity-40"
                              title="步骤1：处理人工A+B，产出人工认知与行动"
                            >
                              {rowStepLoading[entry.sourceIndex] === 1 ? "步骤1…" : "步骤1：人工打标"}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleRunRowStep(entry.sourceIndex, 2)}
                              disabled={!mappingValid || busy}
                              className="whitespace-nowrap rounded border border-amber-600/60 bg-amber-950/40 px-2 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-900/50 disabled:cursor-not-allowed disabled:opacity-40"
                              title="步骤2：处理AI核心分析，产出AI缺口维度"
                            >
                              {rowStepLoading[entry.sourceIndex] === 2 ? "步骤2…" : "步骤2：AI打标"}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleRunRowStep(entry.sourceIndex, 3)}
                              disabled={!mappingValid || busy}
                              className="whitespace-nowrap rounded border border-violet-600/60 bg-violet-950/40 px-2 py-1 text-[11px] font-medium text-violet-200 hover:bg-violet-900/50 disabled:cursor-not-allowed disabled:opacity-40"
                              title="步骤3：映射咬合分析，产出最终结果"
                            >
                              {rowStepLoading[entry.sourceIndex] === 3 ? "步骤3…" : "步骤3：咬合分析"}
                            </button>
                          </div>
                        </td>
                        {previewColumns.map((col) => {
                          const cellValue = entry.cells[col] ?? "";
                          // 对裁判提取字段进行特殊渲染
                          if (col === PREVIEW_REF_AI_DIMENSIONS || col === PREVIEW_REF_HUMAN_ACTIONS) {
                            return (
                              <td key={col} className={previewColumnCellClass(col)}>
                                {cellValue ? (
                                  <DimensionTagsDisplay text={cellValue} columnType={col} />
                                ) : (
                                  <span className="text-slate-600">—</span>
                                )}
                              </td>
                            );
                          }
                          // 映射咬合分析列渲染
                          if (col === PREVIEW_MAPPING_ANALYSIS) {
                            return (
                              <td key={col} className={previewColumnCellClass(col)}>
                                {cellValue ? (
                                  <MappingAnalysisDisplay text={cellValue} />
                                ) : (
                                  <span className="text-slate-600">—</span>
                                )}
                              </td>
                            );
                          }
                          // 人工 A+B 列高亮标注被提取的内容
                          if (col === PREVIEW_MERGED_MANUAL_HEADER) {
                            const hasExtractions = entry.extractedDimensions && entry.extractedDimensions.length > 0 ||
                                                   entry.extractedWeapons && entry.extractedWeapons.length > 0;
                            return (
                              <td key={col} className={previewColumnCellClass(col)}>
                                {hasExtractions && entry.rawMerged ? (
                                  <HighlightedMergedContent
                                    text={entry.rawMerged}
                                    extractedDimensions={entry.extractedDimensions || []}
                                    extractedWeapons={entry.extractedWeapons || []}
                                    textSegmentation={entry.textSegmentation}
                                  />
                                ) : (
                                  cellValue
                                )}
                              </td>
                            );
                          }
                          // AI 核心分析列高亮标注提取的维度标签
                          if (col === aiColumn && entry.extractedAiDimensions && entry.extractedAiDimensions.length > 0) {
                            return (
                              <td key={col} className={previewColumnCellClass(col)}>
                                <HighlightedAiContent
                                  text={cellValue}
                                  extractedDimensions={entry.extractedAiDimensions || []}
                                  textSegmentation={entry.aiTextSegmentation}
                                />
                              </td>
                            );
                          }
                          // 人工复核结果列渲染为输入框
                          if (col === "人工复核结果") {
                            return (
                              <td key={col} className={previewColumnCellClass(col)}>
                                <input
                                  type="text"
                                  value={cellValue}
                                  onChange={(e) => {
                                    const newValue = e.target.value;
                                    setManualReviewByRowId((prev) => ({
                                      ...prev,
                                      [entry.sourceIndex]: newValue,
                                    }));
                                  }}
                                  placeholder="输入复核意见..."
                                  className="w-full rounded border border-slate-600 bg-slate-900 px-2 py-1 text-sm text-slate-200 placeholder:text-slate-600 focus:border-cyan-500 focus:outline-none"
                                />
                              </td>
                            );
                          }
                          return (
                            <td key={col} className={previewColumnCellClass(col)}>
                              {cellValue}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-3 text-xs text-slate-500">
                列较多时可<strong className="font-medium text-slate-400">横向滚动</strong>；长文本列已加宽，序号列冻结在左侧。
              </p>
              <div className="mt-5 flex flex-col gap-3">
                <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-400">
                  <input
                    type="checkbox"
                    checked={stubOnly}
                    onChange={(e) => setStubOnly(e.target.checked)}
                    className="rounded border-slate-600 bg-slate-900"
                  />
                  仅占位不调模型（跳过 API Key）
                </label>
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => void handleRunJudge()}
                    disabled={!mappingValid || busy || filteredIndices.length === 0}
                    className="rounded-xl bg-cyan-600 px-5 py-2.5 font-semibold text-slate-950 hover:bg-cyan-500 disabled:cursor-not-allowed disabled:bg-slate-700 disabled:text-slate-400"
                  >
                    {loading
                      ? "运行中…"
                      : stubOnly
                        ? `运行裁判占位（筛选 ${filteredIndices.length} 行）`
                        : `运行 AI 裁判（筛选 ${filteredIndices.length} 行）`}
                  </button>
                  {!mappingValid ? (
                    <p className="py-2 text-sm text-amber-400">
                      {!parsed.headers.length
                        ? "无列"
                        : parsed.headers.length < 3
                          ? "至少需要 3 列表头以映射裁判列。"
                          : exposedList.length === 0
                            ? "请至少勾选一列透出。"
                            : "请确保三列映射互不相同且在表头中存在。"}
                    </p>
                  ) : filteredIndices.length === 0 ? (
                    <p className="py-2 text-sm text-amber-400">当前筛选无数据行，请调整专柜筛选。</p>
                  ) : (
                    <p className="py-2 text-sm text-slate-500">
                      {`全表 ${parsed.rows.length} 行 · 筛选 ${filteredIndices.length} 行 · 首张表「${parsed.sheetName}」 · 已累计裁判 ${accumulatedJudgeList.length} 行`}
                    </p>
                  )}
                </div>
              </div>
            </section>

            {(apiError || refereeRaw !== null || hasAnyJudgeResult || snapshotForExport) && (
              <section className="rounded-xl border border-slate-700 bg-slate-900/60 p-5 lg:p-6">
                <h2 className="mb-4 font-mono text-sm uppercase tracking-wide text-slate-400">5 / 裁判结果与导出</h2>
                {apiError ? <pre className="text-sm text-rose-300">{apiError}</pre> : null}
                <div className={apiError ? "mb-4 mt-3" : "mb-4"}>
                  <button
                    type="button"
                    onClick={handleExportWithJudge}
                    disabled={!snapshotForExport}
                    className="rounded-lg border border-emerald-600/60 bg-emerald-950/40 px-4 py-2.5 text-sm text-emerald-200 hover:bg-emerald-900/50 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    导出带裁判结果的 Excel（末尾三列：AI_判定结果 / AI_采纳率得分 / 人工复核结果）
                  </button>
                  <p className="mt-2 text-xs text-slate-500">
                    已累计写入 {accumulatedJudgeList.length} 行判定；未裁判过的行导出时 AI 列为空，人工复核结果以输入框内容为准。
                  </p>
                </div>
                {refereeRaw !== null && !apiError ? (
                  <>
                    {typeof refereeRaw === "object" && refereeRaw !== null && "summary" in refereeRaw ? (
                      <p className="mb-3 text-xs text-slate-500">
                        最近一次请求 · 模式：{(refereeRaw as RefereeApiPayload).mode ?? "—"}
                        {(refereeRaw as RefereeApiPayload).summary?.processedCount != null
                          ? ` · 本次处理 ${String((refereeRaw as RefereeApiPayload).summary?.processedCount)} 行`
                          : null}
                        {(refereeRaw as RefereeApiPayload).summary?.model
                          ? ` · 模型：${(refereeRaw as RefereeApiPayload).summary?.model}`
                          : null}
                        {(refereeRaw as RefereeApiPayload).summary?.hint
                          ? ` · ${(refereeRaw as RefereeApiPayload).summary?.hint}`
                          : null}
                      </p>
                    ) : null}
                    <pre className="debug-scroll max-h-[min(52vh,32rem)] overflow-auto rounded-lg border border-slate-700 bg-[#0a0f1a] p-4 text-sm leading-6 text-slate-300">
                      <code>{JSON.stringify(refereeRaw, null, 2)}</code>
                    </pre>
                  </>
                ) : null}
              </section>
            )}
          </>
        ) : null}
      </div>
    </main>
  );
}
