// 後台登入續期（lib/server/admin-renewal.ts）。
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  accessTokenExpiresAtMs,
  clearedLoginCookies,
  loginCookies,
  remainingLoginSeconds,
  renewIfNeeded,
  revokeSupabaseSession,
} from "../admin-renewal.ts";

const NOW = Date.parse("2026-12-26T00:00:00Z");
const DAY = 86_400_000;
const THIRTY_DAYS_S = 30 * 24 * 60 * 60;

function token(expMs) {
  const b64 = (value) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${b64({ alg: "HS256" })}.${
    b64({ exp: Math.floor(expMs / 1000), sub: "u" })
  }.sig`;
}

function deps(overrides = {}) {
  const calls = [];
  return {
    calls,
    deps: {
      nowMs: NOW,
      supabaseUrl: "https://example.supabase.co",
      anonKey: "anon",
      adminV2: false,
      fetchImpl: (url, init) => {
        calls.push({ url: String(url), init });
        return Promise.resolve(
          new Response(
            JSON.stringify({ access_token: "new-a", refresh_token: "new-r" }),
            { status: 200 },
          ),
        );
      },
      ...overrides,
    },
  };
}

test("讀憑證到期時間：正常、壞掉、沒有 exp", () => {
  assert.equal(accessTokenExpiresAtMs(token(NOW + 1000)), NOW + 1000);
  assert.equal(accessTokenExpiresAtMs("abc"), null);
  assert.equal(accessTokenExpiresAtMs("a.b.c"), null);
  assert.equal(accessTokenExpiresAtMs(`x.${btoa("{}")}.y`), null);
  assert.equal(accessTokenExpiresAtMs(`x.${btoa('{"exp":"1"}')}.y`), null);
});

test("這次登入還剩多久：從登入起算 30 天，不認壞掉或未來的登入時間", () => {
  assert.equal(remainingLoginSeconds(String(NOW), NOW), THIRTY_DAYS_S);
  assert.equal(
    remainingLoginSeconds(String(NOW - 29 * DAY), NOW),
    24 * 60 * 60,
  );
  assert.equal(remainingLoginSeconds(String(NOW - 30 * DAY), NOW), 0);
  assert.equal(remainingLoginSeconds(String(NOW - 31 * DAY), NOW), 0);
  assert.equal(remainingLoginSeconds(undefined, NOW), 0);
  assert.equal(remainingLoginSeconds("", NOW), 0);
  assert.equal(remainingLoginSeconds("abc", NOW), 0);
  assert.equal(remainingLoginSeconds("-5", NOW), 0);
  assert.equal(remainingLoginSeconds(String(NOW + DAY), NOW), 0);
});

test("憑證還久：照用，不去換", async () => {
  const d = deps();
  const access = token(NOW + 30 * 60 * 1000);
  const result = await renewIfNeeded(
    { access, refresh: "r", loginAt: String(NOW - DAY) },
    d.deps,
  );
  assert.deepEqual(result, { kind: "keep", accessToken: access });
  assert.equal(d.calls.length, 0);
});

test("憑證快過期或已過期：換新的，期限不往後延", async () => {
  for (const expMs of [NOW + 60_000, NOW - DAY]) {
    const d = deps();
    const loginAt = String(NOW - 10 * DAY);
    const result = await renewIfNeeded(
      { access: token(expMs), refresh: "old-r", loginAt },
      d.deps,
    );
    assert.deepEqual(result, {
      kind: "renewed",
      accessToken: "new-a",
      refreshToken: "new-r",
      loginAt,
      maxAgeSeconds: 20 * 24 * 60 * 60,
    });
    assert.equal(d.calls.length, 1);
    assert.equal(
      d.calls[0].url,
      "https://example.supabase.co/auth/v1/token?grant_type=refresh_token",
    );
    assert.equal(d.calls[0].init.headers.apikey, "anon");
    assert.deepEqual(JSON.parse(d.calls[0].init.body), {
      refresh_token: "old-r",
    });
  }
});

test("登入憑證的 cookie 不見了但續期憑證還在：一樣換得到", async () => {
  const d = deps();
  const result = await renewIfNeeded(
    { refresh: "r", loginAt: String(NOW - DAY) },
    d.deps,
  );
  assert.equal(result.kind, "renewed");
});

test("滿 30 天：不再換；沒有登入憑證就是沒登入", async () => {
  const d = deps();
  const expired = token(NOW - 1000);
  assert.deepEqual(
    await renewIfNeeded(
      { access: expired, refresh: "r", loginAt: String(NOW - 30 * DAY) },
      d.deps,
    ),
    { kind: "keep", accessToken: expired },
  );
  assert.deepEqual(
    await renewIfNeeded(
      { refresh: "r", loginAt: String(NOW - 31 * DAY) },
      d.deps,
    ),
    { kind: "none" },
  );
  assert.equal(d.calls.length, 0);
});

test("沒有續期憑證、沒有登入時間：不換", async () => {
  const d = deps();
  const expired = token(NOW - 1000);
  assert.deepEqual(await renewIfNeeded({ access: expired }, d.deps), {
    kind: "keep",
    accessToken: expired,
  });
  assert.deepEqual(
    await renewIfNeeded({ access: expired, refresh: "r" }, d.deps),
    { kind: "keep", accessToken: expired },
  );
  assert.deepEqual(await renewIfNeeded({}, d.deps), { kind: "none" });
  assert.deepEqual(await renewIfNeeded({ access: "" }, d.deps), {
    kind: "none",
  });
  assert.equal(d.calls.length, 0);
});

test("換不到（被拒、回應不完整、連不上）：不留半套，退回原本的憑證", async () => {
  const expired = token(NOW - 1000);
  const cookies = { access: expired, refresh: "r", loginAt: String(NOW) };
  const failures = [
    () => Promise.resolve(new Response("{}", { status: 400 })),
    () =>
      Promise.resolve(
        new Response(JSON.stringify({ access_token: "a" }), { status: 200 }),
      ),
    () =>
      Promise.resolve(
        new Response(JSON.stringify({ access_token: "", refresh_token: "r" }), {
          status: 200,
        }),
      ),
    () => Promise.resolve(new Response("not json", { status: 200 })),
    () => Promise.reject(new Error("network")),
  ];
  for (const fetchImpl of failures) {
    assert.deepEqual(
      await renewIfNeeded(cookies, deps({ fetchImpl }).deps),
      { kind: "keep", accessToken: expired },
    );
    assert.deepEqual(
      await renewIfNeeded(
        { refresh: "r", loginAt: String(NOW) },
        deps({ fetchImpl }).deps,
      ),
      { kind: "none" },
    );
  }
});

test("ADMIN_V2 開啟：完全不續期", async () => {
  const d = deps({ adminV2: true });
  const expired = token(NOW - 1000);
  assert.deepEqual(
    await renewIfNeeded(
      { access: expired, refresh: "r", loginAt: String(NOW) },
      d.deps,
    ),
    { kind: "keep", accessToken: expired },
  );
  assert.deepEqual(
    await renewIfNeeded({ refresh: "r", loginAt: String(NOW) }, d.deps),
    { kind: "none" },
  );
  assert.equal(d.calls.length, 0);
});

test("cookie：三個都是 httpOnly、同站、同一個壽命；清除時壽命 0", () => {
  const set = loginCookies(
    { accessToken: "a", refreshToken: "r", loginAt: "123" },
    500,
    true,
  );
  assert.deepEqual(set.map((c) => [c.name, c.value]), [
    ["vs-admin-access-token", "a"],
    ["vs-admin-refresh-token", "r"],
    ["vs-admin-login-at", "123"],
  ]);
  for (const c of set) {
    assert.equal(c.httpOnly, true);
    assert.equal(c.secure, true);
    assert.equal(c.sameSite, "lax");
    assert.equal(c.path, "/");
    assert.equal(c.maxAge, 500);
  }
  const cleared = clearedLoginCookies(false);
  assert.equal(cleared.length, 3);
  for (const c of cleared) {
    assert.equal(c.value, "");
    assert.equal(c.maxAge, 0);
    assert.equal(c.httpOnly, true);
    assert.equal(c.secure, false);
  }
});

test("登出：請 Supabase 作廢這次登入；失敗不拋", async () => {
  const calls = [];
  const ok = await revokeSupabaseSession("tok", {
    supabaseUrl: "https://example.supabase.co",
    anonKey: "anon",
    fetchImpl: (url, init) => {
      calls.push({ url: String(url), init });
      return Promise.resolve(new Response(null, { status: 204 }));
    },
  });
  assert.equal(ok, true);
  assert.equal(
    calls[0].url,
    "https://example.supabase.co/auth/v1/logout?scope=local",
  );
  assert.equal(calls[0].init.headers.Authorization, "Bearer tok");
  assert.equal(
    await revokeSupabaseSession("tok", {
      supabaseUrl: "https://example.supabase.co",
      anonKey: "anon",
      fetchImpl: () => Promise.reject(new Error("down")),
    }),
    false,
  );
});
