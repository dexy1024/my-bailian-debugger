import { pinyin } from "pinyin-pro";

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

export type NameCleanerStats = {
  roleMappingRenamedCount: number;
  assigneeRenamedCount: number;
};

type NameCleanerOptions = {
  employeeNames: string[];
  genericWords?: string[];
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

function normalizeGenericWord(input: string): string {
  return stripNameSuffix(input).toLowerCase();
}

function toPinyinKey(input: string): string {
  const cleaned = stripNameSuffix(input);
  if (!cleaned) return "";

  const parts = pinyin(cleaned, { toneType: "none", type: "array" });
  return parts.join("").replace(/[^a-z]/gi, "").toLowerCase();
}

export function initPinyinToNameMap(employeeNames: string[]): Map<string, string> {
  const map = new Map<string, string>();

  for (const originalName of employeeNames) {
    const canonicalName = stripNameSuffix(originalName);
    if (!canonicalName) continue;

    const key = toPinyinKey(canonicalName);
    if (!key) continue;

    // 冲突时保留首个录入姓名，避免运行时震荡。
    if (!map.has(key)) {
      map.set(key, canonicalName);
    }
  }
  return map;
}

function parseEmployeeRosterEnvValue(rawValue: string): string[] {
  const trimmed = rawValue.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.filter((v): v is string => typeof v === "string").map((v) => v.trim());
      }
    } catch {
      // ignore and fallback to csv parsing
    }
  }

  return trimmed
    .split(/[,\n，]/)
    .map((v) => v.trim())
    .filter(Boolean);
}

export function loadEmployeeRosterFromEnv(): string[] {
  const envValue = process.env.EMPLOYEE_ROSTER ?? process.env.EMPLOYEE_ROSTER_JSON ?? "";
  return parseEmployeeRosterEnvValue(envValue);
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

  const pinyinToNameMap = initPinyinToNameMap(options.employeeNames);
  const stats: NameCleanerStats = { roleMappingRenamedCount: 0, assigneeRenamedCount: 0 };

  const roleMapping = cloned.role_mapping;
  if (isObjectRecord(roleMapping)) {
    const nextRoleMapping: Record<string, unknown> = {};
    for (const [rawName, roleText] of Object.entries(roleMapping)) {
      const canonicalName = resolveCanonicalName(rawName, pinyinToNameMap, genericWords);
      if (canonicalName !== rawName) {
        stats.roleMappingRenamedCount += 1;
      }
      if (!(canonicalName in nextRoleMapping)) {
        nextRoleMapping[canonicalName] = roleText;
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
      const assignee = todo.assignee;
      if (typeof assignee !== "string") return todo;

      const canonicalAssignee = resolveCanonicalName(assignee, pinyinToNameMap, genericWords);
      if (canonicalAssignee !== assignee) {
        stats.assigneeRenamedCount += 1;
      }

      return { ...todo, assignee: canonicalAssignee };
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
