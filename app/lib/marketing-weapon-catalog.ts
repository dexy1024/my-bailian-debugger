/**
 * 营销武器目录（与 docs/knowledge/营销武器与核心指标.md 对照表同步）
 * code 为唯一标识；武器名为对外展示与 LLM 输出用。
 */
export type MarketingWeaponCatalogEntry = {
  序号: number;
  code: string;
  武器: string;
};

export const MARKETING_WEAPON_CATALOG: readonly MarketingWeaponCatalogEntry[] = [
  { 序号: 1, code: "MW001", 武器: "品类互粉" },
  { 序号: 2, code: "MW002", 武器: "邻里莲荷" },
  { 序号: 3, code: "MW003", 武器: "一日店长" },
  { 序号: 4, code: "MW004", 武器: "VIC沙龙/品鉴会" },
  { 序号: 5, code: "MW005", 武器: "电话邀约" },
  { 序号: 6, code: "MW006", 武器: "代客打车" },
  { 序号: 7, code: "MW007", 武器: "宝贝锦囊" },
  { 序号: 8, code: "MW008", 武器: "ITM" },
  { 序号: 9, code: "MW009", 武器: "分佣" },
  { 序号: 10, code: "MW010", 武器: "千元日薪" },
  { 序号: 11, code: "MW011", 武器: "导购引进(挖导购)" },
  { 序号: 12, code: "MW012", 武器: "畅销款补货" },
  { 序号: 13, code: "MW013", 武器: "缓滞款促销/换货" },
  { 序号: 14, code: "MW014", 武器: "新品补货" },
  { 序号: 15, code: "MW015", 武器: "抢货" },
  { 序号: 16, code: "MW016", 武器: "场内资源位（门店DP点、电子屏、水牌、广告位等）" },
  { 序号: 17, code: "MW017", 武器: "快闪/巡展（搭台）" },
  { 序号: 18, code: "MW018", 武器: "喵街资源位（天天双11、超值闪购、直播）" },
  { 序号: 19, code: "MW019", 武器: "全域渠道引流（喵街、小红书、抖音、大众、美团等推广）" },
  { 序号: 20, code: "MW020", 武器: "到柜礼（扭蛋机投放到柜礼，品牌券等，喵街投放七巧板）" },
  { 序号: 21, code: "MW021", 武器: "小票当钱花（车票，地铁票，停车票等购物抵用）" },
  { 序号: 22, code: "MW022", 武器: "货品打折降价" },
] as const;

const CODE_TO_WEAPON = new Map(
  MARKETING_WEAPON_CATALOG.map((e) => [e.code, e.武器] as const)
);
const WEAPON_TO_CODE = new Map(
  MARKETING_WEAPON_CATALOG.map((e) => [e.武器, e.code] as const)
);

/** 由序号生成标准 code（新增武器时用） */
export function formatMarketingWeaponCode(serial: number): string {
  return `MW${String(serial).padStart(3, "0")}`;
}

export function getWeaponNameByCode(code: string): string | undefined {
  return CODE_TO_WEAPON.get(code.trim());
}

export function getWeaponCodeByName(name: string): string | undefined {
  return WEAPON_TO_CODE.get(name.trim());
}
