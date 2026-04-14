/**
 * 资深全栈 STT 文本预处理器
 * 目标：在不丢失上下文的前提下，最大化提升信息密度，降低 Token 消耗
 */

/** 发言者标签：半角 [发言人 1] 或钉钉等导出的全角 【发言人 1】 */
const SPEAKER_WRAP = String.raw`(?:\[([^\]]+)\]|【([^】]+)】)`;

export function preprocessSTTData(rawText: string): string {
  // 1. 移除无关的“时长”统计行 (半角/全角冒号均可，例如 *时长: 13秒* / *时长：13秒*)
  let processed = rawText.replace(/\*时长[:：]\s*\d+秒\*/g, "");

  // 2. 去掉 Markdown 头部元数据：优先从首个「### […]/### 【…】」起算，避免仅用首个 --- 时误把正文分段线当成文件头
  const headerCut = processed.search(/###\s*(?:\[|【)/);
  if (headerCut !== -1) {
    processed = processed.slice(headerCut);
  } else {
    const plainSpeaker = processed.search(
      new RegExp(String.raw`\n${SPEAKER_WRAP}\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}`)
    );
    if (plainSpeaker !== -1) {
      processed = processed.slice(plainSpeaker + 1);
    } else {
      const atStart = processed.match(
        new RegExp(String.raw`^${SPEAKER_WRAP}\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}`, "m")
      );
      if (atStart?.index !== undefined) {
        processed = processed.slice(atStart.index);
      } else {
        const dash = processed.indexOf("---");
        if (dash !== -1) {
          processed = processed.substring(dash);
        }
      }
    }
  }

  // 3. 块状对话 → 紧凑单行；段落之间为 \n\n---\n\n
  const untilNextBlock = String.raw`([\s\S]*?)(?=\n\s*---\s*\n|\n\s*---\s*$|$)`;
  const dialogueWithHeading = new RegExp(
    String.raw`###\s*${SPEAKER_WRAP}\s+(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})\s+${untilNextBlock}`,
    "g"
  );
  const dialoguePlain = new RegExp(
    String.raw`(?:^|\n)${SPEAKER_WRAP}\s+(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})\s+${untilNextBlock}`,
    "g"
  );

  type Dialogue = { speaker: string; time: string; text: string };
  const extract = (re: RegExp): Dialogue[] => {
    const dialogues: Dialogue[] = [];
    let match: RegExpExecArray | null;
    while ((match = re.exec(processed)) !== null) {
      const speaker = (match[1] ?? match[2] ?? "").trim();
      const time = match[4].trim();
      const text = match[5].replace(/\s+/g, " ").trim();
      if (text.length > 0) {
        dialogues.push({ speaker, time, text });
      }
    }
    return dialogues;
  };

  let dialogues = extract(dialogueWithHeading);
  if (dialogues.length === 0) {
    dialogues = extract(dialoguePlain);
  }

  // 4. 同源合并与极短无意义词过滤
  const finalDialogues: string[] = [];
  let prevSpeaker = "";

  for (const item of dialogues) {
    const isJunk = /^(呃|啊|嗯|那个|这个)$/.test(item.text);
    if (isJunk) continue;

    if (item.speaker === prevSpeaker && finalDialogues.length > 0) {
      finalDialogues[finalDialogues.length - 1] += ` ${item.text}`;
    } else {
      finalDialogues.push(`[${item.time}] ${item.speaker}: ${item.text}`);
      prevSpeaker = item.speaker;
    }
  }

  return finalDialogues.join("\n");
}
