#!/usr/bin/env python3
"""把路人大頭貼原圖轉成 App 用的 256×256 JPEG（規格 4.6、D31）。

用法（原圖路徑只經 CLI 參數，絕不寫進程式碼；原圖不進 repo）：

    python3 tools/gen-passerby-avatars/convert_passerby_avatars.py \
        --src "<原圖資料夾>" \
        [--out assets/images/practice_passersby] \
        [--manifest tools/gen-passerby-avatars/manifest.json] \
        [--only pb_002,pb_013]

同資料夾的 manifest.json 每筆對一張原圖：
- sha256：必須跟原圖相符，不符就跳過，避免換錯圖。
- crop：裁成正方形的框 [x0, y0, x1, y1]（原圖座標）。非正方形的原圖必填。
- blur：要模糊的框，例如畫面裡可讀的字幕或招牌。
- circleMask：原圖自帶圓形白邊時設 true，把圓外的白角補成畫面往外延伸；
  原圖本來就是白底、不是圓框時設 false，關掉白角警告。
- inset：文字類頭像，或主體（耳朵、冠羽）貼近邊緣時用。整張縮小置中，四周用
  邊緣往外延伸再模糊補滿，裁成圓形時字或主體不會被切掉。寫縮放比例（例如 0.93），或 {"scale": 0.82, "shiftY": 0.08}：
  shiftY 是邊長的比例，正數往下移。字在上緣就往下移，字在下緣就往上移（負數）。
- 其他欄位（batch、provenance、swimwear、lowNeckline 等）只是紀錄，轉檔不讀；
  說明在 manifest 的 metadataKeys。

跟練習女孩照片的 Dart 轉檔工具（tools/gen-practice-photos）分開：這批要裁切、
局部模糊與補角，所以用 Pillow 與 numpy（repo 內 tools/practice-reveal-sprites 等
工具已在用 Pillow）。安裝：pip install Pillow numpy
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageOps

TOOL_DIR = Path(__file__).resolve().parent
ROOT = TOOL_DIR.parents[1]
DEFAULT_MANIFEST = TOOL_DIR / "manifest.json"
DEFAULT_OUT = ROOT / "assets" / "images" / "practice_passersby"
MIN_QUALITY = 70


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_rgb(path: Path) -> Image.Image:
    image = ImageOps.exif_transpose(Image.open(path))
    if image.mode in ("RGBA", "LA", "P"):
        image = image.convert("RGBA")
        flat = Image.new("RGB", image.size, (255, 255, 255))
        flat.paste(image, mask=image.getchannel("A"))
        return flat
    return image.convert("RGB")


def corners_look_white(image: Image.Image) -> bool:
    width, height = image.size
    pixels = image.load()
    inset = max(2, width // 200)
    points = [
        (inset, inset),
        (width - 1 - inset, inset),
        (inset, height - 1 - inset),
        (width - 1 - inset, height - 1 - inset),
    ]
    return all(min(pixels[x, y]) > 245 for x, y in points)


def blur_boxes(image: Image.Image, boxes: list[list[int]]) -> Image.Image:
    width, height = image.size
    for x0, y0, x1, y1 in boxes:
        radius = max(6.0, (y1 - y0) * 0.3)
        pad = int(radius * 2)
        px0, py0 = max(0, x0 - pad), max(0, y0 - pad)
        px1, py1 = min(width, x1 + pad), min(height, y1 + pad)
        region = image.crop((px0, py0, px1, py1))
        blurred = region.filter(ImageFilter.GaussianBlur(radius))
        mask = Image.new("L", region.size, 0)
        ImageDraw.Draw(mask).rectangle(
            (x0 - px0, y0 - py0, x1 - px0, y1 - py0), fill=255
        )
        mask = mask.filter(ImageFilter.GaussianBlur(radius / 2))
        image.paste(blurred, (px0, py0), mask)
    return image


def fill_circle_corners(image: Image.Image) -> Image.Image:
    """圓外的白角改成沿半徑往外延伸、再模糊的畫面，方形顯示也不會露白。"""
    width, height = image.size
    side = min(width, height)
    cx, cy = (width - 1) / 2, (height - 1) / 2
    r_in = side / 2 * 0.975  # 避開圓邊的反鋸齒白線
    pixels = np.asarray(image)
    ys, xs = np.mgrid[0:height, 0:width].astype(np.float32)
    dx, dy = xs - cx, ys - cy
    dist = np.hypot(dx, dy)
    scale = np.where(dist > r_in, r_in / np.maximum(dist, 1e-6), 1.0)
    sx = np.clip(np.rint(cx + dx * scale), 0, width - 1).astype(np.int32)
    sy = np.clip(np.rint(cy + dy * scale), 0, height - 1).astype(np.int32)
    extended = Image.fromarray(pixels[sy, sx]).filter(
        ImageFilter.GaussianBlur(side * 0.02)
    )
    mask = Image.new("L", (width, height), 0)
    ImageDraw.Draw(mask).ellipse((cx - r_in, cy - r_in, cx + r_in, cy + r_in), fill=255)
    mask = mask.filter(ImageFilter.GaussianBlur(side * 0.003))
    return Image.composite(image, extended, mask)


def inset_with_extension(image: Image.Image, spec: float | dict, asset_id: str) -> Image.Image:
    """整張縮小置中（可上下平移），四周用邊緣往外延伸、再模糊補滿。"""
    if isinstance(spec, dict):
        scale, shift_y = float(spec["scale"]), float(spec.get("shiftY", 0.0))
    else:
        scale, shift_y = float(spec), 0.0
    if not 0.5 <= scale < 1 or abs(shift_y) > 0.2:
        raise ValueError(f"{asset_id}: inset 的 scale 要在 0.5–1 之間、shiftY 在 ±0.2 以內，收到 {spec}")
    width, height = image.size
    side = min(width, height)
    inner_w, inner_h = round(width * scale), round(height * scale)
    left = (width - inner_w) // 2
    top = (height - inner_h) // 2 + round(shift_y * height)
    pixels = np.asarray(image)
    ys, xs = np.mgrid[0:height, 0:width].astype(np.float32)
    sx = np.clip(np.rint((xs - left) / scale), 0, width - 1).astype(np.int32)
    sy = np.clip(np.rint((ys - top) / scale), 0, height - 1).astype(np.int32)
    canvas = Image.fromarray(pixels[sy, sx]).filter(ImageFilter.GaussianBlur(side * 0.02))
    inner = image.resize((inner_w, inner_h), Image.Resampling.LANCZOS)
    feather = max(2, round(side * 0.004))
    mask = Image.new("L", (inner_w, inner_h), 0)
    ImageDraw.Draw(mask).rectangle(
        (feather, feather, inner_w - 1 - feather, inner_h - 1 - feather), fill=255
    )
    canvas.paste(inner, (left, top), mask.filter(ImageFilter.GaussianBlur(feather)))
    return canvas


def square_crop(image: Image.Image, box: list[int] | None, asset_id: str) -> Image.Image:
    width, height = image.size
    if box:
        x0, y0, x1, y1 = box
        if x1 - x0 != y1 - y0:
            raise ValueError(f"{asset_id}: crop 必須是正方形，收到 {box}")
        if x0 < 0 or y0 < 0 or x1 > width or y1 > height:
            raise ValueError(f"{asset_id}: crop {box} 超出原圖 {width}x{height}")
        return image.crop((x0, y0, x1, y1))
    if width == height:
        return image
    side = min(width, height)
    x0, y0 = (width - side) // 2, (height - side) // 2
    print(f"WARN {asset_id}: 非正方形又沒指定 crop，改用置中裁切", file=sys.stderr)
    return image.crop((x0, y0, x0 + side, y0 + side))


def encode_jpeg(image: Image.Image, quality: int, max_bytes: int) -> tuple[bytes, int]:
    current = quality
    while True:
        buffer = io.BytesIO()
        image.save(buffer, "JPEG", quality=current, optimize=True, progressive=True)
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
    spec = manifest["output"]
    size, quality = spec["size"], spec["quality"]
    max_bytes, max_total = spec["maxBytes"], spec["maxTotalBytes"]
    only = {item.strip() for item in args.only.split(",") if item.strip()}

    src_dir, out_dir = Path(args.src), Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    failures: list[str] = []
    converted = 0
    for entry in manifest["entries"]:
        asset_id = entry["assetId"]
        if only and asset_id not in only:
            continue
        src = src_dir / entry["source"]
        if not src.is_file():
            failures.append(f"{asset_id}: 找不到原圖 {entry['source']}")
            continue
        actual = sha256_of(src)
        if actual != entry["sha256"]:
            failures.append(f"{asset_id}: sha256 不符（manifest {entry['sha256'][:12]}…，實際 {actual[:12]}…）")
            continue

        image = load_rgb(src)
        if entry.get("blur"):
            image = blur_boxes(image, entry["blur"])
        if entry.get("circleMask"):
            image = fill_circle_corners(image)
        elif "circleMask" not in entry and corners_look_white(image):
            print(f"WARN {asset_id}: 四角都是白的，可能自帶圓形白邊，考慮設 circleMask", file=sys.stderr)
        image = square_crop(image, entry.get("crop"), asset_id)
        if entry.get("inset"):
            image = inset_with_extension(image, entry["inset"], asset_id)
        image = image.resize((size, size), Image.Resampling.LANCZOS)

        data, used_quality = encode_jpeg(image, quality, max_bytes)
        (out_dir / f"{asset_id}.jpg").write_bytes(data)
        converted += 1
        note = "" if used_quality == quality else f"（降到品質 {used_quality}）"
        if len(data) > max_bytes:
            failures.append(f"{asset_id}: {len(data)} bytes 超過單檔上限 {max_bytes}")
        print(f"{asset_id}  {len(data) / 1024:5.1f} KB  q{used_quality}{note}")

    known = {f"{entry['assetId']}.jpg" for entry in manifest["entries"]}
    files = sorted(out_dir.glob("*.jpg"))
    stray = [path.name for path in files if path.name not in known]
    total = sum(path.stat().st_size for path in files if path.name in known)
    print(f"converted {converted}; folder total {total / 1024 / 1024:.2f} MB / {len(known)} files in manifest")
    if total > max_total:
        failures.append(f"總量 {total} bytes 超過上限 {max_total}")
    if stray:
        print(f"WARN 資料夾裡有 manifest 沒列的檔案：{', '.join(stray)}", file=sys.stderr)
    for failure in failures:
        print(f"ERROR {failure}", file=sys.stderr)
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
