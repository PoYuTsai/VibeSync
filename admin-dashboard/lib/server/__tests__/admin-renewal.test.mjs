// 後台登入續期（lib/server/admin-renewal.ts）。
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  clearedLoginCookies,
  renewedCookies,
  isLoginTooOld,
  loginCookies,
  readTokenClaims,
  renewIfNeeded as renewIfNeededRaw,
  revokeLogin,
} from "../admin-renewal.ts";

// 大部分測試都是「這台裝置目前允許的就是 session-1」；要測別的情況時自己帶 current。
const renewIfNeeded = (cookies, deps) =>
  renewIfNeededRaw({ current: "session-1", ...cookies }, deps);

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

test("cookie：正式登入一次寫整組；沒有續期憑證時把舊的清掉", () => {
  const access = token();
  const set = loginCookies({ accessToken: access, refreshToken: "r" }, true);
  assert.deepEqual(set.map((c) => [c.name, c.value, c.maxAge]), [
    ["vs-admin-access-token", access, THIRTY_DAYS_S],
    ["vs-admin-refresh-token", "r", THIRTY_DAYS_S],
    ["vs-admin-session", "session-1", THIRTY_DAYS_S],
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
      loginCookies({ accessToken: access, refreshToken }, false).map((c) => [
        c.name,
        c.value,
        c.maxAge,
      ]),
      [
        ["vs-admin-access-token", access, THIRTY_DAYS_S],
        ["vs-admin-refresh-token", "", 0],
        ["vs-admin-session", "session-1", THIRTY_DAYS_S],
        ["vs-admin-login-at", "", 0],
      ],
    );
  }
  const cleared = clearedLoginCookies(false);
  assert.equal(cleared.length, 4);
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

// 這台裝置「目前允許的是哪一次登入」：只有正式登入會寫，續期不會。
test("cookie：續期只寫兩個憑證，不能建立或恢復「目前允許的登入」", () => {
  assert.deepEqual(
    renewedCookies({ accessToken: "a", refreshToken: "r" }, true).map((c) => [
      c.name,
      c.value,
      c.maxAge,
      c.httpOnly,
    ]),
    [
      ["vs-admin-access-token", "a", THIRTY_DAYS_S, true],
      ["vs-admin-refresh-token", "r", THIRTY_DAYS_S, true],
    ],
  );
  const login = loginCookies({ accessToken: token(), refreshToken: "r" }, true);
  assert.deepEqual(
    login.find((c) => c.name === "vs-admin-session").value,
    "session-1",
  );
  assert.ok(
    clearedLoginCookies(true).some((c) =>
      c.name === "vs-admin-session" && c.maxAge === 0
    ),
  );
});

/** 假瀏覽器：照順序套用伺服器回應裡的 cookie。 */
function browser() {
  const jar = new Map();
  return {
    apply(cookies) {
      for (const c of cookies) {
        if (c.maxAge === 0 || c.value === "") jar.delete(c.name);
        else jar.set(c.name, c.value);
      }
    },
    values() {
      return {
        access: jar.get("vs-admin-access-token"),
        refresh: jar.get("vs-admin-refresh-token"),
        current: jar.get("vs-admin-session"),
      };
    },
  };
}

// 主審前兩輪擋的順序：續期回應先發出、登出後才抵達，把憑證寫了回來。
test("登出後晚到的續期回應：憑證寫回來了也進不來", async () => {
  const b = browser();
  const expired = token({ expMs: NOW - 1000 });
  b.apply(loginCookies({ accessToken: expired, refreshToken: "r" }, true));
  const late = await renewIfNeededRaw(b.values(), deps().deps);
  assert.equal(late.kind, "renewed");
  b.apply(clearedLoginCookies(true)); // 登出（不管 Supabase 作廢有沒有成功）
  b.apply(renewedCookies(late, true)); // 晚到的續期回應
  assert.ok(b.values().access);
  const d = deps();
  assert.deepEqual(await renewIfNeededRaw(b.values(), d.deps), {
    kind: "notCurrent",
  });
  assert.equal(d.calls.length, 0);
});

// 主審獨立分支第 1 輪情境 A：別的請求先把 cookie 清掉，登出時伺服器收不到憑證。
test("cookie 先被清掉、再登出、續期回應最後才到：進不來", async () => {
  const b = browser();
  const expired = token({ expMs: NOW - 1000 });
  b.apply(loginCookies({ accessToken: expired, refreshToken: "r" }, true));
  const late = await renewIfNeededRaw(b.values(), deps().deps);
  b.apply(clearedLoginCookies(true)); // 另一筆請求驗證失敗，清 cookie
  b.apply(clearedLoginCookies(true)); // 登出：手上沒有憑證，照樣清
  b.apply(renewedCookies(late, true));
  assert.deepEqual(await renewIfNeededRaw(b.values(), deps().deps), {
    kind: "notCurrent",
  });
});

// 主審獨立分支第 1 輪情境 B：A 登出、B 登入之後，A 的續期回應才到。
test("換人登入後，上一個人晚到的續期回應切不回去", async () => {
  const b = browser();
  const a = token({ expMs: NOW - 1000, sub: "user-a", session: "session-a" });
  b.apply(loginCookies({ accessToken: a, refreshToken: "ra" }, true));
  const next = token({ sub: "user-a", session: "session-a" });
  const late = await renewIfNeededRaw(b.values(), deps({ next }).deps);
  assert.equal(late.kind, "renewed");
  b.apply(clearedLoginCookies(true)); // A 登出
  const bToken = token({ sub: "user-b", session: "session-b" });
  b.apply(loginCookies({ accessToken: bToken, refreshToken: "rb" }, true));
  assert.deepEqual(await renewIfNeededRaw(b.values(), deps().deps), {
    kind: "keep",
    accessToken: bToken,
  });
  b.apply(renewedCookies(late, true)); // A 的續期回應晚到，蓋掉 B 的憑證
  assert.deepEqual(await renewIfNeededRaw(b.values(), deps().deps), {
    kind: "notCurrent",
  });
  // B 再登出之後也一樣。
  b.apply(clearedLoginCookies(true));
  b.apply(renewedCookies(late, true));
  assert.deepEqual(await renewIfNeededRaw(b.values(), deps().deps), {
    kind: "notCurrent",
  });
});

test("沒有「目前允許的登入」或對不上：不收也不去換；讀不出內容的憑證不留續期憑證", async () => {
  const d = deps();
  const mine = token({ expMs: NOW - 1000 });
  for (const current of [undefined, "", "session-2"]) {
    assert.deepEqual(
      await renewIfNeededRaw({ access: mine, refresh: "r", current }, d.deps),
      { kind: "notCurrent" },
    );
  }
  assert.equal(d.calls.length, 0);
  assert.deepEqual(
    loginCookies({ accessToken: "garbage", refreshToken: "r" }, true).map((
      c,
    ) => [c.name, c.value]),
    [
      ["vs-admin-access-token", "garbage"],
      ["vs-admin-refresh-token", ""],
      ["vs-admin-session", ""],
      ["vs-admin-login-at", ""],
    ],
  );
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
