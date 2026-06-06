import { MARKETING_WEAPON_CATALOG } from "./marketing-weapon-catalog";

/**
 * 与 docs/knowledge/营销武器与核心指标.md 对照表一致的标准武器名。
 * 供客户端 stub / 归一化使用（不依赖 fs）。
 */
export const STANDARD_MARKETING_WEAPON_NAMES: readonly string[] =
  MARKETING_WEAPON_CATALOG.map((e) => e.武器);

/** 按长度降序，便于最长匹配 */
export function getSortedStandardWeaponNames(): string[] {
  return [...STANDARD_MARKETING_WEAPON_NAMES].sort((a, b) => b.length - a.length);
}

export { MARKETING_WEAPON_CATALOG, formatMarketingWeaponCode, getWeaponCodeByName, getWeaponNameByCode } from "./marketing-weapon-catalog";
