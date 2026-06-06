import { getExcelRefereeTemperature } from "@/app/lib/llm-env";
import {
  mergeManualColumns,
  snapshotCounterFieldsForRow,
  type CounterFieldsLogSlice,
  type RefereeMapping,
  type RefereeRowInput,
} from "@/app/lib/excel-referee";
import {
  appendExcelRefereeReadableRecord,
  prettifyPossibleJson,
  truncatePromptForLog,
  writeExcelRefereeJsonLine,
} from "@/app/lib/excel-referee-logger";
import { getKnowledgeBaseSafe, formatKnowledgeBaseForPrompt, formatKnowledgeBaseAsMarkdownTables } from "@/app/lib/knowledge-base";

/** 基础系统提示词：预处理 + 双向映射 */
const BASE_SYSTEM_PROMPT = `# 进阶版预处理与比对 Prompt

你是一个资深的零售业务数据分析专家。你需要评估业务员是否采纳了 AI 给出的【缺口分析建议】。
为了保证客观，请你严格按照以下“拆解-映射”的逻辑步骤进行思考和评判：

【步骤 1：预处理与降噪 (思考过程)】
- 对于【AI建议】，提取出其分析的核心维度（如渠道缺口、人群缺口、货品缺口等）。
- 对于【业务员实际提交内容】，请忽略纯粹的数据指标汇报（如销售额xxx、完成率xxx%），重点提取两部分：
  1. 业务员自己写的“缺口认知”（他认为问题出在哪）。
  2. 业务员制定的“行动计划/武器”（他打算做什么，如调陈列、做培训、改折扣等）。

【步骤 2：双向映射比对 (思考过程)】
- 映射A（认知咬合）：业务员写的“缺口认知”中，是否包含了 AI 提出的核心维度？
- 映射B（行为承接）：业务员的“行动计划”中，使用的武器是否明确针对了 AI 提出的缺口问题进行解决？

【步骤 3：最终判定】
满足以下任一条件即算作“采纳”：
1. "完全采纳"：映射A和映射B都有极高的重合度。
2. "部分采纳"：业务员的文本中没有完全照搬AI的缺口描述，但其“行动计划”（映射B）明显是在解决AI指出的痛点；或者吸纳了AI的部分维度并结合了门店实际。
3. "拒绝"：业务员的缺口认知和行动计划，与AI指出的问题毫无关联（如AI说缺客流，业务员在搞货品盘点），或者提交的都是无意义文本。

【采纳率计算规则】
- 识别AI提出的所有缺口维度数量（N）
- 识别被采纳的缺口数量：满足映射A（认知匹配）或映射B（动作匹配）的缺口数（M）
- 采纳率 = M ÷ N × 100，结果四舍五入为整数（0-100）
- 示例：AI提出4个缺口，3个被采纳 → adoption_rate: 75

请务必以严格的 JSON 格式输出（必须是一个完整、合法的JSON对象），包含预处理的思考链路，格式如下：
{
  "extracted_ai_dimensions": "简述AI提出的缺口维度，控制在30字以内",
  "extracted_human_actions": "简述人工提取的缺口认知与行动武器，控制在50字以内",
  "mapping_analysis": "简述映射A和映射B的咬合情况，控制在50字以内",
  "label": "完全采纳/部分采纳/拒绝",
  "reason": "15字以内的最终核心评判理由",
  "adoption_rate": 75
}

重要提示：
1. 输出必须是一个完整、合法的JSON对象
2. 确保所有字符串正确闭合（双引号配对）
3. 不要输出JSON以外的任何说明文字
4. 不要使用markdown代码围栏（如 \`\`\`json ）

输出时不要有任何JSON以外的说明文字，不要markdown代码围栏。`;

/** 知识库提示词片段（动态加载） */
const KNOWLEDGE_BASE_PROMPT_SECTION = `【知识库参考】
请优先使用以下标准化的维度标签和营销武器名称，以确保结果的一致性和可对比性。

{KNOWLEDGE_BASE_CONTENT}

提取要求：
1. extracted_ai_dimensions：必须从"缺口分析维度标签"中选择最匹配的1-3个标签，用"/"分隔
2. extracted_human_actions：必须识别是否使用了"营销武器"列表中的武器名称，并标注对应的维度
3. 如果文本中提到了知识库以外的维度或武器，请同时记录原始描述和对应的标准化标签`;

/** 获取完整的 System Prompt（包含知识库） */
export function getRefereeSystemPrompt(): string {
  try {
    const kb = getKnowledgeBaseSafe();
    const { combinedSection } = formatKnowledgeBaseForPrompt(kb);

    // 如果知识库为空，只返回基础提示词
    if (kb.dimensions.length === 0 && kb.weapons.length === 0) {
      console.warn("[excel-referee-llm] 知识库为空，使用基础提示词");
      return BASE_SYSTEM_PROMPT;
    }

    // 构建完整的提示词
    const knowledgeSection = KNOWLEDGE_BASE_PROMPT_SECTION.replace(
      "{KNOWLEDGE_BASE_CONTENT}",
      combinedSection
    );

    return `${BASE_SYSTEM_PROMPT}\n\n${knowledgeSection}`;
  } catch (e) {
    console.warn("[excel-referee-llm] 加载知识库失败，使用基础提示词:", e);
    return BASE_SYSTEM_PROMPT;
  }
}

/** 内置系统提示词（向后兼容，动态加载知识库） */
export const REFEREE_SYSTEM_PROMPT = getRefereeSystemPrompt();

export const ALLOWED_LABELS = ["完全采纳", "部分采纳", "拒绝"] as const;

/** 扩展 JSON 含预处理字段时建议不低于 1024，避免输出被截断 */
const DEFAULT_REFEREE_MAX_TOKENS = 1024;

export type RefereeLlmRowResult = {
  rowIndex: number;
  /** 映射自 JSON label，非法时归为「未知」 */
  AI_判定结果: string;
  AI_采纳率得分: string;
  /** 模型 JSON：extracted_ai_dimensions */
  extracted_ai_dimensions?: string;
  /** 模型 JSON：extracted_human_actions */
  extracted_human_actions?: string;
  /** 模型 JSON：mapping_analysis（映射咬合分析） */
  mapping_analysis?: string;
  /** 步骤1返回的文本切分结果（用于前端区域限制打标） */
  text_segmentation?: TextSegmentation;
  /** 出错时填入简要说明 */
  _error?: string;
};

