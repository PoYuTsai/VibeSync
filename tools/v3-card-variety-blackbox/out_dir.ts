// run.ts、report.ts、blind.ts 讀寫紀錄的位置都從這裡拿：tag 只能是 out/ 底下的一層資料夾名。
// 原本 report.ts、blind.ts 直接把命令列給的 tag 接到路徑上，「../x」會寫到 out/ 外面，
// 只靠啟動時的 --allow-write 擋（主審第 1 輪 P3）。

export const OUT_ROOT = new URL("out/", import.meta.url);

// 這些字元在網址裡都沒有特殊意義：沒有斜線、反斜線、問號、井號、百分號、冒號、空白。
const TAG = /^[A-Za-z0-9._-]+$/;

/// out/ 底下名叫 tag 的資料夾。不合格就丟錯，不回傳任何位置。
export function tagDir(tag: string): URL {
  if (!TAG.test(tag)) {
    throw new Error(`tag 只能用英數、點、底線、連字號，收到「${tag}」`);
  }
  const dir = new URL(`${tag}/`, OUT_ROOT);
  // 「.」「..」過得了上面的字元檢查，解析後卻是 out/ 本身或它的上一層。
  if (dir.href !== `${OUT_ROOT.href}${tag}/`) {
    throw new Error(`tag 解析後不是 out/ 底下的資料夾：「${tag}」`);
  }
  return dir;
}
