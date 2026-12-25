// 後台登入續期（lib/server/admin-renewal.ts）。
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  clearedLoggedOutMarker,
  clearedLoginCookies,
  loggedOutMarker,
  isLoginTooOld,
  loginCookies,
  readTokenClaims,
  renewIfNeeded,
  revokeLogin,
} from "../admin-renewal.ts";

const NOW = Date.parse("2026-12-26T00:00:00Z");
const MIN = 60_000;
const DAY = 86_400_000;
const THIRTY_DAYS_S = 30 * 24 * 60 * 60;

/** 假的登入憑證：內容照 Supabase 的格式，簽章是假的（這裡不驗簽章）。 */
function token({
  expMs = NOW + 30 * MIN,
  sub = "user-a",
  session = "session-1",
  loginAtMs = NOW - DAY,
  amr,
} = {}) {
  const b64 = (value) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const payload = {
    exp: Math.floor(expMs / 1000),
    sub,
    session_id: session,
    amr: amr !== undefined
      ? amr
      : [{ method: "oauth", timestamp: Math.floor(loginAtMs / 1000) }],
  };
  return `${b64({ alg: "HS256" })}.${b64(payload)}.sig`;
}

function deps(overrides = {}) {
  const calls = [];
  const next = overrides.next ?? token({ expMs: NOW + 60 * MIN });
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
            JSON.stringify({ access_token: next, refresh_token: "new-r" }),
            { status: 200 },
          ),
        );
      },
      ...overrides,
    },
  };
}

test("讀憑證內容：到期、帳號、哪一次登入、登入時間（取最早的驗證）", () => {
  const claims = readTokenClaims(
    token({
      expMs: NOW + 1000,
      amr: [
        { method: "totp", timestamp: Math.floor(NOW / 1000) },
        { method: "oauth", timestamp: Math.floor((NOW - DAY) / 1000) },
      ],
    }),
  );
  assert.deepEqual(claims, {
    expMs: NOW + 1000,
    sub: "user-a",
    sessionId: "session-1",
    loginAtMs: NOW - DAY,
  });
  assert.equal(readTokenClaims(token({ amr: [] })).loginAtMs, null);
  assert.equal(readTokenClaims(token({ amr: "oauth" })).loginAtMs, null);
  assert.equal(
    readTokenClaims(token({ amr: [{ method: "oauth" }, null, "x"] })).loginAtMs,
    null,
  );
  assert.equal(readTokenClaims("abc"), null);
  assert.equal(readTokenClaims("a.b.c"), null);
  assert.equal(readTokenClaims(`x.${btoa("[]")}.y`), null);
  assert.equal(readTokenClaims(`x.${btoa('{"exp":1}')}.y`), null);
  assert.equal(readTokenClaims(token({ sub: "" })), null);
  assert.equal(readTokenClaims(token({ session: "" })), null);
});

test("超過 30 天：每次驗證都要擋；讀不到登入時間不擋（那種憑證不會被續期）", () => {
  assert.equal(isLoginTooOld(token({ loginAtMs: NOW - 29 * DAY }), NOW), false);
  assert.equal(isLoginTooOld(token({ loginAtMs: NOW - 30 * DAY }), NOW), false);
  assert.equal(
    isLoginTooOld(token({ loginAtMs: NOW - 30 * DAY - 1000 }), NOW),
    true,
  );
  assert.equal(isLoginTooOld(token({ amr: [] }), NOW), false);
  assert.equal(isLoginTooOld("garbage", NOW), false);
});

test("憑證還久：照用，不去換", async () => {
  const d = deps();
  const access = token({ expMs: NOW + 30 * MIN });
  assert.deepEqual(
    await renewIfNeeded({ access, refresh: "r" }, d.deps),
    { kind: "keep", accessToken: access },
  );
  assert.equal(d.calls.length, 0);
});

