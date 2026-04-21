import { pinyin } from "pinyin-pro";
import { readFileSync } from "fs";
import { join } from "path";

const NAME_SUFFIX_RE = /(总经理|经理|主管|总)$/g;
const DEFAULT_GENERIC_WORDS = new Set([
  "大家",
  "全体",
  "所有人",
  "我们",
  "你们",
  "他们",
  "她们",
  "unknown",
  "null",
  "none",
  "n/a",
]);

/** 默认从 role_mapping 剔除的键：组织/团队名（非自然人） */
const DEFAULT_EXCLUDE_ROLE_MAPPING_KEYS = new Set(["美妆团"]);

export type EmployeeInfo = {
  name: string;
  title: string;
};

export type NameCleanerStats = {
  roleMappingRenamedCount: number;
  roleMappingPositionUpdatedCount: number;
  roleMappingDroppedCount: number; // role_mapping 中剔除的非人名键（团队/发言人占位等）
  assigneeRenamedCount: number;
  descriptionReplacedCount: number; // 任务文本字段中替换的人名数（task_description/description）
};

type NameCleanerOptions = {
  employees: EmployeeInfo[];
  genericWords?: string[];
  /** 额外从 role_mapping 中剔除的 key（团队/组织名等，非花名册人名） */
  excludeRoleMappingKeys?: string[];
};

type NameCleanerResult<T> = {
  data: T;
  stats: NameCleanerStats;
};

function normalizeRawName(input: string): string {
  return input.replace(/[：:]/g, " ").replace(/\s+/g, " ").trim();
}

export function stripNameSuffix(input: string): string {
  const normalized = normalizeRawName(input);
  return normalized.replace(NAME_SUFFIX_RE, "").trim();
}

function isSttSpeakerRoleKey(key: string): boolean {
  const t = key.trim();
  return /^发言人\s*\d+\s*$/u.test(t);
}

function buildRosterNameSet(employees: EmployeeInfo[]): Set<string> {
  const set = new Set<string>();
  for (const emp of employees) {
    const n = stripNameSuffix(emp.name);
    if (n) set.add(n);
  }
  return set;
}

/**
 * role_mapping 的 key 是否应剔除：团队名、STT 发言人占位等（花名册人名不剔除）
 */
function shouldExcludeRoleMappingKey(
  rawKey: string,
  rosterNames: Set<string>,
  extraExclude: Set<string>
): boolean {
  const t = rawKey.trim();
  if (!t) return true;
  if (rosterNames.has(t) || rosterNames.has(stripNameSuffix(t))) return false;
  if (isSttSpeakerRoleKey(t)) return true;
  if (DEFAULT_EXCLUDE_ROLE_MAPPING_KEYS.has(t)) return true;
  if (extraExclude.has(t)) return true;
  return false;
}

function normalizeGenericWord(input: string): string {
  return stripNameSuffix(input).toLowerCase();
}

function toPinyinKey(input: string): string {
  const cleaned = stripNameSuffix(input);
  if (!cleaned) return "";

  const parts = pinyin(cleaned, { toneType: "none", type: "array" });
  return parts.join("").replace(/[^a-z]/gi, "").toLowerCase();
}

export function initEmployeeMaps(employees: EmployeeInfo[]): {
  pinyinToNameMap: Map<string, string>;
  nameToPositionMap: Map<string, string>;
} {
  const pinyinToNameMap = new Map<string, string>();
  const nameToPositionMap = new Map<string, string>();

  for (const emp of employees) {
    const canonicalName = stripNameSuffix(emp.name);
    if (!canonicalName) continue;

    const key = toPinyinKey(canonicalName);
    if (!key) continue;

    // 拼音到人名的映射（冲突时保留首个）
    if (!pinyinToNameMap.has(key)) {
      pinyinToNameMap.set(key, canonicalName);
    }

    // 人名到职位的映射
    nameToPositionMap.set(canonicalName, emp.title);
  }

  return { pinyinToNameMap, nameToPositionMap };
}

function parseEmployeeRosterEnvValue(rawValue: string): EmployeeInfo[] {
  const trimmed = rawValue.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        // 支持新格式 [{"name":"马琳","title":"品牌管家"}]
        if (parsed.length > 0 && typeof parsed[0] === "object" && parsed[0] !== null && "name" in parsed[0]) {
          return parsed
            .filter((v): v is { name: string; title?: string } => {
              return typeof v === "object" && v !== null && "name" in v && typeof (v as { name: unknown }).name === "string";
            })
            .map((v) => ({ name: v.name.trim(), title: (v.title ?? "").trim() }));
        }
        // 兼容旧格式 ["马琳","蒙蒙"]，职位为空
        return parsed
          .filter((v): v is string => typeof v === "string")
          .map((v) => ({ name: v.trim(), title: "" }));
      }
    } catch {
      // ignore and fallback to csv parsing
    }
  }

  // 逗号分隔的简单格式，职位为空
  return trimmed
    .split(/[,\n，]/)
    .map((v) => v.trim())
    .filter(Boolean)
    .map((name) => ({ name, title: "" }));
}

