import { readdirSync, readFileSync } from "fs";
import { join } from "path";

const goldenDir = join(process.cwd(), "golden");

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function main() {
  let files: string[];
  try {
    files = readdirSync(goldenDir).filter((f) => f.endsWith(".json"));
  } catch {
    console.log("validate-golden: golden/ 目录不存在或无权限，跳过");
    process.exit(0);
  }

  if (files.length === 0) {
    console.log("validate-golden: golden/ 下暂无 .json 用例");
    process.exit(0);
  }

  let failed = 0;
  for (const file of files) {
    const full = join(goldenDir, file);
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(full, "utf-8")) as unknown;
    } catch (e) {
      console.error(`[FAIL] ${file}: JSON 解析失败`, e);
      failed += 1;
      continue;
    }
    if (!isObject(parsed)) {
      console.error(`[FAIL] ${file}: 根节点应为对象`);
      failed += 1;
      continue;
    }
    const missing: string[] = [];
    if (typeof parsed.sttRawText !== "string") missing.push("sttRawText");
    if (typeof parsed.preprocessedText !== "string") missing.push("preprocessedText");
    if (!isObject(parsed.bailianRawChain)) missing.push("bailianRawChain");
    // 失败用例建议含 bailianRawChain.httpStatus / errorBody（version≥2），旧文件不强制
    if (missing.length > 0) {
      console.error(`[FAIL] ${file}: 缺少或类型错误字段: ${missing.join(", ")}`);
      failed += 1;
      continue;
    }
    console.log(`[OK] ${file}`);
  }

  if (failed > 0) {
    process.exit(1);
  }
  console.log(`validate-golden: 全部通过（${files.length} 个文件）`);
}

main();