function buildUserMessage(aiSuggestion: string, actualMerged: string): string {
  const aiEmpty = !String(aiSuggestion ?? "").trim();
  const manualEmpty = !String(actualMerged ?? "").trim();

  let hint = "";
  if (aiEmpty && manualEmpty) {
    hint =
      "\n（提示：两侧皆为空视为无法对齐，可将 label 置为「拒绝」，reason 说明「均无有效内容」。）";
  } else if (aiEmpty !== manualEmpty) {
    hint =
      "\n（提示：仅一侧有实质内容时，通常不应判「完全采纳」；若无对齐关系可判「拒绝」并简述原因。）";
  }

  return `请根据系统角色与评判标准仅输出一段合法 JSON（不要有任何 JSON 以外的文字）。${hint}

【AI缺口分析建议】
${aiSuggestion || "（空）"}

【业务员实际提交内容】
${actualMerged || "（空）"}`;
}

function stripJsonFence(text: string): string {
  const t = text.trim();
  const m = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(t);
  return (m?.[1] ?? t).trim();
}

export function parseRefereeJson(content: string): {
  label: string;
  reason: string;
  extracted_ai_dimensions: string;
  extracted_human_actions: string;
  mapping_analysis: string;
  adoption_rate?: number | string;
} {
  const raw = stripJsonFence(content);
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("JSON 非对象");
  }
  const rec = parsed as Record<string, unknown>;
  const label = typeof rec.label === "string" ? rec.label.trim() : "";
  const reason = typeof rec.reason === "string" ? rec.reason.trim() : "";
  const extracted_ai_dimensions =
    typeof rec.extracted_ai_dimensions === "string" ? rec.extracted_ai_dimensions.trim() : "";
  const extracted_human_actions =
    typeof rec.extracted_human_actions === "string" ? rec.extracted_human_actions.trim() : "";
  const mapping_analysis =
    typeof rec.mapping_analysis === "string" ? rec.mapping_analysis.trim() : "";
  const adoption_rate = rec.adoption_rate as number | string | undefined;
  // 步骤处理可能只返回部分字段，不强制要求所有字段存在
  return { label, reason, extracted_ai_dimensions, extracted_human_actions, mapping_analysis, adoption_rate };
}

/** 把模型输出的 label 归一到三档；避免出现「含不字就误判拒绝」等情况 */
function normalizeLabel(label: string): string {
  const t = label.trim();
  if ((ALLOWED_LABELS as readonly string[]).includes(t)) return t;

  const compact = t.replace(/\s+/g, "");

  if (/部分/.test(compact)) return "部分采纳";
  if ((/完全|整体|全部/.test(compact) || /全盘/.test(compact)) && /采纳|沿用|复述|等价/.test(compact)) {
    return "完全采纳";
  }

  if (
    /^拒绝|^否决|^不予|^否認|^否认/.test(compact) ||
    /毫无关系|无关联|不相关|完全相反|方向相反|相互矛盾/.test(compact)
  ) {
    return "拒绝";
  }

  return "未知";
}

type ChatChoiceMessage = {
  message?: { content?: string };
  delta?: { content?: string };
};

type CompatibleChatResponse = {
  choices?: ChatChoiceMessage[];
  error?: { message?: string };
};

async function dashscopeChatCompletion(params: {
  apiKey: string;
  baseUrl: string;
  model: string;
  temperature: number;
  maxTokens: number;
  system: string;
  user: string;
}): Promise<string> {
  const url = `${params.baseUrl.replace(/\/$/, "")}/chat/completions`;
  const resp = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: params.model,
      messages: [
        { role: "system", content: params.system },
        { role: "user", content: params.user },
      ],
      temperature: params.temperature,
      max_tokens: params.maxTokens,
    }),
  });

  const data = (await resp.json()) as CompatibleChatResponse;
  if (!resp.ok) {
    const msg =
      typeof data?.error?.message === "string" ? data.error.message : `HTTP ${resp.status}`;
    throw new Error(msg);
  }

  const content =
    data.choices?.[0]?.message?.content ?? data.choices?.[0]?.delta?.content ?? "";
  if (typeof content !== "string") throw new Error("模型返回无文本");
  const text = content.trim();
  if (!text) throw new Error("模型返回为空");
  return text;
}

function counterFieldsForJsonLog(slice: CounterFieldsLogSlice): Record<string, unknown> {
  return {
    counterCodeColumn: slice.counterCodeColumn ?? null,
    counterNameColumn: slice.counterNameColumn ?? null,
    counterCode:
      slice.counterCodeColumn !== undefined ? (slice.counterCode ?? "") : null,
    counterName:
      slice.counterNameColumn !== undefined ? (slice.counterName ?? "") : null,
  };
}

/** 可读日志 meta 块中的专柜两行 */
function counterMetaLines(slice: CounterFieldsLogSlice): string[] {
  if (slice.counterCodeColumn) {
    const v =
      (slice.counterCode ?? "").length === 0 ? "(空)" : (slice.counterCode ?? "");
    return [
      `专柜编码: ${v}（数据源列「${slice.counterCodeColumn}」）`,
      slice.counterNameColumn
        ? `专柜名称: ${
            (slice.counterName ?? "").length === 0 ? "(空)" : (slice.counterName ?? "")
          }（数据源列「${slice.counterNameColumn}」）`
        : "专柜名称: —（表中未匹配到专柜名称类列）",
    ];
  }
  const nameLine = slice.counterNameColumn
    ? `专柜名称: ${
        (slice.counterName ?? "").length === 0 ? "(空)" : (slice.counterName ?? "")
      }（数据源列「${slice.counterNameColumn}」）`
    : "专柜名称: —（表中未匹配到专柜名称类列）";
  return [`专柜编码: —（表中未匹配到专柜编码类列）`, nameLine];
}