function loadEmployeeRosterFromFile(): EmployeeInfo[] {
  try {
    // 从项目根目录读取 employees.json
    const filePath = join(process.cwd(), "employees.json");
    const content = readFileSync(filePath, "utf-8");
    const parsed = JSON.parse(content) as unknown;

    if (!Array.isArray(parsed)) {
      console.warn("employees.json 格式错误：应为数组");
      return [];
    }

    // 支持新格式 [{"name":"马琳","title":"品牌管家"}]
    if (parsed.length > 0 && typeof parsed[0] === "object" && parsed[0] !== null && "name" in parsed[0]) {
      return parsed
        .filter((v): v is { name: string; title?: string } => {
          return typeof v === "object" && v !== null && "name" in v && typeof (v as { name: unknown }).name === "string";
        })
        .map((v) => ({ name: v.name.trim(), title: (v.title ?? "").trim() }));
    }

    // 兼容旧格式 ["马琳","蒙蒙"]
    return parsed
      .filter((v): v is string => typeof v === "string")
      .map((v) => ({ name: v.trim(), title: "" }));
  } catch (error) {
    console.warn("读取 employees.json 失败:", error instanceof Error ? error.message : "未知错误");
    return [];
  }
}

/** 
 * 加载员工名册，优先从 employees.json 文件读取
 * 文件读取失败时，可降级到环境变量（兼容旧配置）
 */
export function loadEmployeeRoster(): EmployeeInfo[] {
  const fromFile = loadEmployeeRosterFromFile();
  if (fromFile.length > 0) {
    return fromFile;
  }

  // 降级：从环境变量读取（兼容旧配置）
  const envValue = process.env.EMPLOYEE_ROSTER ?? process.env.EMPLOYEE_ROSTER_JSON ?? "";
  if (envValue) {
    return parseEmployeeRosterEnvValue(envValue);
  }

  return [];
}

function resolveCanonicalName(
  rawName: string,
  pinyinToNameMap: Map<string, string>,
  genericWords: Set<string>
): string {
  const normalized = normalizeGenericWord(rawName);
  if (!normalized || genericWords.has(normalized)) return rawName;

  const key = toPinyinKey(rawName);
  if (!key) return rawName;

  return pinyinToNameMap.get(key) ?? rawName;
}

/**
 * 在文本中查找并替换错别字人名
 * 策略：遍历所有2-4字的中文子串，计算拼音，匹配则替换
 */
function replaceNamesInText(
  text: string,
  pinyinToNameMap: Map<string, string>,
  genericWords: Set<string>
): { cleanedText: string; replacedCount: number } {
  let cleanedText = text;
  let replacedCount = 0;

  // 构建反向映射：标准姓名 -> 拼音键（用于避免误替换）
  const standardNameSet = new Set(pinyinToNameMap.values());

  // 收集所有可能的替换（原始词 -> 标准姓名）
  const replacements = new Map<string, string>();

  // 遍历文本，提取所有2-4字的中文子串（从每个位置开始）
  for (let i = 0; i < text.length; i++) {
    // 检查当前字符是否是中文
    if (!/[\u4e00-\u9fa5]/.test(text[i])) continue;

    // 尝试提取2-4字的子串
    for (let len = 2; len <= 4 && i + len <= text.length; len++) {
      const word = text.slice(i, i + len);

      // 跳过已标准的人名
      if (standardNameSet.has(word)) continue;

      // 计算拼音键（去掉可能的职位后缀）
      const key = toPinyinKey(word);
      if (!key) continue;

      // 查找匹配的标准姓名
      const canonicalName = pinyinToNameMap.get(key);
      if (canonicalName && canonicalName !== word) {
        // 记录替换（优先保留较长的匹配，或者后来的覆盖先来的）
        replacements.set(word, canonicalName);
      }
    }
  }

  // 按词长度降序执行替换（先替换长的，避免短词干扰）
  const sortedWords = Array.from(replacements.keys()).sort((a, b) => b.length - a.length);

  for (const word of sortedWords) {
    const canonicalName = replacements.get(word)!;
    const regex = new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g");
    cleanedText = cleanedText.replace(regex, canonicalName);
    replacedCount += 1;
  }

  return { cleanedText, replacedCount };
}

