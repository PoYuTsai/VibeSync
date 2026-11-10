import { assertEquals, assertThrows } from "jsr:@std/assert@1";
import { OUT_ROOT, tagDir } from "./out_dir.ts";

Deno.test("tag 換成 out/ 底下的一層資料夾", () => {
  for (const tag of ["dir-r1", "blind_r3", "v1.2", "A", "...", ".hidden"]) {
    assertEquals(tagDir(tag).href, `${OUT_ROOT.href}${tag}/`);
  }
  assertEquals(
    OUT_ROOT.pathname.endsWith("/v3-card-variety-blackbox/out/"),
    true,
  );
  // 再往下接檔名，還是在那個資料夾裡。
  assertEquals(
    new URL("summary.md", tagDir("dir-r1")).href,
    `${OUT_ROOT.href}dir-r1/summary.md`,
  );
});

Deno.test("會跑到 out/ 外面或不是單一層資料夾的 tag 一律拒絕（主審第 1 輪 P3）", () => {
  // 字元都合格，解析後卻是 out/ 本身或它的上一層。
  for (const tag of [".", ".."]) {
    assertThrows(() => tagDir(tag), Error, "不是 out/ 底下的資料夾");
  }
  const badCharacters = [
    "",
    "../x",
    "../../x",
    "a/b",
    "a/../../x",
    "/tmp/x",
    "a\\b",
    "..\\x",
    "%2e%2e",
    "%2e%2e%2fx",
    "x?y",
    "x#y",
    "file:x",
    "a b",
    "x\n",
    "報表",
  ];
  for (const tag of badCharacters) {
    assertThrows(
      () => tagDir(tag),
      Error,
      "只能用英數",
      `應該拒絕：${JSON.stringify(tag)}`,
    );
  }
});
