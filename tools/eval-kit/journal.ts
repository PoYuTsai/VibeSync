// 評測的落盤：只加不改的流水、先寫暫存檔再換過去的結果檔、排他建立的輸出資料夾、金鑰遮蔽。
// 從 tools/v3-card-variety-blackbox（#126）搬出來，規則沒有變。

/// 一行一筆、只加不改的紀錄檔：照叫的順序寫，上一筆還沒寫完就排隊。寫不進去時通知 onError、不丟錯，不擋後面的紀錄。
export function createJournal(
  url: URL,
  onError: () => void,
  io: {
    readonly writeTextFile: (
      url: URL,
      text: string,
      options: { append: true },
    ) => Promise<void>;
  } = Deno,
  redact: (text: string) => string = (text) => text,
) {
  let last: Promise<void> = Promise.resolve();
  return {
    append: (entry: Record<string, unknown>): Promise<void> => {
      const line =
        redact(JSON.stringify({ at: new Date().toISOString(), ...entry })) +
        "\n";
      last = last.then(() => io.writeTextFile(url, line, { append: true }))
        .catch(onError);
      return last;
    },
    flush: () => last,
  };
}

export type Journal = ReturnType<typeof createJournal>;

/// 寫進檔案之前把這次的金鑰遮掉：上游或代理把標頭回顯在內容裡時也不會落盤。
export function redactor(apiKey: string): (text: string) => string {
  return (text) => text.replaceAll(apiKey, "［金鑰］");
}

/// 建這次的輸出資料夾。排他建立：同一個 tag 已經有人建（包括另一個程序剛剛建）就拒絕，不會兩邊寫同一份紀錄。
export async function claimDir(
  root: URL,
  dir: URL,
  io: {
    readonly mkdir: (
      url: URL,
      options?: { recursive?: boolean },
    ) => Promise<void>;
  } = Deno,
): Promise<void> {
  await io.mkdir(root, { recursive: true });
  try {
    await io.mkdir(dir);
  } catch (error) {
    if (!(error instanceof Deno.errors.AlreadyExists)) throw error;
    throw new Error(
      `out/${
        dir.pathname.split("/").at(-2)
      } 已經存在，不覆寫證據；換一個 --tag`,
    );
  }
}

/// 金鑰檔要剛好是一行、沒有空白與看不見的字：多一行備註時標頭驗證會失敗，錯誤訊息會帶著整個金鑰。不合格就丟錯，訊息不帶內容。
export function cleanApiKey(text: string): string {
  const key = text.replace(/\r?\n$/, "");
  if (!/^[\x21-\x7e]+$/.test(key)) {
    throw new Error(
      "~/.config/anthropic/key 要剛好是一行金鑰，不能是空的，前後與中間都不能有空白或多的換行",
    );
  }
  return key;
}

/// 先寫同一個資料夾的暫存檔，成功再換過去：寫到一半出事（磁碟滿、程序中止）時，前一份完整的紀錄還在。
export async function writeAtomic(
  url: URL,
  text: string,
  io: {
    readonly writeTextFile: (url: URL, text: string) => Promise<void>;
    readonly rename: (from: URL, to: URL) => Promise<void>;
  } = Deno,
): Promise<void> {
  const tmp = new URL(url);
  tmp.pathname += ".tmp";
  await io.writeTextFile(tmp, text);
  await io.rename(tmp, url);
}
