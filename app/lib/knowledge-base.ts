/**
 * 知识库解析模块
 * 负责读取并解析 docs/knowledge/ 下的 markdown 知识库文件
 * 为 AI 裁判系统提供结构化的维度标签和营销武器数据
 */

import { readFileSync } from "fs";
import { join } from "path";

/** 营销武器数据结构 */
export interface MarketingWeapon {
  序号: number;
  /** 唯一标识，如 MW001 */
  code: string;
  武器: string;
  目的: string;
  核心指标: string;
  维度: string;
  定义?: string;
}

/** 缺口分析维度标签数据结构 */
export interface GapDimension {
  维度标签: string;
  说明: string;
  适用场景: string;
}

/** 知识库数据结构 */
export interface KnowledgeBase {
  weapons: MarketingWeapon[];
  dimensions: GapDimension[];
  /** 按维度分组的武器名称映射 */
  weaponsByDimension: Map<string, string[]>;
  /** 维度标签列表（用于快速查询） */
  dimensionLabels: string[];
}

let cachedKnowledgeBase: KnowledgeBase | null = null;
let cachedTimestamp: number = 0;
const CACHE_TTL_MS = 30_000; // 30秒缓存，开发模式下自动刷新

/**
 * 检查缓存是否过期
 */
function isCacheExpired(): boolean {
  if (!cachedKnowledgeBase) return true;
  return Date.now() - cachedTimestamp > CACHE_TTL_MS;
}

/**
 * 解析 markdown 表格
 * 提取表头和数据行
 */
function parseMarkdownTable(content: string): { headers: string[]; rows: string[][] } {
  const lines = content.split("\n").filter((l) => l.trim());
  // 匹配 | col1 | col2 | col3 | 格式
  const tableLines = lines.filter((l) => l.trim().startsWith("|"));
  if (tableLines.length < 3) return { headers: [], rows: [] };

  // 解析表头
  const headerLine = tableLines[0];
  const headers = headerLine
    .split("|")
    .map((h) => h.trim())
    .filter((h) => h && !/^[:\-]+$/.test(h));

  // 跳过分隔线（第二行），解析数据行
  const dataLines = tableLines.slice(2);
  const rows = dataLines.map((line) =>
    line
      .split("|")
      .map((c) => c.trim())
      .filter((c, idx, arr) => {
        // 过滤掉空字符串，但保留中间的空单元格
        if (idx === 0 || idx === arr.length - 1) return c !== "";
        return true;
      })
  );

  // 确保每行数据与表头对齐
  const alignedRows = rows.filter((row) => row.length === headers.length);

  return { headers, rows: alignedRows };
}

/**
 * 解析营销武器与核心指标知识库
 */
function parseMarketingWeapons(content: string): MarketingWeapon[] {
  const { headers, rows } = parseMarkdownTable(content);
  if (rows.length === 0) return [];

  // 找到"对照表"部分的表头索引
  const headerIndex = content.indexOf("## 对照表");
  if (headerIndex === -1) return [];

  const tableSection = content.slice(headerIndex);
  const { headers: weaponHeaders, rows: weaponRows } = parseMarkdownTable(tableSection);

  const col = (name: string) =>
    weaponHeaders.findIndex((h) => h.toLowerCase() === name.toLowerCase());

  const i序号 = col("序号");
  const iCode = col("code");
  const i武器 = col("武器");
  const i目的 = col("目的");
  const i核心指标 = col("核心指标");
  const i维度 = col("维度");
  const i定义 = col("定义");

  const pick = (row: string[], i: number) => (i >= 0 ? row[i] ?? "" : "");

  const weapons: MarketingWeapon[] = [];
  for (const row of weaponRows) {
    const 序号 = parseInt(pick(row, i序号 >= 0 ? i序号 : 0), 10) || 0;
    const hasCodeCol = iCode >= 0 && i武器 >= 0;
    const 武器 = hasCodeCol ? pick(row, i武器) : pick(row, 1);
    const 目的 = hasCodeCol ? pick(row, i目的) : pick(row, 2);
    const 核心指标 = hasCodeCol ? pick(row, i核心指标) : pick(row, 3);
    const 维度 = hasCodeCol ? pick(row, i维度) : pick(row, 4);
    const 定义 = hasCodeCol ? pick(row, i定义) : pick(row, 5);
    let code = hasCodeCol ? pick(row, iCode).trim() : "";
    if (!code && 序号 > 0) {
      code = `MW${String(序号).padStart(3, "0")}`;
    }
    if (!武器) continue;

    weapons.push({
      序号,
      code,
      武器,
      目的,
      核心指标,
      维度,
      定义,
    });
  }

  return weapons;
}

/**
 * 解析缺口分析维度标签知识库
 */
function parseGapDimensions(content: string): GapDimension[] {
  const headerIndex = content.indexOf("## 维度标签列表");
  if (headerIndex === -1) return [];

  const tableSection = content.slice(headerIndex);
  const { rows } = parseMarkdownTable(tableSection);

  const dimensions: GapDimension[] = [];
  for (const row of rows) {
    if (row.length >= 3) {
      dimensions.push({
        维度标签: row[0] || "",
        说明: row[1] || "",
        适用场景: row[2] || "",
      });
    }
  }

  return dimensions;
}

/**
 * 构建知识库索引
 */