/** 英文优先级档位转为中文；已是高/中/低或未知文案则原样返回 */
function normalizePriorityToChinese(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  if (trimmed === "高" || trimmed === "中" || trimmed === "低") return trimmed;

  const key = trimmed.toLowerCase();
  const map: Record<string, string> = {
    high: "高",
    medium: "中",
    low: "低",
  };
  return map[key] ?? trimmed;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function cleanModelOutputObject<T extends Record<string, unknown>>(
  payload: T,
  options: NameCleanerOptions
): NameCleanerResult<T> {
  const cloned = structuredClone(payload) as T;
  const genericWords = new Set(DEFAULT_GENERIC_WORDS);
  for (const word of options.genericWords ?? []) {
    genericWords.add(normalizeGenericWord(word));
  }

  const { pinyinToNameMap, nameToPositionMap } = initEmployeeMaps(options.employees);
  const rosterNames = buildRosterNameSet(options.employees);
  const extraRoleKeyExclude = new Set((options.excludeRoleMappingKeys ?? []).map((k) => k.trim()).filter(Boolean));

  const stats: NameCleanerStats = {
    roleMappingRenamedCount: 0,
    roleMappingPositionUpdatedCount: 0,
    roleMappingDroppedCount: 0,
    assigneeRenamedCount: 0,
    descriptionReplacedCount: 0,
  };

  const roleMapping = cloned.role_mapping;
  if (isObjectRecord(roleMapping)) {
    const nextRoleMapping: Record<string, unknown> = {};
    for (const [rawName, roleText] of Object.entries(roleMapping)) {
      if (shouldExcludeRoleMappingKey(rawName, rosterNames, extraRoleKeyExclude)) {
        stats.roleMappingDroppedCount += 1;
        continue;
      }

      const canonicalName = resolveCanonicalName(rawName, pinyinToNameMap, genericWords);
      if (canonicalName !== rawName) {
        stats.roleMappingRenamedCount += 1;
      }

      // 职位校正：根据标准人名查内部职位映射
      const standardPosition = nameToPositionMap.get(canonicalName);
      const finalRoleText = standardPosition && standardPosition.length > 0 ? standardPosition : roleText;
      if (standardPosition && standardPosition !== roleText) {
        stats.roleMappingPositionUpdatedCount += 1;
      }

      if (!(canonicalName in nextRoleMapping)) {
        nextRoleMapping[canonicalName] = finalRoleText;
      } else {
        // 同音碰撞时保留首个并忽略后续，防止覆盖角色定义。
        nextRoleMapping[rawName] = roleText;
      }
    }
    (cloned as Record<string, unknown>).role_mapping = nextRoleMapping;
  }

  const todos = cloned.todos;
  if (Array.isArray(todos)) {
    (cloned as Record<string, unknown>).todos = todos.map((todo) => {
      if (!isObjectRecord(todo)) return todo;

      let cleanedTodo = { ...todo };

      // 处理 assignee（支持 string 与 string[] 两种结构）
      const assignee = todo.assignee;
      if (typeof assignee === "string") {
        // 先尝试整体匹配（完整人名）
        let cleanedAssignee = resolveCanonicalName(assignee, pinyinToNameMap, genericWords);
        let renamedCount = cleanedAssignee !== assignee ? 1 : 0;

        // 再对文本进行人名替换（处理"美妆营运团队/西梅"这类包含人名的文本）
        const { cleanedText, replacedCount } = replaceNamesInText(cleanedAssignee, pinyinToNameMap, genericWords);
        if (replacedCount > 0) {
          cleanedAssignee = cleanedText;
          renamedCount += replacedCount;
        }

        if (renamedCount > 0) {
          stats.assigneeRenamedCount += renamedCount;
        }
        cleanedTodo.assignee = cleanedAssignee;
      }
      if (Array.isArray(assignee)) {
        const nextAssignee = assignee.map((entry) => {
          if (typeof entry !== "string") return entry;
          let cleanedEntry = resolveCanonicalName(entry, pinyinToNameMap, genericWords);
          let renamedCount = cleanedEntry !== entry ? 1 : 0;
          const { cleanedText, replacedCount } = replaceNamesInText(cleanedEntry, pinyinToNameMap, genericWords);
          if (replacedCount > 0) {
            cleanedEntry = cleanedText;
            renamedCount += replacedCount;
          }
          if (renamedCount > 0) {
            stats.assigneeRenamedCount += renamedCount;
          }
          return cleanedEntry;
        });
        cleanedTodo.assignee = nextAssignee;
      }

      // 处理任务文本字段中的人名（兼容不同模型输出字段）
      const textFields: Array<"task_description" | "description"> = ["task_description", "description"];
      for (const field of textFields) {
        const textValue = todo[field];
        if (typeof textValue !== "string") continue;
        const { cleanedText, replacedCount } = replaceNamesInText(textValue, pinyinToNameMap, genericWords);
        if (replacedCount > 0) {
          cleanedTodo[field] = cleanedText;
          stats.descriptionReplacedCount += replacedCount;
        }
      }

      if (typeof cleanedTodo.priority === "string") {
        cleanedTodo.priority = normalizePriorityToChinese(cleanedTodo.priority);
      }

      return cleanedTodo;
    });
  }

  return { data: cloned, stats };
}

export function cleanModelOutputJsonString(
  jsonString: string,
  options: NameCleanerOptions
): { success: true; data: Record<string, unknown>; stats: NameCleanerStats } | { success: false; error: string } {
  try {
    const parsed = JSON.parse(jsonString) as unknown;
    if (!isObjectRecord(parsed)) {
      return { success: false, error: "模型返回不是 JSON 对象" };
    }

    const cleaned = cleanModelOutputObject(parsed, options);
    return { success: true, data: cleaned.data, stats: cleaned.stats };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? `JSON 解析失败: ${error.message}` : "JSON 解析失败",
    };
  }
}
