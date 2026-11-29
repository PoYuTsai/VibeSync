// 動態配圖圖庫（第二版）的素材測試：圖庫規劃第 5、7 節的 S2。
//
// 只讀檔、不連網：manifest、Storage 素材資料夾、舊圖庫的 App 內建檔，
// 以及 moments_schedule.ts 的題材原始碼。題材沒有匯出，這裡解析原始碼；
// 解析到的題材數跟 `imageTags: [` 出現的次數對不上就直接失敗，
// 避免題材的寫法改了之後默默漏掉。
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  MOMENT_IMAGES,
  SELF_PORTRAIT_IMAGE_ID,
} from "../../supabase/functions/practice-chat/moments_image_catalog.ts";

interface StockEntry {
  assetId: string;
  status: string;
  sha256: string;
  description: string;
  tags: string[];
  domains: string[];
  dayPart: string;
  dayParts: string[];
  season: string;
}

const ROOT = new URL("../../", import.meta.url);
const STOCK_DIR = new URL(
  "supabase/storage/practice-moment-images/stock/v1/",
  ROOT,
);
const LEGACY_DIR = new URL("assets/images/practice_moments/", ROOT);
const readJson = (path: string) =>
  JSON.parse(Deno.readTextFileSync(new URL(path, ROOT)));

const manifest = readJson("tools/gen-moment-stock-images/manifest.json");
const viralManifest = readJson("tools/gen-circle-viral-images/manifest.json");
const NEW: StockEntry[] = manifest.entries;
const LEGACY: StockEntry[] = manifest.legacy;
const CATALOG: StockEntry[] = [...NEW, ...LEGACY];

const POSTABLE = [
  "morning",
  "noon",
  "afternoon",
  "early_evening",
  "evening",
  "late_night",
];
const DAY_PART_GROUPS: Record<string, string[]> = {
  全時段: POSTABLE,
  白天: ["morning", "noon", "afternoon"],
  傍晚: ["afternoon", "early_evening"],
  晚上: ["early_evening", "evening", "late_night"],
  深夜: ["evening", "late_night"],
};
const SEASONS = new Set([
  "全年",
  "春",
  "夏",
  "秋",
  "冬",
  "農曆年",
  "端午",
  "中秋",
  "聖誕",
]);
// 生活圈規格 4A.2：政治（D06）與性別觀點（D02）不配圖。
const DOMAINS = new Set(
  Array.from({ length: 24 }, (_, i) => `D${String(i + 1).padStart(2, "0")}`)
    .filter((code) => code !== "D02" && code !== "D06"),
);
const TAGS = new Set<string>(
  MOMENT_IMAGES.flatMap((entry) => entry.tags).filter((tag) => tag !== "self"),
);
const MAX_BYTES = 200 * 1024;

/** 讀 WebP 檔頭的寬高（VP8、VP8L、VP8X 三種）。 */
function webpSize(bytes: Uint8Array): [number, number] {
  const ascii = (offset: number, length: number) =>
    String.fromCharCode(...bytes.subarray(offset, offset + length));
  if (ascii(0, 4) !== "RIFF" || ascii(8, 4) !== "WEBP") {
    throw new Error("not a WebP file");
  }
  const chunk = ascii(12, 4);
  if (chunk === "VP8X") {
    return [
      1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)),
      1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)),
    ];
  }
  if (chunk === "VP8 ") {
    return [
      (bytes[26] | (bytes[27] << 8)) & 0x3fff,
      (bytes[28] | (bytes[29] << 8)) & 0x3fff,
    ];
  }
  if (chunk === "VP8L") {
    return [
      1 + (((bytes[22] & 0x3f) << 8) | bytes[21]),
      1 +
      (((bytes[24] & 0x0f) << 10) | (bytes[23] << 2) |
        ((bytes[22] & 0xc0) >> 6)),
    ];
  }
  throw new Error(`unknown WebP chunk ${chunk}`);
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

interface Theme {
  id: string;
  dayParts: string[];
  tags: string[];
}

/** 從 moments_schedule.ts 解析題材的時段與配圖標籤（缺 dayParts＝全部可發文時段）。 */
function parseThemes(): { themes: Theme[]; literalCount: number } {
  const source = Deno.readTextFileSync(
    new URL("supabase/functions/practice-chat/moments_schedule.ts", ROOT),
  );
  const pattern =
    /id:\s*"([a-z0-9_]+)",\s*brief:\s*"(?:[^"\\]|\\.)*",\s*(?:contentKind:\s*"[a-z_]+",\s*)?(?:dayParts:\s*\[([^\]]*)\],\s*)?imageTags:\s*\[([^\]]*)\]/g;
  const strings = (list: string | undefined) =>
    [...(list ?? "").matchAll(/"([a-z_]+)"/g)].map((match) => match[1]);
  const themes = [...source.matchAll(pattern)].map((match) => ({
    id: match[1],
    dayParts: match[2] === undefined ? POSTABLE : strings(match[2]),
    tags: strings(match[3]),
  }));
  return {
    themes,
    literalCount: [...source.matchAll(/imageTags:\s*\[/g)].length,
  };
}