function buildKnowledgeBaseIndexes(
  weapons: MarketingWeapon[],
  dimensions: GapDimension[]
): {
  weaponsByDimension: Map<string, string[]>;
  dimensionLabels: string[];
} {
  // 按维度分组武器
  const weaponsByDimension = new Map<string, string[]>();
  for (const weapon of weapons) {
    const dim = weapon.维度;
    if (!weaponsByDimension.has(dim)) {
      weaponsByDimension.set(dim, []);
    }
    weaponsByDimension.get(dim)!.push(weapon.武器);
  }

  // 提取维度标签列表
  const dimensionLabels = dimensions.map((d) => d.维度标签);

  return { weaponsByDimension, dimensionLabels };
}

/**
 * 加载知识库
 * 从 docs/knowledge/ 目录读取 markdown 文件并解析
 * 支持热更新：30秒缓存过期后自动重新加载
 */
export function loadKnowledgeBase(): KnowledgeBase {
  // 如果缓存未过期，直接返回缓存
  if (!isCacheExpired() && cachedKnowledgeBase) {
    return cachedKnowledgeBase;
  }

  const knowledgeDir = join(process.cwd(), "docs", "knowledge");

  let weapons: MarketingWeapon[] = [];
  let dimensions: GapDimension[] = [];

  try {
    // 读取营销武器与核心指标
    const weaponsPath = join(knowledgeDir, "营销武器与核心指标.md");
    const weaponsContent = readFileSync(weaponsPath, "utf-8");
    weapons = parseMarketingWeapons(weaponsContent);
  } catch (e) {
    console.warn("[KnowledgeBase] 无法加载营销武器知识库:", e instanceof Error ? e.message : String(e));
  }

  try {
    // 读取缺口分析维度标签
    const dimensionsPath = join(knowledgeDir, "gap_analysis_dimensions.md");
    const dimensionsContent = readFileSync(dimensionsPath, "utf-8");
    dimensions = parseGapDimensions(dimensionsContent);
  } catch (e) {
    console.warn("[KnowledgeBase] 无法加载维度标签知识库:", e instanceof Error ? e.message : String(e));
  }

  const { weaponsByDimension, dimensionLabels } = buildKnowledgeBaseIndexes(weapons, dimensions);

  cachedKnowledgeBase = {
    weapons,
    dimensions,
    weaponsByDimension,
    dimensionLabels,
  };
  cachedTimestamp = Date.now();

  return cachedKnowledgeBase;
}

/**
 * 清空知识库缓存（用于热更新）
 */
export function clearKnowledgeBaseCache(): void {
  cachedKnowledgeBase = null;
}

/**
 * 格式化知识库内容为 Prompt 可用的字符串
 * 用于注入到 System Prompt 中
 */
export function formatKnowledgeBaseForPrompt(kb: KnowledgeBase): {
  dimensionsSection: string;
  weaponsSection: string;
  combinedSection: string;
} {
  // 格式化维度标签
  const dimensionsSection = kb.dimensions
    .map((d) => `- ${d.维度标签}：${d.说明}（适用场景：${d.适用场景}）`)
    .join("\n");

  // 格式化营销武器（精简版，只保留关键信息）
  const weaponsSection = kb.weapons
    .map((w) => `- [${w.code}] ${w.武器}（${w.维度}）：${w.目的}`)
    .join("\n");

  // 组合输出
  const combinedSection = `【缺口分析维度标签】（用于标注 AI 缺口类型和人工认知维度）
${dimensionsSection || "（暂无维度标签）"}

【营销武器与核心指标】（用于识别行动计划中的具体武器）
${weaponsSection || "（暂无营销武器数据）"}

使用说明：
1. 提取"AI缺口维度"时，优先从"缺口分析维度标签"中选择最匹配的标签
2. 提取"人工认知与行动"时，识别是否使用了上述营销武器，并标注对应的维度
3. 判定"采纳"时，检查人工行动计划是否针对AI指出的缺口维度使用了相关武器`;

  return {
    dimensionsSection,
    weaponsSection,
    combinedSection,
  };
}

/**
 * 获取缺省知识库（如果加载失败则返回空结构）
 */
export function getKnowledgeBaseSafe(): KnowledgeBase {
  try {
    return loadKnowledgeBase();
  } catch (e) {
    console.error("[KnowledgeBase] 加载失败，使用空知识库:", e);
    return {
      weapons: [],
      dimensions: [],
      weaponsByDimension: new Map(),
      dimensionLabels: [],
    };
  }
}

/**
 * 格式化知识库为 Markdown 表格（用于系统提示词）
 * 与 docs/knowledge/ 下的 md 文件格式保持一致
 */
export function formatKnowledgeBaseAsMarkdownTables(kb: KnowledgeBase): {
  dimensionsTable: string;
  weaponsTable: string;
} {
  // 格式化维度标签表格
  const dimensionsTable = kb.dimensions.length > 0
    ? `| 维度标签 | 说明 | 适用场景 |
| ---- | -------------- | ---------------------- |
${kb.dimensions.map(d => `| ${d.维度标签} | ${d.说明} | ${d.适用场景} |`).join("\n")}`
    : "（暂无维度标签数据）";

  // 格式化营销武器表格（包含定义列，用于Prompt）
  const weaponsTable = kb.weapons.length > 0
    ? `| 序号 | code | 武器 | 目的 | 核心指标 | 维度 | 定义 |
| :---: | :--- | :--- | :--- | :--- | :--- | :--- |
${kb.weapons.map((w) => `| ${w.序号} | ${w.code} | ${w.武器} | ${w.目的} | ${w.核心指标} | ${w.维度} | ${w.定义 || ""} |`).join("\n")}`
    : "（暂无营销武器数据）";

  return { dimensionsTable, weaponsTable };
}
