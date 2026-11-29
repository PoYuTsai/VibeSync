// 生活圈名冊的測試（規格 3.3、3.4、4.1、4.2、4.6；純資料）。

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { CIRCLE_DOMAINS } from "./circle_content_types.ts";
import {
  CIRCLE_ARCHETYPE_NAMES,
  CIRCLE_CITY_ACCOUNTS,
  CIRCLE_PASSERSBY,
  circlePasserby,
  isCircleAuthorId,
} from "./circle_roster.ts";
import { NAME_DISPLAY } from "./practice_persona.ts";

const AVATAR_DIR = new URL(
  "../../../assets/images/practice_passersby/",
  import.meta.url,
);

Deno.test("100 位路人、編號依序、男女各 50", () => {
  assertEquals(CIRCLE_PASSERSBY.length, 100);
  CIRCLE_PASSERSBY.forEach((passerby, index) => {
    assertEquals(passerby.id, `pb_${String(index + 1).padStart(3, "0")}`);
  });
  assertEquals(
    CIRCLE_PASSERSBY.filter((passerby) => passerby.gender === "male").length,
    50,
  );
  assertEquals(
    CIRCLE_PASSERSBY.filter((passerby) => passerby.fixed).map((passerby) =>
      passerby.id
    ),
    [
      "pb_001",
      "pb_002",
      "pb_003",
      "pb_004",
      "pb_005",
      "pb_006",
      "pb_007",
      "pb_008",
      "pb_009",
      "pb_010",
      "pb_011",
      "pb_012",
    ],
  );
});

Deno.test("暱稱與帳號名不重複，帳號名只用小寫英數、點與底線", () => {
  const names = new Set(
    CIRCLE_PASSERSBY.map((passerby) => passerby.displayName),
  );
  const handles = new Set(
    [...CIRCLE_PASSERSBY, ...CIRCLE_CITY_ACCOUNTS].map((account) =>
      account.handle
    ),
  );
  assertEquals(names.size, 100);
  assertEquals(handles.size, 106);
  for (const handle of handles) {
    assert(/^[a-z0-9._]{4,30}$/.test(handle), handle);
  }
});

Deno.test("路人暱稱不撞練習室抽卡女孩的名字", () => {
  const girlNames = new Set(
    Object.values(NAME_DISPLAY).map((name) => name.toLowerCase()),
  );
  for (const passerby of CIRCLE_PASSERSBY) {
    assert(
      !girlNames.has(passerby.displayName.toLowerCase()),
      `${passerby.id} ${passerby.displayName}`,
    );
  }
});

Deno.test("年齡帶跟年齡一致，頻率與吐槽程度在規格範圍內", () => {
  for (const passerby of CIRCLE_PASSERSBY) {
    assertEquals(
      passerby.ageBand,
      `${Math.floor(passerby.age / 10) * 10}s`,
      passerby.id,
    );
    assert(passerby.age >= 20 && passerby.age <= 59, passerby.id);
    assert(
      passerby.postRate >= 0.5 && passerby.postRate <= 5,
      `${passerby.id} postRate`,
    );
    assert(
      passerby.replyRate >= 0.3 && passerby.replyRate <= 0.8,
      `${passerby.id} replyRate`,
    );
    assert([0, 1, 2].includes(passerby.snark), `${passerby.id} snark`);
    assert(
      passerby.voice.length > 0 && passerby.bio.length > 0 &&
        passerby.bio.length <= 30,
      `${passerby.id} text`,
    );
  }
});

Deno.test("28 種類型每種男女都有（4.2）", () => {
  const archetypes = Object.keys(CIRCLE_ARCHETYPE_NAMES);
  assertEquals(archetypes.length, 28);
  for (const archetype of archetypes) {
    const genders = new Set(
      CIRCLE_PASSERSBY.filter((passerby) => passerby.archetype === archetype)
        .map((passerby) => passerby.gender),
    );
    assertEquals(genders.size, 2, archetype);
  }
});

Deno.test("每個領域至少 6 位常發者，男女各至少 2 位（4.2 修訂三）", () => {
  for (const domain of CIRCLE_DOMAINS) {
    const posters = CIRCLE_PASSERSBY.filter((passerby) =>
      passerby.interests.includes(domain.code)
    );
    const male = posters.filter((passerby) =>
      passerby.gender === "male"
    ).length;
    assert(posters.length >= 6, `${domain.code} has ${posters.length}`);
    assert(
      male >= 2 && posters.length - male >= 2,
      `${domain.code} gender split ${male}/${posters.length - male}`,
    );
  }
  for (const passerby of CIRCLE_PASSERSBY) {
    assert(
      passerby.interests.length >= 2 && passerby.interests.length <= 4,
      passerby.id,
    );
    assertEquals(
      new Set(passerby.interests).size,
      passerby.interests.length,
      passerby.id,
    );
  }
});

Deno.test("校園題材只給學生：學生都常發 D19，常發 D19 的都是學生", () => {
  for (const passerby of CIRCLE_PASSERSBY) {
    const student = passerby.traits.includes("student");
    assertEquals(passerby.interests.includes("D19"), student, passerby.id);
  }
});

Deno.test("友善邀約只在少數男性路人身上（D11）", () => {
  const inviters = CIRCLE_PASSERSBY.filter((passerby) =>
    passerby.traits.includes("friendly_invite")
  );
  assert(
    inviters.length >= 1 && inviters.length <= 5,
    `inviters ${inviters.length}`,
  );
  for (const passerby of inviters) {
    assertEquals(passerby.gender, "male", passerby.id);
  }
});

Deno.test("頭像：檔名就是 id、圖片都在、種類數量跟授權紀錄一致", async () => {
  const kinds: Record<string, number> = {};
  for (const passerby of CIRCLE_PASSERSBY) {
    assertEquals(passerby.avatar.assetId, passerby.id);
    assert(passerby.avatar.glyph.length === 1, `${passerby.id} glyph`);
    assert(
      /^#[0-9A-F]{6}$/.test(passerby.avatar.colorA) &&
        /^#[0-9A-F]{6}$/.test(passerby.avatar.colorB),
    );
    const stat = await Deno.stat(new URL(`${passerby.id}.jpg`, AVATAR_DIR));
    assert(stat.isFile && stat.size > 0, `${passerby.id}.jpg`);
    kinds[passerby.avatarKind] = (kinds[passerby.avatarKind] ?? 0) + 1;
  }
  assertEquals(kinds, {
    photo: 70,
    anime: 4,
    elder_greeting: 4,
    quote: 4,
    scenery: 5,
    pet: 7,
    meme: 3,
    fake_account: 3,
  });
});

Deno.test("6 個城市帳號，id 以 city_ 開頭，作者 id 查得到", () => {
  assertEquals(CIRCLE_CITY_ACCOUNTS.length, 6);
  for (const account of CIRCLE_CITY_ACCOUNTS) {
    assert(account.id.startsWith("city_"), account.id);
    assert(account.focus.length >= 1, account.id);
    assert(isCircleAuthorId(account.id), account.id);
  }
  assert(isCircleAuthorId("pb_042"));
  assert(!isCircleAuthorId("practice_girl_001"));
  assertEquals(circlePasserby("pb_026")?.displayName, "小晴");
});
