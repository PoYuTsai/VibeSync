#!/usr/bin/env python3
"""畫面類 PR 的前後截圖比對（Eric 2026-12-12）。

用法：compare.py <base 的截圖資料夾> <head 的截圖資料夾> --out <報告資料夾> [--unstable <清單檔>]

兩個資料夾都是 `flutter test test/visual_proof` 寫出來的 build/visual_proof。逐檔比位元組，把有變、
新增、不見的 PNG 複製到報告資料夾（before/、after/），另外產生 index.html 左右並排，方便不讀程式的人
直接看。標準輸出是一段 Markdown 摘要，給 CI 的步驟摘要與 PR 留言用。

這支只回報、不擋：畫面有變是不是對的，由看圖的人決定。只用 Python 標準函式庫。

`--unstable`：連跑兩次本來就會不一樣的截圖（畫面上有「幾分鐘前」這類跟著時間走的字）。這些有變時另外
列，不算進「有變」。清單一行一個檔名，`#` 開頭是註解。
"""

from __future__ import annotations

import argparse
import html
import shutil
import sys
from pathlib import Path


def png_files(root: Path) -> dict[str, Path]:
    if not root.is_dir():
        return {}
    return {
        path.relative_to(root).as_posix(): path
        for path in sorted(root.rglob("*.png"))
    }


def read_list(path: Path | None) -> set[str]:
    if path is None or not path.is_file():
        return set()
    lines = (line.strip() for line in path.read_text(encoding="utf-8").splitlines())
    return {line for line in lines if line and not line.startswith("#")}


def compare(base: Path, head: Path, unstable: set[str]) -> dict[str, list[str]]:
    before, after = png_files(base), png_files(head)
    result: dict[str, list[str]] = {
        "changed": [],
        "unstable": [],
        "added": [],
        "removed": [],
        "same": [],
    }
    for name in sorted(set(before) | set(after)):
        if name not in before:
            result["added"].append(name)
        elif name not in after:
            result["removed"].append(name)
        elif before[name].read_bytes() == after[name].read_bytes():
            result["same"].append(name)
        elif name in unstable:
            result["unstable"].append(name)
        else:
            result["changed"].append(name)
    return result


def write_report(base: Path, head: Path, out: Path, result: dict[str, list[str]]) -> None:
    out.mkdir(parents=True, exist_ok=True)
    for side, root, names in (
        ("before", base, result["changed"] + result["unstable"] + result["removed"]),
        ("after", head, result["changed"] + result["unstable"] + result["added"]),
    ):
        for name in names:
            target = out / side / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(root / name, target)

    def cell(side: str, name: str, present: bool) -> str:
        if not present:
            return "<td class=none>（沒有）</td>"
        src = html.escape(f"{side}/{name}", quote=True)
        return f'<td><a href="{src}"><img src="{src}" loading="lazy"></a></td>'

    rows: list[str] = []
    for title, key, has_before, has_after in (
        ("有變", "changed", True, True),
        ("新增", "added", False, True),
        ("不見了", "removed", True, False),
        ("跟著時間變（多半不是這張 PR 造成的）", "unstable", True, True),
    ):
        if not result[key]:
            continue
        rows.append(f"<h2>{html.escape(title)}（{len(result[key])}）</h2>")
        rows.append("<table><tr><th>合併前（main）</th><th>這張 PR</th></tr>")
        for name in result[key]:
            rows.append(f"<tr><td colspan=2 class=name>{html.escape(name)}</td></tr>")
            rows.append(
                "<tr>" + cell("before", name, has_before) + cell("after", name, has_after) + "</tr>"
            )
        rows.append("</table>")
    if not rows:
        rows.append("<p>沒有任何截圖不一樣。</p>")
    page = (
        "<!doctype html><meta charset=utf-8><title>畫面前後對照</title>"
        "<style>body{font-family:sans-serif;background:#111;color:#eee;margin:24px}"
        "table{border-collapse:collapse;margin-bottom:32px}td,th{padding:8px;vertical-align:top}"
        "img{width:390px;border:1px solid #444}.name{font-family:monospace;padding-top:20px}"
        ".none{width:390px;color:#888}a{color:inherit}</style>"
        "<h1>畫面前後對照</h1>" + "\n".join(rows)
    )
    (out / "index.html").write_text(page, encoding="utf-8")


def summary(result: dict[str, list[str]]) -> str:
    total = sum(len(names) for names in result.values())
    lines = [
        "## 畫面前後對照",
        "",
        f"比了 {total} 張截圖：有變 {len(result['changed'])} 張、新增 {len(result['added'])} 張、"
        f"不見 {len(result['removed'])} 張、沒變 {len(result['same'])} 張。",
    ]
    for title, key in (("有變", "changed"), ("新增", "added"), ("不見了", "removed")):
        if result[key]:
            lines += ["", f"**{title}**", ""] + [f"- `{name}`" for name in result[key]]
    if result["unstable"]:
        lines += [
            "",
            f"另外有 {len(result['unstable'])} 張是畫面上的時間字樣造成的（連跑兩次本來就會不一樣），沒有算進去："
            + "、".join(f"`{name}`" for name in result["unstable"]),
        ]
    return "\n".join(lines) + "\n"


def has_visible_change(result: dict[str, list[str]]) -> bool:
    return bool(result["changed"] or result["added"] or result["removed"])


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("base", type=Path)
    parser.add_argument("head", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--unstable", type=Path)
    args = parser.parse_args(argv)
    result = compare(args.base, args.head, read_list(args.unstable))
    write_report(args.base, args.head, args.out, result)
    (args.out / "changed").write_text(
        "true" if has_visible_change(result) else "false", encoding="utf-8"
    )
    sys.stdout.write(summary(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
