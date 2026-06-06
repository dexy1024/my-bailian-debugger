import type { PlanWeaponMappingItem } from "./types";
import { parsePlanWeaponMappingsJson } from "./plan-weapon-mappings-json";

export function formatPlanWeaponMappingsForDisplay(items: PlanWeaponMappingItem[]): string {
  if (!items.length) return "";
  return items
    .map((m) => {
      const weapons = m.weapons.length ? m.weapons.join("、") : "（未识别）";
      const summary = m.actionSummary.trim() || m.actionQuote.trim().slice(0, 40);
      return `行动${m.actionIndex}: ${summary} → ${weapons}`;
    })
    .join("\n");
}

export function formatPlanWeaponMappingsForExport(items: PlanWeaponMappingItem[]): string {
  return formatPlanWeaponMappingsForDisplay(items);
}

export function formatPlanWeaponMappingsJsonForExport(json?: string): string {
  return formatPlanWeaponMappingsForExport(parsePlanWeaponMappingsJson(json));
}
