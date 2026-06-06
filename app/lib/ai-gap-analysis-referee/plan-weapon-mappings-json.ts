import type { PlanWeaponMappingItem } from "./types";

export function parsePlanWeaponMappingsJson(raw?: string): PlanWeaponMappingItem[] {
  if (!raw?.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is PlanWeaponMappingItem =>
          item != null &&
          typeof item === "object" &&
          typeof (item as PlanWeaponMappingItem).actionIndex === "number"
      )
      .map((item) => {
        const raw = item as PlanWeaponMappingItem & Record<string, unknown>;
        const goalsRaw = raw.goals;
        let goals = Array.isArray(goalsRaw) ? goalsRaw : undefined;
        if (!goals && typeof raw.goals_json === "string") {
          try {
            const g = JSON.parse(raw.goals_json);
            if (Array.isArray(g)) goals = g;
          } catch {
            /* ignore */
          }
        }
        return {
          ...item,
          goals,
          startDate:
            typeof raw.startDate === "string"
              ? raw.startDate
              : typeof raw.start_date === "string"
                ? raw.start_date
                : undefined,
          endDate:
            typeof raw.endDate === "string"
              ? raw.endDate
              : typeof raw.end_date === "string"
                ? raw.end_date
                : undefined,
          dateSource:
            raw.dateSource === "action_explicit" || raw.dateSource === "month_default"
              ? raw.dateSource
              : undefined,
        };
      });
  } catch {
    return [];
  }
}

export function stringifyPlanWeaponMappings(items: PlanWeaponMappingItem[]): string {
  return JSON.stringify(items);
}
