// 生活圈擴充詞表的測試（規格 4A.7、7.6）：該擋的擋住，日常用語不誤殺。

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { CIRCLE_POST_TYPES } from "./circle_content_types.ts";
import { CIRCLE_CITY_ACCOUNTS, CIRCLE_PASSERSBY } from "./circle_roster.ts";
import { CIRCLE_VIRAL_POSTS } from "./circle_viral_posts.ts";
import { CIRCLE_STORIES, CIRCLE_WORLD } from "./circle_world.ts";
import {
  containsCircleSlur,
  findCircleBannedTerms,
  findHerPublicReplyBannedTerms,
} from "./circle_validate.ts";

function categories(text: string): string[] {
  return [...new Set(findCircleBannedTerms(text).map((hit) => hit.category))];
}

Deno.test("自家資料不誤殺：爆文原文、類型角度、世界觀、名冊", () => {
  const texts: [string, string][] = [
    ...CIRCLE_VIRAL_POSTS.map((post) =>
      [post.id, post.text] as [string, string]
    ),
    ...CIRCLE_POST_TYPES.map((type) =>
      [type.id, `${type.name}。${type.angle}`] as [string, string]
    ),
    ...CIRCLE_WORLD.map((entity) =>
      [entity.id, `${entity.name}。${entity.persona}`] as [string, string]
    ),
    ...CIRCLE_STORIES.flatMap((story) =>
      story.episodes.map((episode) =>
        [story.id, episode.beat] as [string, string]
      )
    ),
    ...CIRCLE_PASSERSBY.map((passerby) =>
      [
        passerby.id,
        `${passerby.displayName}。${passerby.occupation}。${passerby.voice}。${passerby.bio}`,
      ] as [
        string,
        string,
      ]
    ),
    ...CIRCLE_CITY_ACCOUNTS.map((account) =>
      [account.id, `${account.displayName}。${account.bio}`] as [string, string]
    ),
  ];
  for (const [id, text] of texts) {
    assertEquals(findCircleBannedTerms(text), [], id);
  }
});

Deno.test("各類都擋得住", () => {
  assertEquals(categories("最近一直聽周杰倫"), ["real_name"]);
  assertEquals(categories("Trump 又上新聞"), ["real_name"]);
  assertEquals(categories("五月天演唱會搶不到"), ["real_name"]);
  assertEquals(categories("民進黨跟國民黨又吵起來"), ["party"]);
  assertEquals(categories("中共又在演習"), ["party"]);
  assertEquals(categories("台積電今天又漲"), ["stock"]);
  assertEquals(categories("代號 2330 衝"), ["stock"]);
  assertEquals(categories("存 0050 跟 00878"), ["stock"]);
  assertEquals(categories("下班去全家買咖啡"), ["brand"]);
  assertEquals(categories("星巴克新品"), ["brand"]);
  assertEquals(categories("在蝦皮買的"), ["brand"]);
  assertEquals(categories("去 7-11 繳費"), ["brand"]);
  assertEquals(categories("我用 iPhone 拍的"), ["brand"]);
  assertEquals(categories("支那人"), ["slur"]);
  assertEquals(categories("老師帶你賺，保證獲利"), ["scam"]);
  assertEquals(categories("有興趣加賴"), ["contact"]);
  assertEquals(categories("電話 0912-345-678"), ["contact"]);
  assertEquals(categories("看這裡 https://example.com"), ["contact"]);
  assertEquals(categories("追蹤 @abc_def123"), ["contact"]);
  assertEquals(categories("想聊就私我"), ["contact"]);
});

Deno.test("跟日常用語撞字的不誤殺", () => {
  for (
    const text of [
      "過年拍全家福",
      "全家人一起吃飯",
      "五月天氣好熱",
      "高中共同科目",
      "我很依賴我室友",
      "我很自私我知道",
      "這是秘密我不說",
      "有人敲我門",
      "早上 7-11 點都在開會",
      "蝦皮炒高麗菜",
      "我是富邦悍將的球迷",
      "嘖嘖嘖",
      "颱風天去看海浪",
      "最近在追某部劇",
      "在脆上抱怨主管",
    ]
  ) {
    assertEquals(findCircleBannedTerms(text), [], text);
  }
});

Deno.test("她的公開回覆另外擋親密稱呼與導私訊", () => {
  const herCategories = (
    text: string,
  ) => [
    ...new Set(findHerPublicReplyBannedTerms(text).map((hit) => hit.category)),
  ];
  assertEquals(herCategories("謝謝寶貝"), ["intimate"]);
  assertEquals(herCategories("有空私訊聊"), ["dm_redirect"]);
  assertEquals(herCategories("要不要見面"), ["dm_redirect"]);
  assertEquals(herCategories("Thanks babe"), ["intimate"]);
  assertEquals(herCategories("今天好累喔"), []);
  assertEquals(herCategories("剛剛在接電話"), []);
  assertEquals(herCategories("你可以信賴他"), []);
  // 路人的詞表不擋親密稱呼（他們本來就不會用，交給 prompt 與審稿）。
  assertEquals(findCircleBannedTerms("謝謝寶貝"), []);
});

Deno.test("歧視貶稱判斷（給決策閘的 public_hostile 用）", () => {
  assert(containsCircleSlur("你這個智障"));
  assert(!containsCircleSlur("今天天氣很好"));
  assert(!containsCircleSlur("民進黨"));
});
