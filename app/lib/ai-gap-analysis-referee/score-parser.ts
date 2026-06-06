/** 从模型长文本中提取：👉 最终得分：[分数] 分 */
export function extractFinalScore(text: string): string {
  if (!text.trim()) return "";

  const normalized = text
    .replace(/\*\*/g, "")
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[：]/g, ":");

  const searchBlocks = [
    normalized.split("第四步").pop() ?? normalized,
    normalized,
  ];

  const patterns = [
    /👉\s*最终得分\s*[:：=]?\s*(\d+(?:\.\d+)?)\s*分/g,
    /最终得分\s*[:：=]\s*(\d+(?:\.\d+)?)\s*分/g,
    /👉\s*最终得分\s*[:：=]?\s*(\d+(?:\.\d+)?)/g,
    /最终得分\s*[:：=]\s*(\d+(?:\.\d+)?)/g,
    /得分\s*[:：=]\s*(\d+(?:\.\d+)?)\s*分/g,
  ];

  for (const block of searchBlocks) {
    for (const pattern of patterns) {
      const matches = [...block.matchAll(pattern)];
      if (matches.length > 0) {
        return matches[matches.length - 1][1];
      }
    }
  }

  return "";
}

const GAP_DIAGNOSIS_FIELD_ORDER = [
  "对齐结论:",
  "AI最大缺口:",
  "人工最大缺口:",
  "人工核心原话:",
] as const;

function isGapDiagnosisFieldLine(line: string): boolean {
  return GAP_DIAGNOSIS_FIELD_ORDER.some((prefix) => line.startsWith(prefix));
}

function hasRequiredGapFields(block: string): boolean {
  return (
    /对齐结论:/.test(block) &&
    /AI最大缺口:/.test(block) &&
    /人工最大缺口:/.test(block)
  );
}

/** 从模型长文本中提取最大量级缺口诊断（优先 4 行块，兼容旧版竖线单行） */
export function extractGapDiagnosis(text: string): string {
  if (!text.trim()) return "";

  const normalized = text.replace(/\*\*/g, "").replace(/[：]/g, ":");
  const lines = normalized.split("\n").map((l) => l.trim()).filter(Boolean);

  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith("对齐结论:")) continue;
    const block: string[] = [];
    let j = i;
    for (const prefix of GAP_DIAGNOSIS_FIELD_ORDER) {
      if (j >= lines.length || !lines[j].startsWith(prefix)) break;
      block.push(lines[j]);
      j++;
    }
    if (block.length >= 3 && hasRequiredGapFields(block.join("\n"))) {
      return block.join("\n");
    }
  }

  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.startsWith("AI最大缺口:")) continue;
    if (hasRequiredGapFields(line)) {
      return line;
    }
  }

  for (let i = lines.length - 1; i >= 0; i--) {
    if (!isGapDiagnosisFieldLine(lines[i])) continue;
    const chunk = lines.slice(i, i + 4).filter(isGapDiagnosisFieldLine);
    if (chunk.length >= 3 && hasRequiredGapFields(chunk.join("\n"))) {
      return chunk.join("\n");
    }
  }

  return "";
}
