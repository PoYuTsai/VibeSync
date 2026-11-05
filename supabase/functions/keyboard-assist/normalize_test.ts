import { assertEquals } from "jsr:@std/assert@1";
import { normalizeKeyboardAssistCompilerOutput } from "./normalize.ts";

function output(messages: unknown[], evidence: number[] = [0]) {
  return {
    conversationType: "chat",
    suggestedMySide: "right",
    sideConfidence: "high",
    confidence: "high",
    turnState: "reply_due",
    cue: "對方在問週末",
    uncertainty: null,
    messages,
    candidates: ["extend", "flirt", "humor"].map((strategy) => ({
      strategy,
      text: "好啊",
      why: "順著對方的話",
      effect: "保持自然",
      evidenceIndices: evidence,
    })),
  };
}

const left = { index: 0, side: "left", text: "你週末都在幹嘛" };

Deno.test("模型多轉錄一則空白訊息時略過它，不讓整張截圖失敗", () => {
  for (const text of ["", "   ", "\n"]) {
    const normalized = normalizeKeyboardAssistCompilerOutput(
      output([left, { index: 1, side: "right", text }]),
    );
    assertEquals(normalized?.messages, [left]);
    assertEquals(normalized?.candidates.length, 3);
  }
});

Deno.test("略過空白訊息後一則都不剩，仍然判失敗", () => {
  assertEquals(
    normalizeKeyboardAssistCompilerOutput(
      output([{ index: 0, side: "left", text: "" }]),
    ),
    null,
  );
});

Deno.test("非對話畫面沒有訊息時照舊通過", () => {
  const value = {
    ...output([{ index: 0, side: "left", text: "" }]),
    conversationType: "non_chat",
    candidates: [],
  };
  assertEquals(
    normalizeKeyboardAssistCompilerOutput(value)?.messages,
    [],
  );
});

Deno.test("空白訊息不放寬其他欄位檢查", () => {
  const rejected = [
    // 空白訊息的左右值錯誤
    [left, { index: 1, side: "middle", text: "" }],
    // 空白訊息重複使用索引
    [left, { index: 0, side: "right", text: "" }],
    // 空白訊息多帶欄位
    [left, { index: 1, side: "right", text: "", extra: true }],
    // 文字不是字串
    [left, { index: 1, side: "right", text: null }],
    // 有內容但前後帶空白，維持原本的拒絕
    [left, { index: 1, side: "right", text: " 好 " }],
  ];
  for (const messages of rejected) {
    assertEquals(normalizeKeyboardAssistCompilerOutput(output(messages)), null);
  }
});