export async function refereeSingleRow(params: {
  apiKey: string;
  baseUrl: string;
  model: string;
  temperature?: number;
  maxTokens?: number;
  mapping: RefereeMapping;
  row: RefereeRowInput;
  rowIndex: number;
  /** 当前工作表全部列名顺序，用于匹配专柜编码/名称列 */
  rowHeaders: readonly string[];
}): Promise<Omit<RefereeLlmRowResult, "_error">> {
  const counterSnap = snapshotCounterFieldsForRow(
    params.row,
    params.rowHeaders
  );

  const a = String(params.row[params.mapping.manualColumnA] ?? "");
  const b = String(params.row[params.mapping.manualColumnB] ?? "");
  const ai = String(params.row[params.mapping.aiColumn] ?? "");
  const merged = mergeManualColumns([a, b]);
  const userMsg = buildUserMessage(ai, merged);

  // 动态获取包含知识库的 System Prompt
  const systemPrompt = getRefereeSystemPrompt();
  const temperature = params.temperature ?? getExcelRefereeTemperature();

  await writeExcelRefereeJsonLine({
    event: "llm_submit_messages",
    rowIndex: params.rowIndex,
    dataRowNumber: params.rowIndex + 1,
    ...counterFieldsForJsonLog(counterSnap),
    model: params.model,
    temperature,
    maxTokens: params.maxTokens ?? DEFAULT_REFEREE_MAX_TOKENS,
    endpoint: `${params.baseUrl.replace(/\/$/, "")}/chat/completions`,
    mapping: params.mapping,
    messagesCharCounts: {
      system: systemPrompt.length,
      user: userMsg.length,
    },
    note: "SYSTEM/USER 正文见下一段「调用大模型 · 提交正文」",
  });

  await appendExcelRefereeReadableRecord({
    title: "调用大模型 · 提交正文（与 API messages 中 content 一致）",
    metaLines: [
      `rowIndex(0 基): ${params.rowIndex}`,
      `数据行序号(从 1 计): ${params.rowIndex + 1}`,
      ...counterMetaLines(counterSnap),
      `model: ${params.model}`,
      `temperature: ${String(temperature)}`,
      `max_tokens: ${String(params.maxTokens ?? DEFAULT_REFEREE_MAX_TOKENS)}`,
      `POST: ${params.baseUrl.replace(/\/$/, "")}/chat/completions`,
    ],
    sections: [
      {
        heading: "SYSTEM（role=system）",
        body: truncatePromptForLog(systemPrompt),
        charCount: systemPrompt.length,
      },
      {
        heading: "USER（role=user）",
        body: truncatePromptForLog(userMsg),
        charCount: userMsg.length,
      },
    ],
  });

  const raw = await dashscopeChatCompletion({
    apiKey: params.apiKey,
    baseUrl: params.baseUrl,
    model: params.model,
    temperature,
    maxTokens: params.maxTokens ?? DEFAULT_REFEREE_MAX_TOKENS,
    system: systemPrompt,
    user: userMsg,
  });

  await writeExcelRefereeJsonLine({
    event: "llm_response_raw",
    rowIndex: params.rowIndex,
    dataRowNumber: params.rowIndex + 1,
    ...counterFieldsForJsonLog(counterSnap),
    model: params.model,
    rawCharCount: raw.length,
    note: "模型返回原文见下一段「调用大模型 · 模型回复」",
  });

  await appendExcelRefereeReadableRecord({
    title: "调用大模型 · 模型回复（choices[0].message.content）",
    metaLines: [
      `rowIndex(0 基): ${params.rowIndex}`,
      `数据行序号: ${params.rowIndex + 1}`,
      ...counterMetaLines(counterSnap),
      `model: ${params.model}`,
      `返回字符数: ${raw.length}`,
    ],
    sections: [
      {
        heading: "模型输出（尽量格式化为 JSON）",
        body: prettifyPossibleJson(truncatePromptForLog(raw)),
        charCount: raw.length,
      },
    ],
  });

  try {
    const { label, reason, extracted_ai_dimensions, extracted_human_actions, mapping_analysis, adoption_rate } = parseRefereeJson(raw);
    // 完整流程必须有 label 和 reason
    if (!label || !reason) {
      throw new Error("缺少 label / reason");
    }

    // 优先使用返回的采纳率，否则根据标签计算
    let adoptionScore = 0;
    if (typeof adoption_rate === "number" && adoption_rate >= 0 && adoption_rate <= 100) {
      adoptionScore = Math.round(adoption_rate);
    } else if (typeof adoption_rate === "string") {
      const parsed = parseInt(adoption_rate, 10);
      if (!isNaN(parsed)) {
        adoptionScore = Math.min(100, Math.max(0, parsed));
      }
    } else {
      // 根据标签计算近似采纳率
      if (label.includes("完全") || label.includes("全部")) {
        adoptionScore = 100;
      } else if (label.includes("部分") || label.includes("半")) {
        adoptionScore = 50;
      } else if (label.includes("拒绝") || label.includes("否")) {
        adoptionScore = 0;
      }
    }

    const normalized = normalizeLabel(label);
    return {
      rowIndex: params.rowIndex,
      AI_判定结果: normalized, // 保持原来的标签（完全采纳/部分采纳/拒绝）
      AI_采纳率得分: `${adoptionScore}%`, // 显示为采纳率得分
      extracted_ai_dimensions,
      extracted_human_actions,
      mapping_analysis,
    };
  } catch {
    return {
      rowIndex: params.rowIndex,
      AI_判定结果: "解析失败",
      AI_采纳率得分: "—",
      extracted_ai_dimensions: "",
      extracted_human_actions: "",
      mapping_analysis: "",
    };
  }
}

/** 受限并发执行任务 */
async function mapPool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;

  async function run(): Promise<void> {
    while (true) {
      const i = next;
      next += 1;
      if (i >= items.length) return;
      results[i] = await worker(items[i], i);
    }
  }

  const n = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: n }, () => run()));
  return results;
}