test("憑證快過期或已過期：換新的（同一個人、同一次登入）", async () => {
  for (const expMs of [NOW + MIN, NOW - DAY]) {
    const next = token({ expMs: NOW + 60 * MIN });
    const d = deps({ next });
    const result = await renewIfNeeded(
      { access: token({ expMs }), refresh: "old-r" },
      d.deps,
    );
    assert.deepEqual(result, {
      kind: "renewed",
      accessToken: next,
      refreshToken: "new-r",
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

// 主審第 1 輪 P1：30 天不能靠改 cookie 重新起算。起算時間在簽過名的憑證裡。
test("滿 30 天：不再換，而且沒有任何 cookie 可以改來延長", async () => {
  const d = deps();
  const old = token({ expMs: NOW - 1000, loginAtMs: NOW - 31 * DAY });
  assert.deepEqual(await renewIfNeeded({ access: old, refresh: "r" }, d.deps), {
    kind: "keep",
    accessToken: old,
  });
  // 以前那個登入時間 cookie 就算有人送來，也沒有人讀它。
  assert.deepEqual(
    await renewIfNeeded(
      { access: old, refresh: "r", loginAt: String(NOW) },
      d.deps,
    ),
    { kind: "keep", accessToken: old },
  );
  assert.equal(d.calls.length, 0);
  assert.equal(isLoginTooOld(old, NOW), true);
});

test("讀不到登入時間、登入時間在未來：不續期", async () => {
  const d = deps();
  for (
    const access of [
      token({ expMs: NOW - 1000, amr: [] }),
      token({ expMs: NOW - 1000, loginAtMs: NOW + DAY }),
      "not-a-token",
    ]
  ) {
    assert.deepEqual(await renewIfNeeded({ access, refresh: "r" }, d.deps), {
      kind: "keep",
      accessToken: access,
    });
  }
  assert.equal(d.calls.length, 0);
});

test("沒有登入憑證就是沒登入（只有續期憑證不能換）；沒有續期憑證不換", async () => {
  const d = deps();
  assert.deepEqual(await renewIfNeeded({ refresh: "r" }, d.deps), {
    kind: "none",
  });
  assert.deepEqual(await renewIfNeeded({}, d.deps), { kind: "none" });
  assert.deepEqual(await renewIfNeeded({ access: "" }, d.deps), {
    kind: "none",
  });
  const expired = token({ expMs: NOW - 1000 });
  assert.deepEqual(await renewIfNeeded({ access: expired }, d.deps), {
    kind: "keep",
    accessToken: expired,
  });
  assert.equal(d.calls.length, 0);
});

// 主審第 1 輪 P2：續期憑證是別的帳號或別次登入留下來的，不能讓身分切過去。
test("換回來的不是同一個人或同一次登入：當成沒登入", async () => {
  const mine = token({ expMs: NOW - 1000 });
  for (
    const next of [
      token({ sub: "user-b" }),
      token({ session: "session-2" }),
      "garbage",
    ]
  ) {
    assert.deepEqual(
      await renewIfNeeded({ access: mine, refresh: "r" }, deps({ next }).deps),
      { kind: "mismatch" },
    );
  }
});

test("換不到（被拒、回應不完整、連不上）：不留半套，退回原本的憑證", async () => {
  const expired = token({ expMs: NOW - 1000 });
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
      await renewIfNeeded(
        { access: expired, refresh: "r" },
        deps({ fetchImpl }).deps,
      ),
      { kind: "keep", accessToken: expired },
    );
  }
});

test("ADMIN_V2 開啟：完全不續期", async () => {
  const d = deps({ adminV2: true });
  const expired = token({ expMs: NOW - 1000 });
  assert.deepEqual(
    await renewIfNeeded({ access: expired, refresh: "r" }, d.deps),
    { kind: "keep", accessToken: expired },
  );
  assert.deepEqual(await renewIfNeeded({ refresh: "r" }, d.deps), {
    kind: "none",
  });
  assert.equal(d.calls.length, 0);
});

test("cookie：一次寫整組；沒有續期憑證時把舊的清掉", () => {
  const set = loginCookies({ accessToken: "a", refreshToken: "r" }, true);
  assert.deepEqual(set.map((c) => [c.name, c.value, c.maxAge]), [
    ["vs-admin-access-token", "a", THIRTY_DAYS_S],
    ["vs-admin-refresh-token", "r", THIRTY_DAYS_S],
    ["vs-admin-login-at", "", 0],
  ]);
  for (const c of set) {
    assert.equal(c.httpOnly, true);
    assert.equal(c.secure, true);
    assert.equal(c.sameSite, "lax");
    assert.equal(c.path, "/");
  }
  for (const refreshToken of [undefined, null, ""]) {
    assert.deepEqual(
      loginCookies({ accessToken: "b", refreshToken }, false).map((c) => [
        c.name,
        c.value,
        c.maxAge,
      ]),
      [
        ["vs-admin-access-token", "b", THIRTY_DAYS_S],
        ["vs-admin-refresh-token", "", 0],
        ["vs-admin-login-at", "", 0],
      ],
    );
  }
  const cleared = clearedLoginCookies(false);
  assert.equal(cleared.length, 3);
  for (const c of cleared) {
    assert.equal(c.value, "");
    assert.equal(c.maxAge, 0);
    assert.equal(c.httpOnly, true);
  }
});

function authServer({ revokeStatus = [204], exchange = true } = {}) {
  const calls = [];
  const statuses = [...revokeStatus];
  const fresh = token({ expMs: NOW + 60 * MIN });
  return {
    calls,
    fresh,
    deps: {
      nowMs: NOW,
      supabaseUrl: "https://example.supabase.co",
      anonKey: "anon",
      fetchImpl: (url, init) => {
        const path = String(url).replace("https://example.supabase.co", "");
        calls.push({ path, auth: init.headers.Authorization ?? null });
        if (path.startsWith("/auth/v1/token")) {
          return Promise.resolve(
            exchange
              ? new Response(
                JSON.stringify({ access_token: fresh, refresh_token: "r2" }),
                { status: 200 },
              )
              : new Response("{}", { status: 400 }),
          );
        }
        const status = statuses.length > 1 ? statuses.shift() : statuses[0];
        return status === "throw"
          ? Promise.reject(new Error("down"))
          : Promise.resolve(new Response(null, { status }));
      },
    },
  };
}

test("登出：憑證還有效就直接作廢", async () => {
  const s = authServer();
  const access = token();
  assert.equal(await revokeLogin({ access, refresh: "r" }, s.deps), true);
  assert.deepEqual(s.calls, [
    { path: "/auth/v1/logout?scope=local", auth: `Bearer ${access}` },
  ]);
});

// 主審第 1 輪 P1：登入憑證過期時，以前拿過期的去作廢會被拒絕、卻回報成功。
test("登出：憑證已過期就先換一個有效的再作廢", async () => {
  const s = authServer();
  const expired = token({ expMs: NOW - 1000 });
  assert.equal(await revokeLogin({ access: expired, refresh: "r" }, s.deps), true);
  assert.deepEqual(s.calls.map((c) => c.path), [
    "/auth/v1/token?grant_type=refresh_token",
    "/auth/v1/logout?scope=local",
  ]);
  assert.equal(s.calls[1].auth, `Bearer ${s.fresh}`);
});

test("登出：作廢失敗重試一次；還是失敗就老實回 false", async () => {
  const retry = authServer({ revokeStatus: [500, 204] });
  assert.equal(await revokeLogin({ access: token() }, retry.deps), true);
  assert.equal(retry.calls.length, 2);

  const down = authServer({ revokeStatus: ["throw"] });
  assert.equal(await revokeLogin({ access: token() }, down.deps), false);
  assert.equal(down.calls.length, 2);

  // 過期又換不到：拿原本的試，被拒就是沒確認。
  const stuck = authServer({ revokeStatus: [401], exchange: false });
  assert.equal(
    await revokeLogin(
      { access: token({ expMs: NOW - 1000 }), refresh: "r" },
      stuck.deps,
    ),
    false,
  );
});

test("登出：什麼憑證都沒有，沒有東西要作廢", async () => {
  const s = authServer();
  assert.equal(await revokeLogin({}, s.deps), true);
  assert.equal(s.calls.length, 0);
});

// 主審兩輪擋的順序：續期回應先發出、登出後才抵達，把 cookie 寫了回來。
test("登出標記：那一次登入之後一律不收，晚到的續期回應也救不回來", async () => {
  const expired = token({ expMs: NOW - 1000 });
  const marker = loggedOutMarker(expired, true);
  assert.deepEqual(
    [marker.name, marker.value, marker.maxAge, marker.httpOnly, marker.secure],
    ["vs-admin-logged-out", "session-1", THIRTY_DAYS_S, true, true],
  );

  // 1. 登出前發出的續期成功了，晚到的回應把兩個 cookie 寫回瀏覽器。
  const late = await renewIfNeeded({ access: expired, refresh: "r" }, deps().deps);
  assert.equal(late.kind, "renewed");
  // 2. 下一個請求：cookie 是晚到的那一組，但登出標記還在 → 不收，也不去換。
  for (const access of [late.accessToken, expired]) {
    const d = deps();
    assert.deepEqual(
      await renewIfNeeded(
        { access, refresh: late.refreshToken, loggedOut: marker.value },
        d.deps,
      ),
      { kind: "loggedOut" },
    );
    assert.equal(d.calls.length, 0);
  }
  // 清登入 cookie 不會順手清掉標記。
  assert.equal(
    clearedLoginCookies(true).some((c) => c.name === "vs-admin-logged-out"),
    false,
  );
});

test("登出標記：重新登入是新的一次登入，不受影響；讀不出來的憑證不留標記", async () => {
  const fresh = token({ session: "session-2" });
  assert.deepEqual(
    await renewIfNeeded(
      { access: fresh, refresh: "r", loggedOut: "session-1" },
      deps().deps,
    ),
    { kind: "keep", accessToken: fresh },
  );
  assert.equal(loggedOutMarker("garbage", true), null);
  assert.equal(loggedOutMarker(undefined, true), null);
  const cleared = clearedLoggedOutMarker(false);
  assert.deepEqual([cleared.name, cleared.value, cleared.maxAge], [
    "vs-admin-logged-out",
    "",
    0,
  ]);
});

// 主審第 2 輪：續期不能把 30 天的起算時間往後移。
test("換回來的憑證起算時間變了：當成沒登入", async () => {
  const mine = token({ expMs: NOW - 1000, loginAtMs: NOW - 29 * DAY });
  for (const next of [token({ loginAtMs: NOW }), token({ amr: [] })]) {
    assert.deepEqual(
      await renewIfNeeded({ access: mine, refresh: "r" }, deps({ next }).deps),
      { kind: "mismatch" },
    );
  }
  const same = token({ expMs: NOW + 60 * MIN, loginAtMs: NOW - 29 * DAY });
  assert.equal(
    (await renewIfNeeded(
      { access: mine, refresh: "r" },
      deps({ next: same }).deps,
    )).kind,
    "renewed",
  );
});

test("登出：換回來的是別次登入就不拿它去作廢", async () => {
  const s = authServer();
  // authServer 換回來的是 session-1；原本的登入是 session-9。
  const mine = token({ expMs: NOW - 1000, session: "session-9" });
  await revokeLogin({ access: mine, refresh: "r" }, s.deps);
  const revokes = s.calls.filter((c) => c.path.startsWith("/auth/v1/logout"));
  assert.ok(revokes.length > 0);
  for (const call of revokes) assert.equal(call.auth, `Bearer ${mine}`);
});
