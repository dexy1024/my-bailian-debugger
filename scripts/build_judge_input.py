#!/usr/bin/env python3
"""
从 Excel 读取指定列，拼接 judge_input / plan_judge_input，并导出原表全部列 + 新列。

依赖: pip install pandas openpyxl

用法:
  python3 scripts/build_judge_input.py
  python3 scripts/build_judge_input.py --input data0520.xlsx --output data0520-with-judge_input.xlsx
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_INPUT = ROOT / "data0520.xlsx"

HEADER_CANDIDATES: dict[str, list[str]] = {
    "manual_gap": ["本期执行(人工)", "本期执行（人工）"],
    "manual_plan": [
        "下步行动计划(工人)",
        "下步工作计划(人工)",
        "下步工作计划（人工）",
    ],
    "ai_gap": ["缺口分析ai"],
    "ai_plan": ["下步工作计划ai"],
}

JUDGE_INPUT_TEMPLATE = (
    "- [人工缺口分析]：{manual_gap}\n"
    "- [人工行动计划]：{manual_plan}\n"
    "- [AI_缺口分析]：{ai_gap}"
)

PLAN_JUDGE_INPUT_TEMPLATE = (
    "请根据你设定的引擎规则，对以下输入数据进行严格的打分评估：\n"
    "[人工行动计划]：\n"
    "{manual_plan}\n"
    "[AI_行动计划]：\n"
    "{ai_plan}"
)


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


def resolve_columns(headers: list[str]) -> dict[str, str]:
    resolved: dict[str, str] = {}
    missing: list[str] = []
    for key, candidates in HEADER_CANDIDATES.items():
        col = pick_header(headers, candidates)
        if col is None:
            missing.append(key)
        else:
            resolved[key] = col
    if missing:
        print("错误：无法匹配以下列：", ", ".join(missing), file=sys.stderr)
        print("当前表头：", list(headers), file=sys.stderr)
        sys.exit(1)
    return resolved


def cell_text(value: object) -> str:
    if value is None or (isinstance(value, float) and pd.isna(value)):
        return ""
    return str(value).strip()


def build_judge_input(manual_gap: str, manual_plan: str, ai_gap: str) -> str:
    return JUDGE_INPUT_TEMPLATE.format(
        manual_gap=manual_gap,
        manual_plan=manual_plan,
        ai_gap=ai_gap,
    )


def build_plan_judge_input(manual_plan: str, ai_plan: str) -> str:
    return PLAN_JUDGE_INPUT_TEMPLATE.format(
        manual_plan=manual_plan,
        ai_plan=ai_plan,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="为 Excel 生成 judge_input 列并导出")
    parser.add_argument(
        "--input",
        type=Path,
        default=DEFAULT_INPUT,
        help=f"输入 xlsx（默认: {DEFAULT_INPUT.name}）",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=None,
        help="输出 xlsx（默认: 与输入同目录，文件名为 <输入名>-with-judge_input.xlsx）",
    )
    parser.add_argument(
        "--sheet",
        default=0,
        help="工作表名称或索引（默认: 0，即第一个 sheet）",
    )
    args = parser.parse_args()

    input_path: Path = args.input.resolve()
    if not input_path.is_file():
        print(f"错误：输入文件不存在: {input_path}", file=sys.stderr)
        sys.exit(1)

    output_path: Path
    if args.output is not None:
        output_path = args.output.resolve()
    else:
        stem = input_path.stem
        output_path = input_path.parent / f"{stem}-with-judge_input.xlsx"

    df = pd.read_excel(input_path, sheet_name=args.sheet)
    headers = list(df.columns.astype(str))
    cols = resolve_columns(headers)

    df["judge_input"] = df.apply(
        lambda row: build_judge_input(
            cell_text(row[cols["manual_gap"]]),
            cell_text(row[cols["manual_plan"]]),
            cell_text(row[cols["ai_gap"]]),
        ),
        axis=1,
    )
    df["plan_judge_input"] = df.apply(
        lambda row: build_plan_judge_input(
            cell_text(row[cols["manual_plan"]]),
            cell_text(row[cols["ai_plan"]]),
        ),
        axis=1,
    )

    output_path.parent.mkdir(parents=True, exist_ok=True)
    df.to_excel(output_path, index=False, engine="openpyxl")

    print(f"已读取: {input_path} ({len(df)} 行, {len(headers)} 列)")
    print(
        f"映射列: 人工缺口={cols['manual_gap']!r}, 人工计划={cols['manual_plan']!r}, "
        f"AI缺口={cols['ai_gap']!r}, AI计划={cols['ai_plan']!r}"
    )
    print(
        f"已写出: {output_path} ({len(df)} 行, {len(df.columns)} 列, "
        f"含 judge_input, plan_judge_input)"
    )


if __name__ == "__main__":
    main()
