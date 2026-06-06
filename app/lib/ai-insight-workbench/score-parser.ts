/** 从模型长文本中提取：👉 最终得分：[分数] 分 */
export function extractFinalScore(text: string): string {
  if (!text.trim()) return "";

  const normalized = text
    .replace(/\*\*/g, "")
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[：]/g, ":");

  const searchBlocks = [
    normalized.split("第五步").pop() ?? normalized.split("🏆").pop() ?? normalized,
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