export async function refereeAllRowsLlm(params: {
  rows: RefereeRowInput[];
  mapping: RefereeMapping;
  apiKey: string;
  baseUrl?: string;
  model?: string;
  concurrency?: number;
  /** 仅裁判这些 **原始行下标**；不传则全表 */
  rowIndices?: number[];
}): Promise<RefereeLlmRowResult[]> {
  const baseUrl = params.baseUrl ?? "https://dashscope.aliyuncs.com/compatible-mode/v1";
  const model = params.model ?? process.env.EXCEL_REFEREE_MODEL ?? "qwen3.6-plus";
  const envConc = Number(process.env.EXCEL_REFEREE_CONCURRENCY);
  const defaultConc =
    Number.isFinite(envConc) && envConc >= 1 ? Math.min(Math.floor(envConc), 20) : 6;
  const concurrency = params.concurrency ?? defaultConc;

  const rowHeaders = params.rows.length > 0 ? Object.keys(params.rows[0]!) : [];

  const idxs =
    params.rowIndices != null && params.rowIndices.length > 0
      ? [...new Set(params.rowIndices.map((i) => Math.trunc(Number(i))))]
          .filter((i) => Number.isFinite(i) && i >= 0 && i < params.rows.length)
          .sort((a, b) => a - b)
      : params.rows.map((_, i) => i);

  return mapPool(idxs, concurrency, async (rowIndex) => {
    try {
      return await refereeSingleRow({
        apiKey: params.apiKey,
        baseUrl,
        model,
        mapping: params.mapping,
        row: params.rows[rowIndex] as RefereeRowInput,
        rowIndex,
        rowHeaders,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "调用失败";
      return {
        rowIndex,
        AI_判定结果: "调用失败",
        AI_采纳率得分: "—",
        extracted_ai_dimensions: "",
        extracted_human_actions: "",
        _error: msg,
      };
    }
  });
}

/** 文本切分结果类型 */
export type TextSegmentation = {
  identified_gaps_text?: string;
  identified_actions_text?: string;
};

/** 步骤处理结果类型 */
export type StepResult = {
  rowIndex: number;
  AI_判定结果?: string;
  AI_采纳率得分?: string;
  extracted_ai_dimensions?: string;
  extracted_human_actions?: string;
  mapping_analysis?: string;
  /** 步骤1返回的文本切分结果（用于前端区域限制打标） */
  text_segmentation?: TextSegmentation;
  _error?: string;
};

/** 步骤1：人工内容打标 - 从人工A+B中提取认知与行动 */
export async function refereeStep1HumanExtract(params: {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  row: Record<string, string>;
  rowIndex: number;
  mapping: RefereeMapping;
  rowHeaders: readonly string[];
}): Promise<StepResult> {
  const baseUrl = params.baseUrl ?? "https://dashscope.aliyuncs.com/compatible-mode/v1";
  const model = params.model ?? process.env.EXCEL_REFEREE_MODEL ?? "qwen3.6-plus";
  const counterSnap = snapshotCounterFieldsForRow(params.row, params.rowHeaders);

  const a = String(params.row[params.mapping.manualColumnA] ?? "");
  const b = String(params.row[params.mapping.manualColumnB] ?? "");
  const merged = mergeManualColumns([a, b]);

  // 动态加载知识库（从 docs/knowledge/ 下的 md 文件读取）
  const kb = getKnowledgeBaseSafe();
  const { dimensionsTable, weaponsTable } = formatKnowledgeBaseAsMarkdownTables(kb);

  const systemPrompt = `你是一个资深的零售业务数据分析专家。你现在的任务是：对【业务员实际提交的复盘与行动计划】进行结构化的语义提取。

【全局约束：本地知识库（单点真理）】
你在提取标签时，必须严格遵守以下两个业务知识库的定义，绝不允许捏造词汇。

=== 知识库 1：《缺口分析维度库》（用于提取认知标签） ===
${dimensionsTable}
======================================================

=== 知识库 2：《营销武器与核心指标库》（用于提取武器标签） ===
${weaponsTable}
======================================================

【处理步骤与规则】（⚠️极其重要，严格遵守，违反将导致错误判定）
第一步：文本切分（严格区分区域）
请仔细阅读用户输入的文本，将其严格切割为两部分：
- A. 问题与缺口区域：只包含【上周复盘/缺口分析】章节中描述问题、现状、痛点的句子。关键标识词：缺口、短板、回落、未产出、下滑、负增长、恶化、不足。
- B. 动作与计划区域：只包含【下周计划/行动计划】章节中描述将要采取行动的句子。关键标识：序号（1. 2. 3.）、动词开头（启动、执行、开展、引导、确保、提升）、未来时间（本周、下周）。

⚠️ 重要判定规则：
- 句子以序号（1. 2. 3.）开头 → 100%属于B区域（行动计划），绝不属于A区域
- 句子包含“本周启动”、“下周”等未来时间 → 100%属于B区域
- 句子以动词开头（如“启动邻里地推”）→ 100%属于B区域

第二步：隔离式双向提取（防交叉污染 - 违反此规则会导致严重后果）
1. 认知标签（发现了什么问题）：
   - ✅ 只能从【A. 问题与缺口区域】提取。
   - ⛔ 绝对禁止从【B区域（行动计划）】提取任何认知标签！即使行动计划中提到“针对XX缺口”，这只是动作目的描述，不是新的缺口分析，绝不能提取为认知标签！
   
2. 武器标签（采取了什么行动）：
   - ✅ 只能从【B. 动作与计划区域】提取。
   - ⛔ 绝对禁止从【A区域（缺口分析）】提取任何武器标签！

【典型错误防范（反例 - 必须避免）】
❌ 错误示例1：文本：“2. 针对其他品类缺口，立即清理滞销品库存”
   错误做法：提取认知标签“品类维度”。
   正确做法：该句以序号"2."开头属于B区域，只提取武器标签。认知标签为空！
   
❌ 错误示例2：文本：“3. 联动同楼层兰之猫开业活动，针对到店消费老客”
   错误做法：提取认知标签“老客维度”。
   正确做法：该句以序号"3."开头属于B区域，只提取武器标签“VIC沙龙/品鉴会”。认知标签为空！

【输出要求】
必须且只能输出合法的 JSON 格式数据，结构如下：
{
  "text_segmentation": {
    "identified_gaps_text": "原样摘录所有描述缺口/痛点的A区域核心段落，必须完整包含【本月缺口分析】等章节中的全部关键句子，不要遗漏任何涉及缺口、短板、负增长、回落的内容",
    "identified_actions_text": "原样摘录所有描述行动计划的B区域核心段落，必须完整包含【下周行动计划】【执行方案】等章节中的全部行动计划"
  },
  "extraction_reasoning": "简要说明提取逻辑。必须说明你是如何避免将历史数据(A区)打标为武器，以及如何避免在行动计划(B区)中提取缺口标签的。",
  "human_gap_tags": ["知识库1里的标准词汇"],
  "human_weapon_tags": ["知识库2里的标准词汇"]
}`;

  const userMsg = `${merged || "（空）"}

请仔细阅读以上内容（业务员的复盘与行动计划），提取认知标签和武器标签，按JSON格式输出。`;

  // 记录提交给大模型的完整提示词（步骤1）
  await writeExcelRefereeJsonLine({
    event: "llm_submit_messages",
    rowIndex: params.rowIndex,
    dataRowNumber: params.rowIndex + 1,
    ...counterFieldsForJsonLog(counterSnap),
    model,
    temperature: 0.38,
    maxTokens: DEFAULT_REFEREE_MAX_TOKENS,
    endpoint: `${baseUrl.replace(/\/$/, "")}/chat/completions`,
    mapping: params.mapping,
    messagesCharCounts: {
      system: systemPrompt.length,
      user: userMsg.length,
    },
    step: 1,
    note: "步骤1人工打标：SYSTEM/USER正文见下一段「调用大模型·提交正文」",
  });

  await appendExcelRefereeReadableRecord({
    title: "调用大模型·提交正文（步骤1：人工内容打标）",
    metaLines: [
      `rowIndex(0基): ${params.rowIndex}`,
      `数据行序号(从1计): ${params.rowIndex + 1}`,
      ...counterMetaLines(counterSnap),
      `model: ${model}`,
      `temperature: 0.38`,
      `max_tokens: ${DEFAULT_REFEREE_MAX_TOKENS}`,
      `POST: ${baseUrl.replace(/\/$/, "")}/chat/completions`,
      `步骤: 1 (人工内容打标 - 仅处理人工A+B)`,
    ],
    sections: [
      {
        heading: "SYSTEM（role=system）",
        body: truncatePromptForLog(systemPrompt),
        charCount: systemPrompt.length,
      },
      {
        heading: "USER（role=user）- 仅包含人工A+B内容",
        body: truncatePromptForLog(userMsg),
        charCount: userMsg.length,
      },
    ],
  });

  try {
    const raw = await dashscopeChatCompletion({
      apiKey: params.apiKey,
      baseUrl,
      model,
      temperature: 0.38,
      maxTokens: DEFAULT_REFEREE_MAX_TOKENS,
      system: systemPrompt,
      user: userMsg,
    });

    // 记录模型返回
    await writeExcelRefereeJsonLine({
      event: "llm_response_raw",
      rowIndex: params.rowIndex,
      dataRowNumber: params.rowIndex + 1,
      ...counterFieldsForJsonLog(counterSnap),
      model,
      rawCharCount: raw.length,
      step: 1,
      note: "步骤1人工打标：模型返回原文见下一段「调用大模型·模型回复」",
    });

    await appendExcelRefereeReadableRecord({
      title: "调用大模型·模型回复（步骤1：人工内容打标）",
      metaLines: [
        `rowIndex(0基): ${params.rowIndex}`,
        `数据行序号: ${params.rowIndex + 1}`,
        ...counterMetaLines(counterSnap),
        `model: ${model}`,
        `返回字符数: ${raw.length}`,
        `步骤: 1 (人工内容打标)`,
      ],
      sections: [
        {
          heading: "模型输出（尽量格式化为JSON）",
          body: prettifyPossibleJson(truncatePromptForLog(raw)),
          charCount: raw.length,
        },
      ],
    });

    // 步骤1解析新的JSON格式：text_segmentation, extraction_reasoning, human_gap_tags, human_weapon_tags
    const rawStr = stripJsonFence(raw);
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawStr) as Record<string, unknown>;
    } catch (parseErr) {
      // JSON解析失败，返回原始内容的前200字符，并记录详细错误
      const parseMsg = parseErr instanceof Error ? parseErr.message : "JSON解析失败";
      console.warn(`[refereeStep1] JSON解析失败 row=${params.rowIndex}: ${parseMsg}`, raw.slice(0, 500));
      return {
        rowIndex: params.rowIndex,
        extracted_human_actions: raw.slice(0, 200).trim(),
        _error: `JSON解析失败: ${parseMsg}`,
      };
    }

    // 提取新格式的字段
    const textSegmentation = parsed.text_segmentation as Record<string, unknown> | undefined;
    const identifiedGapsText = typeof textSegmentation?.identified_gaps_text === "string" ? textSegmentation.identified_gaps_text.trim() : "";
    const identifiedActionsText = typeof textSegmentation?.identified_actions_text === "string" ? textSegmentation.identified_actions_text.trim() : "";
    const extractionReasoning = typeof parsed.extraction_reasoning === "string" ? parsed.extraction_reasoning.trim() : "";
    const humanGapTags = Array.isArray(parsed.human_gap_tags) ? parsed.human_gap_tags as string[] : [];
    const humanWeaponTags = Array.isArray(parsed.human_weapon_tags) ? parsed.human_weapon_tags as string[] : [];

    // 组装成可读字符串存储到 extracted_human_actions
    const parts: string[] = [];

    // 文本切分结果
    if (identifiedGapsText || identifiedActionsText) {
      parts.push("【文本切分】");
      if (identifiedGapsText) {
        parts.push(`缺口区域：${identifiedGapsText.slice(0, 100)}${identifiedGapsText.length > 100 ? "…" : ""}`);
      }
      if (identifiedActionsText) {
        parts.push(`行动区域：${identifiedActionsText.slice(0, 100)}${identifiedActionsText.length > 100 ? "…" : ""}`);
      }
    }

    // 标签提取结果
    if (humanGapTags.length > 0) {
      parts.push(`认知标签：${humanGapTags.join("、")}`);
    }
    if (humanWeaponTags.length > 0) {
      parts.push(`武器标签：${humanWeaponTags.join("、")}`);
    }
    if (extractionReasoning) {
      parts.push(`提取逻辑：${extractionReasoning}`);
    }

    const extracted_human_actions = parts.length > 0 ? parts.join("；") : raw.slice(0, 200);

    return {
      rowIndex: params.rowIndex,
      extracted_human_actions,
      text_segmentation: {
        identified_gaps_text: identifiedGapsText || undefined,
        identified_actions_text: identifiedActionsText || undefined,
      },
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "调用失败";
    return {
      rowIndex: params.rowIndex,
      extracted_human_actions: "",
      _error: msg,
    };
  }
}

/** 步骤2：AI内容打标 - 从AI核心分析中提取缺口维度 */
export async function refereeStep2AiExtract(params: {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  row: Record<string, string>;
  rowIndex: number;
  mapping: RefereeMapping;
  rowHeaders: readonly string[];
}): Promise<StepResult> {
  const baseUrl = params.baseUrl ?? "https://dashscope.aliyuncs.com/compatible-mode/v1";
  const model = params.model ?? process.env.EXCEL_REFEREE_MODEL ?? "qwen3.6-plus";
  const counterSnap = snapshotCounterFieldsForRow(params.row, params.rowHeaders);

  const aiText = String(params.row[params.mapping.aiColumn] ?? "");

  // 动态加载知识库（从 docs/knowledge/ 下的 md 文件读取）
  const kb = getKnowledgeBaseSafe();
  const { dimensionsTable } = formatKnowledgeBaseAsMarkdownTables(kb);

  const systemPrompt = `你是一个严谨的 NLP 数据结构化专家。你的任务是：对【系统 AI 自动生成的结构化缺口分析报告】进行特征提取，并将其精准映射到标准业务维度库中。

【全局约束：本地知识库】
=== 知识库：《缺口分析维度库》（用于提取缺口/认知标签） ===
${dimensionsTable}
======================================================

【处理步骤与规则】
1. 结构化解析：仔细阅读输入的 AI 生成的 Markdown 结构化文本（通常包含"总览"、"渠道"、"人"、"货"等模块）。
2. 语义提纯：定位文本中描述"负向增长"、"流失"、"归零"、"缺口"的核心业务痛点。
3. 精准映射：将提取到的痛点，严格与《缺口分析维度库》中的标准词汇进行对应。必须 100% 使用知识库中的专有名词，禁止自创词汇。

【输出要求】
必须且只能输出合法的 JSON 格式数据，结构如下：
{
  "ai_analysis_summary": "一句话概括文本中指出的最严重的核心缺口",
  "extraction_reasoning": "简述映射逻辑。例如：文本提到了'新老客全面流失'，因此提取了'新客维度'和'老客维度'。",
  "ai_gap_tags": ["知识库里的标准词汇1", "知识库里的标准词汇2"],
  "tag_source_mapping": {
    "知识库里的标准词汇1": "原文中支持该标签的核心句子或片段",
    "知识库里的标准词汇2": "原文中支持该标签的核心句子或片段"
  }
}

tag_source_mapping 要求：
- 对每个提取出的 ai_gap_tags，必须在原文中找到支持该标签的最相关句子或段落
- 摘录的原文片段要精简（控制在50字以内），但必须包含关键证据词
- 如果多个标签对应同一段原文，可以重复引用

重要提示：
1. 输出必须是一个完整、合法的JSON对象
2. 确保所有字符串正确闭合（双引号配对）
3. 不要输出JSON以外的任何说明文字
4. 不要使用markdown代码围栏（如 \`\`\`json ）`;

  const userMsg = `【AI缺口分析建议】
${aiText || "（空）"}

请对以上内容进行结构化解析、语义提纯和精准映射，输出JSON格式。`;

  // 记录提交给大模型的完整提示词（步骤2）
  await writeExcelRefereeJsonLine({
    event: "llm_submit_messages",
    rowIndex: params.rowIndex,
    dataRowNumber: params.rowIndex + 1,
    ...counterFieldsForJsonLog(counterSnap),
    model,
    temperature: 0.38,
    maxTokens: DEFAULT_REFEREE_MAX_TOKENS,
    endpoint: `${baseUrl.replace(/\/$/, "")}/chat/completions`,
    mapping: params.mapping,
    messagesCharCounts: {
      system: systemPrompt.length,
      user: userMsg.length,
    },
    step: 2,
    note: "步骤2 AI打标：SYSTEM/USER正文见下一段「调用大模型·提交正文」",
  });

  await appendExcelRefereeReadableRecord({
    title: "调用大模型·提交正文（步骤2：AI内容打标）",
    metaLines: [
      `rowIndex(0基): ${params.rowIndex}`,
      `数据行序号(从1计): ${params.rowIndex + 1}`,
      ...counterMetaLines(counterSnap),
      `model: ${model}`,
      `temperature: 0.38`,
      `max_tokens: ${DEFAULT_REFEREE_MAX_TOKENS}`,
      `POST: ${baseUrl.replace(/\/$/, "")}/chat/completions`,
      `步骤: 2 (AI内容打标 - 仅处理AI核心分析)`,
    ],
    sections: [
      {
        heading: "SYSTEM（role=system）",
        body: truncatePromptForLog(systemPrompt),
        charCount: systemPrompt.length,
      },
      {
        heading: "USER（role=user）- 仅包含AI核心分析内容",
        body: truncatePromptForLog(userMsg),
        charCount: userMsg.length,
      },
    ],
  });

  try {
    const raw = await dashscopeChatCompletion({
      apiKey: params.apiKey,
      baseUrl,
      model,
      temperature: 0.38,
      maxTokens: DEFAULT_REFEREE_MAX_TOKENS,
      system: systemPrompt,
      user: userMsg,
    });

    // 记录模型返回
    await writeExcelRefereeJsonLine({
      event: "llm_response_raw",
      rowIndex: params.rowIndex,
      dataRowNumber: params.rowIndex + 1,
      ...counterFieldsForJsonLog(counterSnap),
      model,
      rawCharCount: raw.length,
      step: 2,
      note: "步骤2 AI打标：模型返回原文见下一段「调用大模型·模型回复」",
    });

    await appendExcelRefereeReadableRecord({
      title: "调用大模型·模型回复（步骤2：AI内容打标）",
      metaLines: [
        `rowIndex(0基): ${params.rowIndex}`,
        `数据行序号: ${params.rowIndex + 1}`,
        ...counterMetaLines(counterSnap),
        `model: ${model}`,
        `返回字符数: ${raw.length}`,
        `步骤: 2 (AI内容打标)`,
      ],
      sections: [
        {
          heading: "模型输出（尽量格式化为JSON）",
          body: prettifyPossibleJson(truncatePromptForLog(raw)),
          charCount: raw.length,
        },
      ],
    });

    // 步骤2解析新的JSON格式：ai_analysis_summary, extraction_reasoning, ai_gap_tags, tag_source_mapping
    const rawStr = stripJsonFence(raw);
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawStr) as Record<string, unknown>;
    } catch (parseErr) {
      // JSON解析失败，返回原始内容的前200字符，并记录详细错误
      const parseMsg = parseErr instanceof Error ? parseErr.message : "JSON解析失败";
      console.warn(`[refereeStep2] JSON解析失败 row=${params.rowIndex}: ${parseMsg}`, raw.slice(0, 500));
      return {
        rowIndex: params.rowIndex,
        extracted_ai_dimensions: raw.slice(0, 200).trim(),
        _error: `JSON解析失败: ${parseMsg}`,
      };
    }

    // 提取新格式的字段
    const aiAnalysisSummary = typeof parsed.ai_analysis_summary === "string" ? parsed.ai_analysis_summary.trim() : "";
    const extractionReasoning = typeof parsed.extraction_reasoning === "string" ? parsed.extraction_reasoning.trim() : "";
    const aiGapTags = Array.isArray(parsed.ai_gap_tags) ? (parsed.ai_gap_tags as string[]) : [];
    const tagSourceMapping = parsed.tag_source_mapping as Record<string, string> | undefined;

    // 组装成可读字符串存储到 extracted_ai_dimensions（向后兼容）
    const parts: string[] = [];

    if (aiAnalysisSummary) {
      parts.push(`核心缺口：${aiAnalysisSummary}`);
    }

    if (aiGapTags.length > 0) {
      parts.push(`缺口标签：${aiGapTags.join("、")}`);
    }

    if (extractionReasoning) {
      parts.push(`提取逻辑：${extractionReasoning}`);
    }

    const extracted_ai_dimensions = parts.length > 0 ? parts.join("；") : raw.slice(0, 200);

    // 构建用于前端高亮的文本切分信息
    const textSegmentation: TextSegmentation = {};
    if (tagSourceMapping && Object.keys(tagSourceMapping).length > 0) {
      // 将所有标签对应的原文片段合并，用于前端匹配高亮
      const allSourceTexts = Object.values(tagSourceMapping).join("\n");
      textSegmentation.identified_gaps_text = allSourceTexts;
    }

    return {
      rowIndex: params.rowIndex,
      extracted_ai_dimensions,
      text_segmentation: textSegmentation,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "调用失败";
    return {
      rowIndex: params.rowIndex,
      extracted_ai_dimensions: "",
      _error: msg,
    };
  }
}

