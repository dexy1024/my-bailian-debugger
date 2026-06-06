"use client";

import { Fragment, type ReactNode } from "react";

const HIT_BADGE =
  "mx-0.5 inline-flex shrink-0 rounded px-1.5 py-0.5 text-xs font-bold tracking-wide bg-emerald-500/30 text-emerald-200 ring-1 ring-emerald-400/55";
const MISS_BADGE =
  "mx-0.5 inline-flex shrink-0 rounded px-1.5 py-0.5 text-xs font-bold tracking-wide bg-amber-500/35 text-amber-100 ring-1 ring-amber-400/55";

const STEP3_LINE_HIT =
  "rounded border-l-2 border-emerald-400/60 bg-emerald-950/20 pl-2.5 py-0.5";
const STEP3_LINE_MISS =
  "rounded border-l-2 border-amber-400/60 bg-amber-950/25 pl-2.5 py-0.5";

/** 第三步状态词：先匹配「不命中」，再匹配「命中」（兼容旧版「未命中」） */
const STEP3_STATUS_PATTERN = /(不命中|未命中|命中)/g;

function stripMarkdown(text: string): string {
  return text.replace(/\*\*/g, "");
}

function isStep3Header(line: string): boolean {
  const bare = stripMarkdown(line);
  return /第三步/.test(bare) && (/语义|命中匹配|业务逻辑匹配/.test(bare) || /🔍/.test(bare));
}

function isStep4Header(line: string): boolean {
  const bare = stripMarkdown(line);
  return /第四步/.test(bare) || (/🏆/.test(bare) && /第四步|最终打分/.test(bare));
}

function isMissStatus(bare: string): boolean {
  return /不命中|未命中|未匹配|Missed/i.test(bare) || /匹配类型\s*[:：]\s*(?:不命中|未命中)/.test(bare);
}

function isHitStatus(bare: string): boolean {
  if (isMissStatus(bare)) return false;
  if (/(?:\(命中\)|（命中）)/.test(bare)) return true;
  if (/同义匹配|因果映射|强关联映射|同义\/包含匹配|匹配类型|映射类型/.test(bare)) return true;
  return /命中/.test(bare);
}

/** 第三步逐行判定匹配状态 */
function getStep3LineStatus(line: string): "hit" | "miss" | null {
  const bare = stripMarkdown(line).trim();
  if (!bare || !/\[[^\]_]+_[^\]]+\]/.test(bare)) return null;
  if (isMissStatus(bare)) return "miss";
  if (isHitStatus(bare)) return "hit";
  return null;
}

function renderStatusWords(line: string): ReactNode {
  const parts = line.split(STEP3_STATUS_PATTERN);
  if (parts.length === 1) return line;

  return parts.map((part, i) => {
    if (part === "不命中" || part === "未命中") {
      return (
        <span key={i} className={MISS_BADGE}>
          {part === "未命中" ? "不命中" : part}
        </span>
      );
    }
    if (part === "命中") {
      return (
        <span key={i} className={HIT_BADGE}>
          命中
        </span>
      );
    }
    return <Fragment key={i}>{part}</Fragment>;
  });
}

function renderStep3Header(line: string, key: number): ReactNode {
  return (
    <div key={key} className="space-y-1.5">
      <div className="font-medium text-slate-200">{line}</div>
      <div className="mb-1 flex flex-wrap items-center gap-2 text-[10px]">
        <span className={HIT_BADGE}>命中</span>
        <span className={MISS_BADGE}>不命中</span>
        <span className="text-slate-500">第三步匹配状态（二选一）</span>
      </div>
    </div>
  );
}

function renderStep3Line(line: string, key: number): ReactNode {
  const status = getStep3LineStatus(line);
  if (!status) {
    return (
      <div key={key} className="whitespace-pre-wrap break-words">
        {line}
      </div>
    );
  }

  const rowClass = status === "hit" ? STEP3_LINE_HIT : STEP3_LINE_MISS;
  return (
    <div key={key} className={`whitespace-pre-wrap break-words ${rowClass}`}>
      {renderStatusWords(line)}
    </div>
  );
}

/** 仅在第三步区块内高亮「命中 / 不命中」，其他步骤保持原文 */
export function renderProcessDetailsHighlighted(text: string): ReactNode {
  if (!text) return null;

  const lines = text.split("\n");
  const nodes: ReactNode[] = [];
  let inStep3 = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (isStep3Header(line)) {
      inStep3 = true;
      nodes.push(renderStep3Header(line, i));
      continue;
    }

    if (inStep3 && isStep4Header(line)) {
      inStep3 = false;
      nodes.push(
        <div key={i} className="whitespace-pre-wrap break-words">
          {line}
        </div>
      );
      continue;
    }

    if (inStep3) {
      nodes.push(renderStep3Line(line, i));
      continue;
    }

    nodes.push(
      <div key={i} className="whitespace-pre-wrap break-words">
        {line}
      </div>
    );
  }

  return nodes;
}

type ProcessDetailsHighlightedProps = {
  processDetails: string;
  className?: string;
};

export function ProcessDetailsHighlighted({
  processDetails,
  className = "space-y-0.5 break-words text-slate-300",
}: ProcessDetailsHighlightedProps) {
  return <div className={className}>{renderProcessDetailsHighlighted(processDetails)}</div>;
}
