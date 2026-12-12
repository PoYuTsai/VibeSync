#!/usr/bin/env python3
"""畫面類 PR 的前後截圖比對（Eric 2026-12-12）。

用法：compare.py <base 的截圖資料夾> <head 的截圖資料夾> --out <報告資料夾> [--unstable <清單檔>]

兩個資料夾都是 `flutter test test/visual_proof` 寫出來的 build/visual_proof。逐檔比位元組，把有變、
新增、不見的 PNG 複製到報告資料夾（before/、after/），另外產生 index.html 左右並排，方便不讀程式的人
直接看。標準輸出是一段 Markdown 摘要（也寫進報告資料夾的 summary.md），給 CI 的步驟摘要與 PR 留言用。

`--base-failed`／`--head-failed`：那一邊的截圖測試有失敗（可能漏拍），摘要會加一句提醒。

這支只回報、不擋：畫面有變是不是對的，由看圖的人決定。只用 Python 標準函式庫。

`--unstable`：連跑兩次本來就會不一樣的截圖（畫面上有「幾分鐘前」這類跟著時間走的字）。這些有變時另外
列，不算進「有變」。清單一行一個檔名，`#` 開頭是註解。
"""

from __future__ import annotations

import argparse
import html
import re
import shutil
import sys
from pathlib import Path
from urllib.parse import quote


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


def compare(
    base: Path,
    head: Path,
    unstable: set[str],
    base_failed: bool = False,
    head_failed: bool = False,
) -> dict[str, list[str]]:
    """逐檔分類。有一邊的截圖測試失敗時，只有另一邊才有的圖可能只是漏拍，歸到 uncertain，
    不算新增也不算不見（主審第 2 輪）。"""
    before, after = png_files(base), png_files(head)
    result: dict[str, list[str]] = {
        "changed": [],
        "unstable": [],
        "added": [],
        "removed": [],
        "uncertain": [],
        "same": [],
    }
    for name in sorted(set(before) | set(after)):
        if name not in before:
            result["uncertain" if base_failed else "added"].append(name)
        elif name not in after:
            result["uncertain" if head_failed else "removed"].append(name)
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
        for name in names + result["uncertain"]:
            if not (root / name).is_file():
                continue
            target = out / side / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(root / name, target)

    def cell(side: str, name: str, present: bool) -> str:
        if not present or not (out / side / name).is_file():
            return "<td class=none>（沒有）</td>"
        # 檔名裡的 #、?、空白要照網址編碼，不然圖會破（主審第 1 輪）。
        src = html.escape(quote(f"{side}/{name}"), quote=True)
        return f'<td><a href="{src}"><img src="{src}" loading="lazy"></a></td>'

    rows: list[str] = []
    for title, key, has_before, has_after in (
        ("有變", "changed", True, True),
        ("新增", "added", False, True),
        ("不見了", "removed", True, False),
        ("無法判斷（有一邊的截圖測試失敗，可能只是漏拍）", "uncertain", True, True),
        ("畫面上有跟著時間走的字（可能不是這張 PR 造成的，請自己看）", "unstable", True, True),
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
        total = sum(len(names) for names in result.values())
        rows.append(
            "<p>沒有任何截圖不一樣。</p>"
            if total
            else "<p>兩邊都沒有拍到任何截圖，這次沒有比到東西。</p>"
        )
    page = (
        "<!doctype html><meta charset=utf-8><title>畫面前後對照</title>"
        "<style>body{font-family:sans-serif;background:#111;color:#eee;margin:24px}"
        "table{border-collapse:collapse;margin-bottom:32px}td,th{padding:8px;vertical-align:top}"
        "img{width:390px;border:1px solid #444}.name{font-family:monospace;padding-top:20px}"
        ".none{width:390px;color:#888}a{color:inherit}</style>"
        "<h1>畫面前後對照</h1>" + "\n".join(rows)
    )
    (out / "index.html").write_text(page, encoding="utf-8")


_UNSAFE_IN_MARKDOWN = re.compile(r"[`|\[\]<>\\\x00-\x1f\x7f]")


def safe_name(name: str) -> str:
    """摘要會貼成 PR 留言：檔名是 PR 帶來的，會改寫 Markdown 的字元一律換掉（主審第 1 輪）。"""
    return _UNSAFE_IN_MARKDOWN.sub("_", name)[:200]


def summary(
    result: dict[str, list[str]],
    base_failed: bool = False,
    head_failed: bool = False,
) -> str:
    total = sum(len(names) for names in result.values())
    lines = [
        "## 畫面前後對照",
        "",
        f"比了 {total} 張截圖：有變 {len(result['changed'])} 張、新增 {len(result['added'])} 張、"
        f"不見 {len(result['removed'])} 張、無法判斷 {len(result['uncertain'])} 張、"
        f"沒變 {len(result['same'])} 張。",
    ]
    failed = [
        label
        for label, flag in (("合併前（main）", base_failed), ("這張 PR", head_failed))
        if flag
    ]
    if failed:
        lines += [
            "",
            f"**{'、'.join(failed)}的截圖測試有失敗，可能有幾張沒拍到。** "
            "只有另一邊才有的圖列在「無法判斷」，不算新增也不算不見。",
        ]
    if total == 0:
        lines += ["", "**兩邊都沒有拍到任何截圖，這次沒有比到東西。** 請看這個 job 的紀錄。"]
    elif not has_visible_change(result) and not failed:
        lines += ["", "目前這張 PR 的截圖跟合併前沒有差異。"]
    for title, key in (
        ("有變", "changed"),
        ("新增", "added"),
        ("不見了", "removed"),
        ("無法判斷", "uncertain"),
    ):
        if result[key]:
            lines += ["", f"**{title}**", ""] + [
                f"- `{safe_name(name)}`" for name in result[key]
            ]
    if result["unstable"]:
        lines += [
            "",
            f"另外有 {len(result['unstable'])} 張不一樣，但畫面上有跟著時間走的字（不同時間跑本來就可能不同），沒有算進去，報告裡看得到對照："
            + "、".join(f"`{safe_name(name)}`" for name in result["unstable"]),
        ]
    return "\n".join(lines) + "\n"


def has_visible_change(result: dict[str, list[str]]) -> bool:
    return bool(
        result["changed"] or result["added"] or result["removed"] or result["uncertain"]
    )


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("base", type=Path)
    parser.add_argument("head", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--unstable", type=Path)
    parser.add_argument("--base-failed", action="store_true")
    parser.add_argument("--head-failed", action="store_true")
    args = parser.parse_args(argv)
    result = compare(
        args.base,
        args.head,
        read_list(args.unstable),
        args.base_failed,
        args.head_failed,
    )
    write_report(args.base, args.head, args.out, result)
    (args.out / "changed").write_text(
        "true" if has_visible_change(result) else "false", encoding="utf-8"
    )
    text = summary(result, args.base_failed, args.head_failed)
    (args.out / "summary.md").write_text(text, encoding="utf-8")
    sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