/** 步骤3：映射咬合分析 - 对比人工和AI内容，产出最终判定 */
export async function refereeStep3MappingAnalysis(params: {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  row: Record<string, string>;
  rowIndex: number;
  mapping: RefereeMapping;
  rowHeaders: readonly string[];
  manualA?: string;
  manualB?: string;
  aiText?: string;
  /** 步骤1提取的AI缺口维度标签 */
  aiGapTags?: string[];
  /** 步骤1提取的人类主观认知缺口 */
  humanGapTags?: string[];
  /** 步骤1提取的人类营销武器 */
  humanWeaponTags?: string[];
}): Promise<StepResult> {
  const baseUrl = params.baseUrl ?? "https://dashscope.aliyuncs.com/compatible-mode/v1";
  const model = params.model ?? process.env.EXCEL_REFEREE_MODEL ?? "qwen3.6-plus";
  const counterSnap = snapshotCounterFieldsForRow(params.row, params.rowHeaders);

  const a = params.manualA ?? String(params.row[params.mapping.manualColumnA] ?? "");
  const b = params.manualB ?? String(params.row[params.mapping.manualColumnB] ?? "");
  const ai = params.aiText ?? String(params.row[params.mapping.aiColumn] ?? "");
  const merged = mergeManualColumns([a, b]);

  // 获取知识库用于武器-缺口匹配参考
  const kb = getKnowledgeBaseSafe();
  const { weaponsTable, dimensionsTable } = formatKnowledgeBaseAsMarkdownTables(kb);

  // 从知识库提取维度标签和武器名称列表，用于标准化匹配
  const dimensionLabels = kb.dimensionLabels;
  const weaponNames = kb.weapons.map(w => w.武器);

  // 辅助函数：从文本中提取标准化的维度标签
  function extractDimensionTags(text: string): string[] {
    const tags: string[] = [];
    for (const dim of dimensionLabels) {
      if (text.includes(dim)) {
        tags.push(dim);
      }
    }
    return tags;
  }

  // 辅助函数：从文本中提取标准化的武器名称
  function extractWeaponTags(text: string): string[] {
    const tags: string[] = [];
    for (const weapon of weaponNames) {
      if (text.includes(weapon)) {
        tags.push(weapon);
      }
    }
    return tags;
  }

  // 从步骤1和步骤2的结果文本中提取标准化标签
  const step1Text = String(params.row["extracted_human_actions"] ?? "");
  const step2Text = String(params.row["extracted_ai_dimensions"] ?? "");
  
  const extractedAiGaps = extractDimensionTags(ai + " " + step2Text);
  const extractedHumanGaps = extractDimensionTags(step1Text);
  const extractedHumanWeapons = extractWeaponTags(step1Text);

  // 准备标准化标签入参
  const aiGapTags = params.aiGapTags && params.aiGapTags.length > 0 
    ? params.aiGapTags 
    : extractedAiGaps;
  const humanGapTags = params.humanGapTags && params.humanGapTags.length > 0 
    ? params.humanGapTags 
    : extractedHumanGaps;
  const humanWeaponTags = params.humanWeaponTags && params.humanWeaponTags.length > 0 
    ? params.humanWeaponTags 
    : extractedHumanWeapons;

  const systemPrompt = `你是一个极其严谨的商业数据逻辑裁判。你的核心任务是：比对【AI提出的缺口维度标签】与【人类的标准化认知标签和武器标签】，判定 AI 的建议是否被人类采纳。

【全局约束：本地知识库】
=== 知识库 1：《缺口分析维度库》 ===
${dimensionsTable}
======================================================

=== 知识库 2：《营销武器与核心指标库》 ===
${weaponsTable}
======================================================

【入参数据】（裁判必须基于以下标准化标签进行判定）
1. 待验证的 AI 缺口维度标签：用户消息中的 ai_gap_tags（来自知识库1的标准化标签）
2. 人类主观认知缺口标签：用户消息中的 human_gap_tags（来自知识库1的标准化标签）
3. 人类实际使用的营销武器标签：用户消息中的 human_weapon_tags（来自知识库2的标准化武器名称）

【裁判核心规则】⚠️ 极其重要，严格遵守
请逐一遍历【待验证的 AI 缺口维度】中的每一个标签。对于任意一个 AI 缺口，只要满足以下【条件 A】或【条件 B】中的任意一条，即判定该 AI 缺口"被采纳（is_adopted: true）"；如果都不满足，则判定为"未采纳（is_adopted: false）"。

- 条件 A（认知匹配）：该 AI 缺口标签直接出现在了【人类主观认知缺口】中（说明人类在主观上承认了该问题）。
- 条件 B（动作匹配）：【人类实际使用的营销武器】中，存在能够直接解决、缓解或针对该 AI 缺口的业务动作。（例如：AI缺口是"新客/老客维度"，人类配置了"电话邀约"或"VIC沙龙"；AI缺口是"货品维度"，人类配置了"畅销款补货"或"缓滞款促销"等。只要武器能打中缺口，即使认知没对齐，也算被采纳！）

【判定汇总规则】
- 计算采纳率：被采纳的AI缺口数量 ÷ AI提出的总缺口数量
- 生成总体判定标签：
  * "完全采纳"：采纳率 >= 80%（绝大部分AI建议被采纳）
  * "部分采纳"：30% <= 采纳率 < 80%（部分采纳，部分未采纳）
  * "拒绝"：采纳率 < 30%（大部分AI建议未被采纳）

【强制输出格式】
必须且只能输出合法的 JSON 字符串，不要包含任何如 \`\`\`json 这样的 Markdown 标记，确保系统可以直接解析。结构必须严格如下：

{
  "overall_adoption_summary": "总结采纳情况，格式如：AI共提出X个缺口维度，被人类采纳Y个，AI诊断采纳率为 Z%。",
  "overall_label": "完全采纳/部分采纳/拒绝",
  "adoption_details": [
    {
      "ai_gap": "当前遍历的AI缺口名称",
      "is_adopted": true或false,
      "match_condition": "满足了哪个条件？必须且只能输出以下四个值之一：'条件A(认知匹配)', '条件B(动作匹配)', '双重匹配', '未匹配'",
      "matched_human_tags": "如果条件A满足，列出人类认知中匹配的标签（如'老客维度'）；如果条件B满足，列出使用的营销武器（如'VIC沙龙、电话邀约'）；如果双重匹配则两者都列出；未匹配则填空",
      "reason": "简述裁判理由。例如：'人类认知中直接对齐了该缺口'；或'人类虽未提及，但使用了[XXX]武器，能够有效解决此缺口'；若未匹配，说明'人类既未察觉该缺口，也缺乏针对性的营销武器'。"
    }
  ]
}

重要提示：
1. 输出必须是一个完整、合法的JSON对象
2. 确保所有字符串正确闭合（双引号配对）
3. 不要输出JSON以外的任何说明文字
4. 不要使用markdown代码围栏（如 \`\`\`json ）`;

  const userMsg = `【裁判任务开始】

=== 标准化标签入参（用于判定匹配） ===
1. 待验证的 AI 缺口维度标签（ai_gap_tags）：${aiGapTags.length > 0 ? aiGapTags.join("、") : "（待从AI文本中提取）"}

2. 人类主观认知缺口标签（human_gap_tags）：${humanGapTags.length > 0 ? humanGapTags.join("、") : "（待从人工文本中提取）"}

3. 人类实际使用的营销武器标签（human_weapon_tags）：${humanWeaponTags.length > 0 ? humanWeaponTags.join("、") : "（待从人工文本中提取）"}

=== 原始参考文本（用于上下文理解） ===
【AI缺口分析建议】
${ai || "（空）"}

【业务员实际提交内容】
上周执行（人工）：${a || "（空）"}
下一步计划（人工）：${b || "（空）"}
合并内容：${merged || "（空）"}

【裁判要求】
请基于<strong>标准化标签入参</strong>进行匹配判定：
- 条件A（认知匹配）：检查 ai_gap_tags 中的标签是否在 human_gap_tags 中
- 条件B（动作匹配）：检查 ai_gap_tags 中的标签是否有对应的武器在 human_weapon_tags 中能解决该缺口
- matched_human_tags 字段必须填写<strong>标准化的标签名称</strong>（如"老客维度"、"VIC沙龙/品鉴会"），不要写原始文本`;

  try {
    const raw = await dashscopeChatCompletion({
      apiKey: params.apiKey,
      baseUrl,
      model,
      temperature: 0.38,
      maxTokens: DEFAULT_REFEREE_MAX_TOKENS,
      system: systemPrompt,
      user: userMsg,
    });

    // 步骤3解析新的JSON格式
    const rawStr = stripJsonFence(raw);
    let parsed: {
      overall_adoption_summary?: string;
      overall_label?: string;
      adoption_details?: Array<{
        ai_gap: string;
        is_adopted: boolean;
        match_condition: string;
        matched_human_tags?: string;
        reason: string;
      }>;
    };
    
    try {
      parsed = JSON.parse(rawStr) as typeof parsed;
    } catch (parseErr) {
      const parseMsg = parseErr instanceof Error ? parseErr.message : "JSON解析失败";
      console.warn(`[refereeStep3] JSON解析失败 row=${params.rowIndex}: ${parseMsg}`, raw.slice(0, 500));
      return {
        rowIndex: params.rowIndex,
        AI_判定结果: "解析失败",
        AI_采纳率得分: "—",
        mapping_analysis: raw.slice(0, 200).trim(),
        _error: `JSON解析失败: ${parseMsg}`,
      };
    }

    // 从新的JSON格式提取判定结果
    const overallLabel = parsed.overall_label || "";
    const adoptionSummary = parsed.overall_adoption_summary || "";
    const adoptionDetails = parsed.adoption_details || [];

    // 计算采纳率得分（0-100）
    let adoptionScore = 0;
    if (adoptionDetails.length > 0) {
      const adoptedCount = adoptionDetails.filter(d => d.is_adopted).length;
      adoptionScore = Math.round((adoptedCount / adoptionDetails.length) * 100);
    } else if (adoptionSummary) {
      // 尝试从 adoptionSummary 中解析百分比（如 "AI诊断采纳率为 65%"）
      const match = adoptionSummary.match(/(\d+)%/);
      if (match) {
        adoptionScore = parseInt(match[1], 10);
      }
    }

    // 归一化标签
    const normalized = normalizeLabel(overallLabel);

    // 构建 mapping_analysis 字符串（展示AI缺口与人工标签/武器的映射关系）
    let mappingAnalysis = adoptionSummary;
    if (adoptionDetails.length > 0) {
      // 构建映射关系展示：AI缺口 → 匹配的人工标签/武器
      const mappingLines = adoptionDetails.map(d => {
        const matchType = d.match_condition || "未匹配";
        const humanTags = d.matched_human_tags || "—";
        const status = d.is_adopted ? "✓" : "✗";
        return `${status} ${d.ai_gap} → ${matchType}【${humanTags}】`;
      });
      mappingAnalysis = `采纳率${adoptionScore}%\n${mappingLines.join("\n")}`;
    }

    return {
      rowIndex: params.rowIndex,
      AI_判定结果: normalized, // 保持原来的标签（完全采纳/部分采纳/拒绝）
      AI_采纳率得分: `${adoptionScore}%`, // 显示为采纳率得分
      mapping_analysis: mappingAnalysis.slice(0, 500), // 限制长度
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "调用失败";
    return {
      rowIndex: params.rowIndex,
      AI_判定结果: "调用失败",
      AI_采纳率得分: "—",
      mapping_analysis: "",
      _error: msg,
    };
  }
}
