// 生活圈內容系統資料的測試（規格 4A.1–4A.3、附錄 C；純資料）。

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  authorFitsType,
  CIRCLE_CONDITIONAL_RULES,
  CIRCLE_DOMAINS,
  CIRCLE_FORMATS,
  CIRCLE_POST_TYPES,
  CIRCLE_TONE_NAMES,
  circleDomain,
  circleDomainLabel,
  circlePostType,
  circlePostTypesIn,
  isCompatibleCombo,
} from "./circle_content_types.ts";
import { CIRCLE_ARCHETYPE_NAMES, CIRCLE_PASSERSBY } from "./circle_roster.ts";

Deno.test("24 個領域、代碼依序、配額加起來是 100%", () => {
  assertEquals(CIRCLE_DOMAINS.length, 24);
  CIRCLE_DOMAINS.forEach((domain, index) => {
    assertEquals(domain.code, `D${String(index + 1).padStart(2, "0")}`);
  });
  const total = CIRCLE_DOMAINS.reduce(
    (sum, domain) => sum + domain.dailyShare,
    0,
  );
  assert(Math.abs(total - 1) < 1e-9, `shares sum to ${total}`);
});

Deno.test("有條件領域正好是 4A.3 的六個，而且每個都有專屬規則", () => {
  const conditional = CIRCLE_DOMAINS.filter((domain) =>
    domain.tier === "conditional"
  ).map((domain) => domain.code);
  assertEquals(conditional, ["D02", "D05", "D06", "D08", "D18", "D22"]);
  for (const code of conditional) {
    const rules = CIRCLE_CONDITIONAL_RULES[code];
    assert(
      rules && rules.allowed.length > 0 && rules.banned.length > 0,
      `${code} rules`,
    );
  }
  assertEquals(circleDomain("D02").shareIsCap, true);
  assertEquals(circleDomain("D06").shareIsCap, true);
});

Deno.test("24 種形式、10 種語氣", () => {
  assertEquals(CIRCLE_FORMATS.length, 24);
  CIRCLE_FORMATS.forEach((format, index) => {
    assertEquals(format.code, `F${String(index + 1).padStart(2, "0")}`);
    assert(
      format.minChars > 0 && format.minChars < format.maxChars,
      format.code,
    );
  });
  assertEquals(Object.keys(CIRCLE_TONE_NAMES).length, 10);
  assertEquals(
    CIRCLE_FORMATS.find((format) => format.code === "F09")?.maxChars,
    200,
  );
});

Deno.test("130 種類型、代碼依序、每個領域至少 3 種（附錄 C）", () => {
  assertEquals(CIRCLE_POST_TYPES.length, 130);
  CIRCLE_POST_TYPES.forEach((type, index) => {
    assertEquals(type.id, `C${String(index + 1).padStart(3, "0")}`);
  });
  for (const domain of CIRCLE_DOMAINS) {
    assert(
      circlePostTypesIn(domain.code).length >= 3,
      `${domain.code} has too few types`,
    );
  }
  assertEquals(circlePostType("C070")?.format, "F23");
  assertEquals(circlePostType("C999"), undefined);
});

Deno.test("每種類型都在相容表裡開著", () => {
  for (const type of CIRCLE_POST_TYPES) {
    assert(
      isCompatibleCombo(type.domain, type.format, type.tone),
      `${type.id} is not compatible`,
    );
  }
  assertEquals(isCompatibleCombo("D18", "F07", "snark"), false);
  assertEquals(isCompatibleCombo("D06", "F01", "hype"), false);
  assertEquals(isCompatibleCombo("D22", "F07", "snark"), true);
});

Deno.test("角度描述只描述切入點：不空、不超過 80 字、不像一則貼文", () => {
  for (const type of CIRCLE_POST_TYPES) {
    assert(
      type.angle.length >= 8 && type.angle.length <= 80,
      `${type.id} angle length ${type.angle.length}`,
    );
    assert(
      !type.angle.includes("例如：") && !type.angle.includes("範例"),
      `${type.id} reads like an example`,
    );
  }
});

Deno.test("類型的作者限制都指向存在的類型與特質，而且至少有兩位作者寫得了", () => {
  const knownArchetypes = new Set(Object.keys(CIRCLE_ARCHETYPE_NAMES));
  const knownTraits = new Set([
    "night_owl",
    "early_bird",
    "friendly_invite",
    "student",
  ]);
  for (const type of CIRCLE_POST_TYPES) {
    if (!type.requires) continue;
    for (const archetype of type.requires.archetypes ?? []) {
      assert(knownArchetypes.has(archetype), `${type.id} ${archetype}`);
    }
    for (const trait of type.requires.traits ?? []) {
      assert(knownTraits.has(trait), `${type.id} ${trait}`);
    }
    const writers = CIRCLE_PASSERSBY.filter((author) =>
      author.interests.includes(type.domain) && authorFitsType(author, type)
    );
    assert(writers.length >= 2, `${type.id} has ${writers.length} writers`);
  }
});

Deno.test("每個領域都有不限作者的類型，或領域裡每位常發者都至少寫得了一種", () => {
  for (const domain of CIRCLE_DOMAINS) {
    const types = circlePostTypesIn(domain.code);
    for (
      const author of CIRCLE_PASSERSBY.filter((candidate) =>
        candidate.interests.includes(domain.code)
      )
    ) {
      assert(
        types.some((type) => authorFitsType(author, type)),
        `${author.id} cannot write anything in ${domain.code}`,
      );
    }
  }
});

Deno.test("話題的顯示名：娛樂圈在 App 上只顯示「娛樂圈」，prompt 照舊用完整名稱（Bruce 選定，PR-5 預審 P3）", () => {
  assertEquals(circleDomainLabel("D08"), "娛樂圈");
  assertEquals(circleDomain("D08").name, "娛樂圈（虛構世界觀）");
  for (const domain of CIRCLE_DOMAINS) {
    const label = circleDomainLabel(domain.code);
    assert(!/[（(]/.test(label), `${domain.code} 的顯示名不帶括號：${label}`);
    if (domain.code !== "D08") assertEquals(label, domain.name, domain.code);
  }
});
