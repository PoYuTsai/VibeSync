#!/usr/bin/env python3
"""把動態配圖圖庫的原圖轉成 1080×1080 WebP（圖庫規劃第 5、6 節）。

用法（原圖路徑只經 CLI 參數，絕不寫進程式碼；原圖不進 repo）：

    python3 tools/gen-moment-stock-images/convert_stock_images.py \
        --src "<原圖資料夾>" \
        [--out supabase/storage/practice-moment-images/stock/v1] \
        [--manifest tools/gen-moment-stock-images/manifest.json] \
        [--only stock_001,stock_054]

同資料夾的 manifest.json 每筆對一張原圖：
- sha256：必須跟原圖相符，不符就拒絕，避免換錯圖。
- blur：要模糊的框 [x0, y0, x1, y1]（原圖座標），用在不該入鏡的人像、字或標誌。
  第 5 個數字可指定模糊半徑；不寫就依框的大小自動決定。整塊看板這種大框要指定，
  不然會糊成一片色塊。
- soften：縮圖後再套的輕微高斯模糊半徑，只給細節太多、品質 75 仍超過 200 KB 的圖用。
- status：ready 才轉；pending_redraw 表示等重畫，這次跳過。
- 其他欄位（描述、標籤、領域、時段、季節、審核、來源）給圖庫目錄與授權紀錄用，轉檔不讀。

方形母檔直接縮到 1080×1080，不裁切；App 的 4:3 配圖框自己置中裁切。
品質 80，單張目標 160 KB；超過硬上限 200 KB 才把品質降到 75，再超過就算失敗。

manifest 的 legacy 是舊圖庫的 20 張（App 內建的 assets/images/practice_moments）。
它們不重新轉檔：核對 sha256 後原樣複製到同一個輸出資料夾，檔名是 <assetId>.webp，
跟新圖走同一條 Storage 網址（圖庫規劃 3.3）。App 內建的檔案不動。
安裝：pip install Pillow
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageOps

TOOL_DIR = Path(__file__).resolve().parent
ROOT = TOOL_DIR.parents[1]
DEFAULT_MANIFEST = TOOL_DIR / "manifest.json"
DEFAULT_OUT = ROOT / "supabase" / "storage" / "practice-moment-images" / "stock" / "v1"


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_rgb(path: Path) -> Image.Image:
    image = ImageOps.exif_transpose(Image.open(path))
    if image.mode != "RGB":
        image = image.convert("RGB")
    return image


def blur_boxes(image: Image.Image, boxes: list[list[int]]) -> Image.Image:
    width, height = image.size
    for box in boxes:
        x0, y0, x1, y1 = box[:4]
        radius = float(box[4]) if len(box) > 4 else max(8.0, min(x1 - x0, y1 - y0) * 0.35)
        pad = int(radius * 2)
        px0, py0 = max(0, x0 - pad), max(0, y0 - pad)
        px1, py1 = min(width, x1 + pad), min(height, y1 + pad)
        region = image.crop((px0, py0, px1, py1))
        blurred = region.filter(ImageFilter.GaussianBlur(radius))
        mask = Image.new("L", region.size, 0)
        ImageDraw.Draw(mask).rectangle((x0 - px0, y0 - py0, x1 - px0, y1 - py0), fill=255)
        mask = mask.filter(ImageFilter.GaussianBlur(radius / 3))
        image.paste(blurred, (px0, py0), mask)
    return image


def encode_webp(image: Image.Image, output: dict) -> tuple[bytes, int]:
    data = b""
    for quality in (int(output["quality"]), int(output["fallbackQuality"])):
        buffer = io.BytesIO()
        image.save(buffer, "WEBP", quality=quality, method=6)
        data = buffer.getvalue()
        if len(data) <= int(output["maxKB"]) * 1024:
            return data, quality
    raise ValueError(f"{len(data) // 1024} KB at q{output['fallbackQuality']} is over {output['maxKB']} KB")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--src", required=True, help="原圖資料夾（不進 repo）")
    parser.add_argument("--out", default=str(DEFAULT_OUT))
    parser.add_argument("--manifest", default=str(DEFAULT_MANIFEST))
    parser.add_argument("--only", default="", help="只轉這些 assetId，逗號分隔")
    args = parser.parse_args()

    manifest = json.loads(Path(args.manifest).read_text(encoding="utf-8"))
    output = manifest["output"]
    size = tuple(output["size"])
    source_size = tuple(output["sourceSize"])
    target_bytes = int(output["targetKB"]) * 1024
    src_dir = Path(args.src)
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    only = {item for item in args.only.split(",") if item}

    failures = 0
    expected = set()
    for entry in manifest["entries"]:
        asset_id = entry["assetId"]
        if entry.get("status") != "ready":
            print(f"skip {asset_id}: {entry.get('status')}")
            continue
        expected.add(f"{asset_id}.webp")
        if only and asset_id not in only:
            continue
        source = src_dir / entry["source"]
        if not source.is_file():
            print(f"FAIL {asset_id}: missing {entry['source']}", file=sys.stderr)
            failures += 1
            continue
        if sha256_of(source) != entry["sha256"]:
            print(f"FAIL {asset_id}: sha256 mismatch", file=sys.stderr)
            failures += 1
            continue
        image = load_rgb(source)
        if image.size != source_size:
            print(f"FAIL {asset_id}: expected {source_size}, got {image.size}", file=sys.stderr)
            failures += 1
            continue
        image = blur_boxes(image, entry.get("blur", []))
        image = image.resize(size, Image.Resampling.LANCZOS)
        if entry.get("soften"):
            image = image.filter(ImageFilter.GaussianBlur(float(entry["soften"])))
        try:
            data, used = encode_webp(image, output)
        except ValueError as error:
            print(f"FAIL {asset_id}: {error}", file=sys.stderr)
            failures += 1
            continue
        (out_dir / f"{asset_id}.webp").write_bytes(data)
        note = "" if len(data) <= target_bytes else f" (over {output['targetKB']} KB target)"
        print(f"ok   {asset_id}: {len(data) // 1024} KB q{used}{note}")

    for entry in manifest.get("legacy", []):
        asset_id = entry["assetId"]
        expected.add(f"{asset_id}.webp")
        if only and asset_id not in only:
            continue
        source = ROOT / entry["source"]
        if not source.is_file() or sha256_of(source) != entry["sha256"]:
            print(f"FAIL {asset_id}: legacy source missing or sha256 mismatch", file=sys.stderr)
            failures += 1
            continue
        target = out_dir / f"{asset_id}.webp"
        data = source.read_bytes()
        if not target.is_file() or target.read_bytes() != data:
            target.write_bytes(data)
        print(f"copy {asset_id}: {len(data) // 1024} KB")

    stray = sorted(
        p.name
        for pattern in ("stock_*.webp", "moment_*.webp")
        for p in out_dir.glob(pattern)
        if p.name not in expected
    )
    for name in stray:
        print(f"WARN stray file {name}", file=sys.stderr)
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
