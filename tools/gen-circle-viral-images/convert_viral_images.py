#!/usr/bin/env python3
"""把生活圈爆文庫的配圖原圖轉成 1200×800 WebP（規格 4A.9、D34–D37）。

用法（原圖路徑只經 CLI 參數，絕不寫進程式碼；原圖不進 repo）：

    python3 tools/gen-circle-viral-images/convert_viral_images.py \
        --src "<原圖資料夾>" \
        [--out supabase/storage/practice-moment-images/stock/v1] \
        [--manifest tools/gen-circle-viral-images/manifest.json] \
        [--only viral_12,viral_14]

同資料夾的 manifest.json 每筆對一張原圖：
- sha256：必須跟原圖相符，不符就跳過，避免換錯圖。
- blur：要模糊的框 [x0, y0, x1, y1]（原圖座標），用在照片裡的真實品牌標誌、路牌。
- mosaic：要打馬賽克的框，用在截圖裡的網址這類「發文的人自己會打碼」的地方。
- status：ready 才轉；pending_redraw 表示等 Eric 重畫，這次跳過。
- 其他欄位（postId、provenance、notes）只是紀錄，轉檔不讀。

輸出 3:2 原比例，不裁切：爆文圖上有對白，App 端整張顯示（規格 4A.9）。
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
MIN_QUALITY = 70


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
    for x0, y0, x1, y1 in boxes:
        radius = max(8.0, min(x1 - x0, y1 - y0) * 0.35)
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


def mosaic_boxes(image: Image.Image, boxes: list[list[int]], cell: int = 12) -> Image.Image:
    for x0, y0, x1, y1 in boxes:
        region = image.crop((x0, y0, x1, y1))
        small = region.resize(
            (max(1, (x1 - x0) // cell), max(1, (y1 - y0) // cell)), Image.Resampling.BILINEAR
        )
        image.paste(small.resize(region.size, Image.Resampling.NEAREST), (x0, y0))
    return image


def encode_webp(image: Image.Image, quality: int, max_bytes: int) -> tuple[bytes, int]:
    current = quality
    while True:
        buffer = io.BytesIO()
        image.save(buffer, "WEBP", quality=current, method=6)
        data = buffer.getvalue()
        if len(data) <= max_bytes or current <= MIN_QUALITY:
            return data, current
        current -= 4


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
    quality = int(output["quality"])
    max_bytes = int(output["maxKB"]) * 1024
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
        if image.size != (1536, 1024):
            print(f"FAIL {asset_id}: expected 1536x1024, got {image.size}", file=sys.stderr)
            failures += 1
            continue
        image = blur_boxes(image, entry.get("blur", []))
        image = mosaic_boxes(image, entry.get("mosaic", []))
        image = image.resize(size, Image.Resampling.LANCZOS)
        data, used = encode_webp(image, quality, max_bytes)
        (out_dir / f"{asset_id}.webp").write_bytes(data)
        print(f"ok   {asset_id}: {len(data) // 1024} KB q{used}")

    stray = sorted(p.name for p in out_dir.glob("viral_*.webp") if p.name not in expected)
    for name in stray:
        print(f"WARN stray file {name}", file=sys.stderr)
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