Deno.test("圖庫 120 張：新圖 100、舊圖 20，都可以用，編號不重複", () => {
  assertEquals(
    NEW.map((entry) => entry.assetId).sort(),
    Array.from(
      { length: 100 },
      (_, i) => `stock_${String(i + 1).padStart(3, "0")}`,
    ),
  );
  assertEquals(
    LEGACY.map((entry) => entry.assetId).sort(),
    MOMENT_IMAGES.map((entry) => entry.id)
      .filter((id) => id !== SELF_PORTRAIT_IMAGE_ID)
      .sort(),
  );
  assertEquals(new Set(CATALOG.map((entry) => entry.assetId)).size, 120);
  for (const entry of CATALOG) {
    assertEquals(entry.status, "ready", entry.assetId);
  }
});

Deno.test("每張都有檔案：新圖 1080×1080、舊圖 960×720，都在 200 KB 內", () => {
  for (const entry of CATALOG) {
    const bytes = Deno.readFileSync(
      new URL(`${entry.assetId}.webp`, STOCK_DIR),
    );
    const expected = entry.assetId.startsWith("stock_") ? [1080, 1080] : [
      960,
      720,
    ];
    assertEquals(webpSize(bytes), expected, entry.assetId);
    assert(
      bytes.length <= MAX_BYTES,
      `${entry.assetId}: ${bytes.length} bytes`,
    );
  }
});

Deno.test("舊圖是 App 內建檔案的原樣副本，sha256 跟 manifest 一致", async () => {
  for (const entry of LEGACY) {
    const copy = await sha256Hex(
      Deno.readFileSync(new URL(`${entry.assetId}.webp`, STOCK_DIR)),
    );
    const bundled = await sha256Hex(
      Deno.readFileSync(new URL(`${entry.assetId}.webp`, LEGACY_DIR)),
    );
    assertEquals(copy, bundled, entry.assetId);
    assertEquals(copy, entry.sha256, entry.assetId);
  }
});

Deno.test("素材資料夾沒有多的檔案：只有圖庫 120 張和爆文梗圖 20 張", () => {
  const viralIds =
    (viralManifest.entries as { assetId: string; status: string }[])
      .filter((entry) => entry.status === "ready")
      .map((entry) => entry.assetId);
  assertEquals(viralIds.length, 20);
  const expected = [...CATALOG.map((entry) => entry.assetId), ...viralIds]
    .map((id) => `${id}.webp`)
    .sort();
  const actual = [...Deno.readDirSync(STOCK_DIR)]
    .map((item) => item.name)
    .sort();
  assertEquals(actual, expected);
});

Deno.test("目錄欄位都是合法值；舊圖的標籤跟現有圖庫一致", () => {
  const legacyTags = new Map(
    MOMENT_IMAGES.map((entry) => [entry.id, [...entry.tags]]),
  );
  for (const entry of CATALOG) {
    const id = entry.assetId;
    const length = [...entry.description].length;
    assert(length >= 1 && length <= 30, `${id}: description ${length} 字`);
    assert(!/stock_|moment_|viral_/.test(entry.description), id);
    for (const tag of entry.tags) assert(TAGS.has(tag), `${id}: tag ${tag}`);
    assert(entry.domains.length > 0, `${id}: 沒有領域`);
    for (const code of entry.domains) {
      assert(DOMAINS.has(code), `${id}: domain ${code}`);
    }
    assertEquals(entry.dayParts, DAY_PART_GROUPS[entry.dayPart], id);
    assert(SEASONS.has(entry.season), `${id}: season ${entry.season}`);
  }
  for (const entry of LEGACY) {
    assertEquals(entry.tags, legacyTags.get(entry.assetId), entry.assetId);
  }
});

Deno.test("每個配圖題材，在它的每個時段都有全年可用的候選", () => {
  const { themes, literalCount } = parseThemes();
  assertEquals(themes.length, literalCount, "題材解析筆數跟原始碼對不上");
  assert(themes.length >= 50, `只解析到 ${themes.length} 個題材`);
  const misses: string[] = [];
  for (const theme of themes) {
    const wanted = theme.tags.filter((tag) => tag !== "self");
    if (wanted.length === 0) continue;
    for (const part of theme.dayParts.filter((p) => POSTABLE.includes(p))) {
      const found = CATALOG.some((entry) =>
        entry.season === "全年" &&
        entry.dayParts.includes(part) &&
        entry.tags.some((tag) => wanted.includes(tag))
      );
      if (!found) misses.push(`${theme.id}@${part}`);
    }
  }
  assertEquals(misses, []);
});

Deno.test("每個標籤至少 3 張；路人的每個配圖領域至少 2 張", () => {
  for (const tag of TAGS) {
    const count = CATALOG.filter((entry) => entry.tags.includes(tag)).length;
    assert(count >= 3, `tag ${tag}: ${count} 張`);
  }
  for (const code of DOMAINS) {
    const count = CATALOG.filter((entry) =>
      entry.domains.includes(code)
    ).length;
    assert(count >= 2, `domain ${code}: ${count} 張`);
  }
});
