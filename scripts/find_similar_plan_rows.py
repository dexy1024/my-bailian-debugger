#!/usr/bin/env python3
"""
查出「下步工作计划ai」与「下步工作计划（人工）」文本相似度与阈值比较的 Excel 行。

相似度使用 difflib.SequenceMatcher（0~1，1 表示完全相同）。
默认：相似度 < 50%（差异较大）、两列均非空、人工计划字数 > 50。

依赖: pip install pandas openpyxl

用法:
  python3 scripts/find_similar_plan_rows.py
  python3 scripts/find_similar_plan_rows.py --threshold 0.5
  python3 scripts/find_similar_plan_rows.py --above --threshold 0.8
"""

from __future__ import annotations

import argparse
import sys
from difflib import SequenceMatcher
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_INPUT = (
    ROOT
    / "outer_folder"
    / "data0520-with-judge_input-to执方-for缺口分析_new.xlsx"
)

AI_PLAN_CANDIDATES = ["下步工作计划ai"]
MANUAL_PLAN_CANDIDATES = [
    "下步行动计划(工人)",
    "下步工作计划(人工)",
    "下步工作计划（人工）",
]


def norm_header_key(s: str) -> str:
    return (
        s.strip()
        .replace(" ", "")
        .replace("（", "(")
        .replace("）", ")")
        .lower()
    )


def pick_header(headers: list[str], candidates: list[str]) -> str | None:
    norm_map = {norm_header_key(h): h for h in headers}
    for candidate in candidates:
        hit = norm_map.get(norm_header_key(candidate))
        if hit is not None:
            return hit
    return None


def cell_text(value: object) -> str:
    if value is None or (isinstance(value, float) and pd.isna(value)):
        return ""
    return str(value).strip()


def similarity(a: str, b: str) -> float:
    if not a and not b:
        return 1.0
    if not a or not b:
        return 0.0
    return SequenceMatcher(None, a, b).ratio()


def main() -> None:
    parser = argparse.ArgumentParser(
        description="按相似度筛选 AI 与人工下步工作计划差异较大的 Excel 行"
    )
    parser.add_argument(
        "--input",
        type=Path,
        default=DEFAULT_INPUT,
        help="输入 xlsx",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=None,
        help="输出 xlsx（默认根据 --above/--threshold 自动生成文件名）",
    )
    parser.add_argument(
        "--sheet",
        default=0,
        help="工作表名称或索引（默认: 0）",
    )
    parser.add_argument(
        "--threshold",
        type=float,
        default=0.5,
        help="相似度阈值，0~1（默认: 0.5 即 50%%）",
    )
    parser.add_argument(
        "--above",
        action="store_true",
        help="筛选相似度 >= 阈值（默认: 筛选相似度 < 阈值）",
    )
    parser.add_argument(
        "--require-both-nonempty",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="是否要求两列均非空（默认: 是）",
    )
    parser.add_argument(
        "--min-manual-chars",
        type=int,
        default=50,
        help="人工下步工作计划最少字数（默认: 50，即大于 50 字才保留）",
    )
    args = parser.parse_args()

    if not 0 <= args.threshold <= 1:
        print("错误：--threshold 须在 0~1 之间", file=sys.stderr)
        sys.exit(1)
    if args.min_manual_chars < 0:
        print("错误：--min-manual-chars 不能为负数", file=sys.stderr)
        sys.exit(1)

    input_path: Path = args.input.resolve()
    if not input_path.is_file():
        print(f"错误：输入文件不存在: {input_path}", file=sys.stderr)
        sys.exit(1)

    df = pd.read_excel(input_path, sheet_name=args.sheet)
    headers = list(df.columns.astype(str))

    ai_col = pick_header(headers, AI_PLAN_CANDIDATES)
    manual_col = pick_header(headers, MANUAL_PLAN_CANDIDATES)
    if ai_col is None or manual_col is None:
        print("错误：找不到计划列", file=sys.stderr)
        print(f"  需要 AI 列候选: {AI_PLAN_CANDIDATES}", file=sys.stderr)
        print(f"  需要人工列候选: {MANUAL_PLAN_CANDIDATES}", file=sys.stderr)
        print(f"  当前表头: {headers}", file=sys.stderr)
        sys.exit(1)

    ai_texts = df[ai_col].map(cell_text)
    manual_texts = df[manual_col].map(cell_text)
    ratios = [similarity(a, m) for a, m in zip(ai_texts, manual_texts)]
    manual_char_counts = manual_texts.str.len()
    df = df.copy()
    df["plan_similarity"] = ratios
    df["manual_plan_char_count"] = manual_char_counts

    series = pd.Series(ratios)
    if args.above:
        mask = series >= args.threshold
    else:
        mask = series < args.threshold
    if args.require_both_nonempty:
        mask &= ai_texts.astype(bool) & manual_texts.astype(bool)
    mask &= manual_char_counts > args.min_manual_chars

    ascending = not args.above
    matched = df.loc[mask].sort_values(
        "plan_similarity", ascending=ascending, kind="stable"
    )

    output_path: Path
    if args.output is not None:
        output_path = args.output.resolve()
    else:
        pct = int(args.threshold * 100)
        cmp_tag = "ge" if args.above else "lt"
        output_path = (
            input_path.parent
            / f"{input_path.stem}-plan-similarity-{cmp_tag}{pct}"
            f"-manual-gt{args.min_manual_chars}.xlsx"
        )

    output_path.parent.mkdir(parents=True, exist_ok=True)
    matched.to_excel(output_path, index=False, engine="openpyxl")

    id_cols = [
        c
        for c in ("case_id", "门店号", "门店名称", "gzcode", "专柜名称")
        if c in df.columns
    ]
    cmp_desc = ">=" if args.above else "<"
    print(f"已读取: {input_path}（共 {len(df)} 行）")
    print(f"列映射: AI={ai_col!r}, 人工={manual_col!r}")
    filters = [f"相似度 {cmp_desc} {args.threshold:.0%}"]
    if args.require_both_nonempty:
        filters.append("两列均非空")
    filters.append(f"人工计划字数 > {args.min_manual_chars}")
    print(f"{'，'.join(filters)} 的记录: {len(matched)} 行")
    print(f"已写出: {output_path}")

    if len(matched) == 0:
        return

    order_hint = "升序（差异最大在前）" if ascending else "降序"
    print(f"\n前 20 条（按相似度{order_hint}）:")
    preview_cols = id_cols + [
        ai_col,
        manual_col,
        "manual_plan_char_count",
        "plan_similarity",
    ]
    preview = matched[preview_cols].head(20)
    for idx, row in preview.iterrows():
        label = " | ".join(
            f"{c}={row[c]}" for c in id_cols if pd.notna(row.get(c))
        )
        print(f"  行{idx + 2} similarity={row['plan_similarity']:.3f} {label}")


if __name__ == "__main__":
    main()
