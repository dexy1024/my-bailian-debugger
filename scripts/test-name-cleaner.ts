import assert from "node:assert/strict";
import { cleanModelOutputJsonString, type EmployeeInfo } from "@/app/lib/name-cleaner";

const employeeRoster: EmployeeInfo[] = [
  { name: "喜梅", title: "品牌管家" },
  { name: "蒙蒙", title: "品牌管家" },
  { name: "史佳", title: "门店化妆品负责人" },
  { name: "王超", title: "营运总监" },
];

const rawModelJson = JSON.stringify({
  role_mapping: {
    西梅: "营销负责人",      // 人名错误 + 职位错误
    梦梦: "运营经理",         // 人名错误 + 职位错误
    石家总: "门店负责人",    // 人名错误（史佳）+ 职位错误
    大家: "全员参与",         // 通用词，保持原样
    美妆团: "美妆营运组",     // 团队名，应从 role_mapping 剔除
    发言人4: "营运总监",      // STT 占位，应剔除
  },
  todos: [
    { task: "跟进活动预算", assignee: "西梅" },
    { task: "复盘到店转化", assignee: "梦梦" },
    { task: "门店巡检整改", assignee: "石家总" },
    { task: "同步全员排班", assignee: "大家" },
    { task: "未知指派示例", assignee: "Unknown" },
    { 
      task_description: "配合石家总与西梅落实美妆抖音线上营销动作",  // task_description 中含人名
      assignee: "美妆营运团队/西梅",
      deadline: "3月内",
      priority: "Medium"
    },
    {
      title: "落地大客对赌权益",
      description: "对接萌萌获取资源，协调西梅推进执行",
      assignee: "各品牌负责人",
    },
    {
      title: "执行大客对赌权益",
      description: "对接蒙蒙获取资源，针对美妆、珠宝、男装等头部品牌推进",
      assignee: ["营运部", "萌萌"],
      deadline: "2026-03-31",
      priority: "High",
    },
  ],
});

const cleanedResult = cleanModelOutputJsonString(rawModelJson, { employees: employeeRoster });
if (cleanedResult.success) {
  console.log("返回数据:", JSON.stringify(cleanedResult.data, null, 2));
}
assert.equal(cleanedResult.success, true, "清洗应该成功");

if (cleanedResult.success) {
  assert.ok(cleanedResult.data.role_mapping, "role_mapping 应存在");
  const roleMapping = cleanedResult.data.role_mapping as Record<string, string>;
  const todos = cleanedResult.data.todos as Array<{ assignee: string | string[]; description?: string }>;

  // 人名校正 + 职位校正
  assert.equal(roleMapping["喜梅"], "品牌管家");           // 西梅→喜梅，职位→品牌管家
  assert.equal(roleMapping["蒙蒙"], "品牌管家");         // 梦梦→蒙蒙，职位→品牌管家
  assert.equal(roleMapping["史佳"], "门店化妆品负责人");  // 石家总→史佳，职位→门店化妆品负责人
  assert.equal(roleMapping["大家"], "全员参与");         // 通用词保持
  assert.equal(roleMapping["美妆团"], undefined, "团队名不应出现在 role_mapping");
  assert.equal(roleMapping["发言人4"], undefined, "发言人占位不应出现在 role_mapping");

  // assignee 人名校正
  assert.equal(todos[0].assignee, "喜梅");
  assert.equal(todos[1].assignee, "蒙蒙");
  assert.equal(todos[2].assignee, "史佳");
  assert.equal(todos[3].assignee, "大家");
  assert.equal(todos[4].assignee, "Unknown");

  // task_description 人名替换（第6条）
  const todo5 = todos[5] as { assignee: string; task_description?: string; priority?: string };
  assert.equal(todo5.task_description, "配合史佳与喜梅落实美妆抖音线上营销动作", "task_description 中的人名应被替换");
  assert.equal(todo5.assignee, "美妆营运团队/喜梅", "assignee 中的西梅也应被替换");
  assert.equal(todo5.priority, "中", "Medium 应规范为中文「中」");
  const todo6 = todos[6];
  assert.equal(todo6.description, "对接蒙蒙获取资源，协调喜梅推进执行", "description 字段中的人名应被替换");
  const todo7 = todos[7] as { assignee: string[]; priority?: string };
  assert.deepEqual(todo7.assignee, ["营运部", "蒙蒙"], "assignee 数组中的人名应被替换");
  assert.equal(todo7.priority, "高", "High 应规范为中文「高」");

  console.log("统计:", cleanedResult.stats);
  assert.equal(cleanedResult.stats.roleMappingRenamedCount, 3, "应校正 3 个人名");
  assert.equal(cleanedResult.stats.roleMappingPositionUpdatedCount, 3, "应校正 3 个职位");
  assert.equal(cleanedResult.stats.roleMappingDroppedCount, 2, "应剔除 2 个非人名 role_mapping 键");
  assert.ok(cleanedResult.stats.descriptionReplacedCount >= 4, "任务文本字段中应至少替换 4 个人名");
}

const invalidResult = cleanModelOutputJsonString("{not-json}", { employees: employeeRoster });
assert.equal(invalidResult.success, false, "非法 JSON 应该失败");

console.log("name-cleaner 测试通过（含职位校正）");
