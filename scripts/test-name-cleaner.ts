import assert from "node:assert/strict";
import { cleanModelOutputJsonString } from "@/app/lib/name-cleaner";

const employeeRoster = ["喜梅", "蒙蒙", "史佳", "王超"];

const rawModelJson = JSON.stringify({
  role_mapping: {
    西梅: "营销负责人",
    梦梦: "运营经理",
    石家总: "门店负责人",
    大家: "全员参与",
  },
  todos: [
    { task: "跟进活动预算", assignee: "西梅" },
    { task: "复盘到店转化", assignee: "梦梦" },
    { task: "门店巡检整改", assignee: "石家总" },
    { task: "同步全员排班", assignee: "大家" },
    { task: "未知指派示例", assignee: "Unknown" },
  ],
});

const cleanedResult = cleanModelOutputJsonString(rawModelJson, { employeeNames: employeeRoster });
assert.equal(cleanedResult.success, true, "清洗应该成功");

if (cleanedResult.success) {
  assert.ok(cleanedResult.data.role_mapping, "role_mapping 应存在");
  const roleMapping = cleanedResult.data.role_mapping as Record<string, string>;
  const todos = cleanedResult.data.todos as Array<{ assignee: string }>;

  assert.equal(roleMapping["喜梅"], "营销负责人");
  assert.equal(roleMapping["蒙蒙"], "运营经理");
  assert.equal(roleMapping["史佳"], "门店负责人");
  assert.equal(roleMapping["大家"], "全员参与");

  assert.equal(todos[0].assignee, "喜梅");
  assert.equal(todos[1].assignee, "蒙蒙");
  assert.equal(todos[2].assignee, "史佳");
  assert.equal(todos[3].assignee, "大家");
  assert.equal(todos[4].assignee, "Unknown");
}

const invalidResult = cleanModelOutputJsonString("{not-json}", { employeeNames: employeeRoster });
assert.equal(invalidResult.success, false, "非法 JSON 应该失败");

console.log("name-cleaner 测试通过");
