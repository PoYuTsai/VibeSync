// 這句話是不是在問人。兩邊共用：玩家有沒有一直在問她（計分），她上一則有沒有在問他
// （這一輪就別再問）。只認字面，不判斷問得好不好。
//
// 練習室另外還有兩支舊判準，照舊各管各的，不要混用：
// - `isQuestionText`（conversation_agency.ts）只看句尾，回話規劃與「哈哈」這類短句的判斷用；
// - `aiAskedQuestion`（同檔）故意放寬，只用來讓玩家的短答不被當成亂丟詞。
import { isQuestionTextTolerant } from "./conversation_agency.ts";
import type { PracticeTurn } from "./validate.ts";

/** 沒打問號、句尾也不是「嗎」的問句靠疑問詞認（「妳是做什麼的呀」「你那杯哪間的」）。 */
const ASK_WORD_RE =
  /幾歲|住哪|哪裡|哪邊|哪間|哪家|哪個|哪一|哪種|去哪|在哪|什麼|甚麼|怎麼|怎樣|為何|多久|多少|幾點|幾個|(?<![好這前過沒那上有十第後])幾(?:次|天|年|杯|份|趟|公分)|[你妳]們?[^我\s]{0,4}過幾[次家間]|是誰|跟誰|有沒有|(\p{Script=Han})不\1/u;
/** 有疑問詞但不是在問：「在哪都可以」「沒什麼」「不知道為什麼」「跟幾個朋友」。 */
const NOT_ASKING_RE =
  /(什麼|甚麼|哪裡|哪邊|哪個|哪間|哪家|在哪|去哪|怎麼|怎樣|誰).{0,2}(都|也)|沒(什麼|甚麼|多久|怎麼)|不知道|不曉得|忘了|忘記|難怪|怎麼(這|那)麼|多少(有|會|還是)|幾個(朋友|同事|同學|人)/u;
const CLAUSE_RE = /[\s，,。．.！!？?；;、~～…]+/u;

export function clausesOf(text: string): string[] {
  return text.split(CLAUSE_RE).filter((clause) => clause.length > 0);
}

export function asksInClause(clause: string): boolean {
  if (/(嗎|呢)$/u.test(clause)) return true;
  if (NOT_ASKING_RE.test(clause)) return false;
  // 句尾「吧」多半是在接話（「妳也太累了吧」），不是在問。
  return ASK_WORD_RE.test(clause) ||
    (isQuestionTextTolerant(clause) && !clause.endsWith("吧"));
}

export function asksSomething(text: string): boolean {
  return /[?？]/u.test(text) || clausesOf(text).some(asksInClause);
}

/**
 * 他這句明白就是在問她（「跑多久」「那間在哪」），打不打問號都一樣。講自己的、轉述別人問的
 * （「客戶一直問我什麼時候交」）不算。
 */
export function plainlyAsks(text: string): boolean {
  return clausesOf(text).some((clause) =>
    asksInClause(clause) && !/我(?!們)|咱|[問說講]/u.test(clause) &&
    Array.from(clause).length <= 14
  );
}

/** 他說的一則，配上她在那之前說的話。 */
export interface UserTurn {
  readonly text: string;
  /** 她在這一則之前說的（中間沒有別的玩家訊息）。 */
  readonly her: string;
}

export function userTurnsOf(turns: readonly PracticeTurn[]): UserTurn[] {
  const out: UserTurn[] = [];
  let her = "";
  for (const turn of turns) {
    if (turn.role === "ai") her = her ? `${her}\n${turn.text}` : turn.text;
    else {
      out.push({ text: turn.text, her });
      her = "";
    }
  }
  return out;
}
