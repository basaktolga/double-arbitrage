import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server.mjs";
import { demoFetch } from "../lib/demo.mjs";
import { clearRegistryCache } from "../lib/scanner.mjs";

async function start(env, fetchImpl) {
  clearRegistryCache();
  const app = createApp({ env: { NODE_ENV: "test", ...env }, fetchImpl, tickMs: 0 });
  await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = (path, { method = "GET", key, body, headers = {} } = {}) =>
    fetch(base + path, {
      method,
      headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...(body ? { "content-type": "application/json" } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
  return { app, base, call };
}

const waitIdle = async (app) => {
  for (let i = 0; i < 200 && app.state.running; i++) await new Promise((r) => setTimeout(r, 25));
};

test("demo mode end to end: auth, scan, boosted arbs, settings, doctor", async () => {
  const { app, call } = await start({ DEMO: "1", APP_PASSWORD: "pw", UPLOAD_KEY: "up", BOOKMAKERS: "stake,pinnacle,bet365", SPORTS: "10,11" });
  try {
    assert.equal((await call("/healthz")).status, 200);
    assert.equal((await call("/api/state")).status, 401);
    assert.equal((await call("/api/state", { key: "nope" })).status, 401);
    const page = await call("/");
    assert.match(await page.text(), /<title>/);
    assert.equal((await call("/../server.mjs")).status, 404);

    const s = await call("/api/scan", { method: "POST", key: "pw" });
    assert.equal(s.status, 202);
    await waitIdle(app);
    const st = await (await call("/api/state", { key: "pw" })).json();
    assert.ok(st.scan.stats.fixtures > 0, "fixtures scanned");
    assert.ok(st.scan.stats.fixturesWithOdds > 0, "odds fetched");
    assert.ok(st.window.until > Date.now(), "keep-alive window opened");
    assert.ok(st.boostedChecks.length >= 2, "boosted selections compared");
    // Every check is a market containing a boosted outcome (another book may still beat the boost)
    assert.ok(st.boostedChecks.every((c) => c.legs.length === 0 || c.boostedMarket));
    assert.ok(st.unmatchedBoosted.some((u) => /multi/.test(u.reason)));
    for (const a of st.arbs) {
      assert.ok(a.profitPct > 0);
      assert.ok(Math.abs(a.legs.reduce((x, l) => x + l.share, 0) - 1) < 1e-6);
      // Single-book results are only allowed when flagged (Stake boosts on both sides)
      assert.ok(new Set(a.legs.map((l) => l.book.replace(" ★", ""))).size >= 2 || a.sameBook === true);
    }
    assert.ok(st.health.some((h) => h.source === "oddspapi" && /Demo/.test(h.title)));

    // Settings edit
    const set = await (await call("/api/settings", { method: "POST", key: "pw", body: { minProfit: 2.5, sports: "11" } })).json();
    assert.equal(set.settings.minProfit, 2.5);
    assert.deepEqual(set.settings.sports, [11]);

    // Uploads: upload key works, password works, wrong key fails
    assert.equal((await call("/api/stake/upload", { method: "POST", key: "wrong", body: { items: [] } })).status, 401);
    const up = await call("/api/stake/upload", { method: "POST", headers: { "x-upload-key": "up" }, body: { items: [{ label: "Boston Celtics", match: "Boston Celtics vs Miami Heat", category: "basketball", oldOdds: 1.8, newOdds: 2.4 }] } });
    assert.equal((await up.json()).count, 1);
    await waitIdle(app);
    const lu = await call("/api/local/upload", { method: "POST", key: "up", body: { scrapedAt: Date.now(), arbs: [{ match: "A vs B", market: "Total Corners", line: 9.5, over_book: "bwin", over_odds: 2.1, under_book: "bson", under_odds: 2.05 }] } });
    assert.equal((await lu.json()).count, 1);
    const st2 = await (await call("/api/state", { key: "pw" })).json();
    assert.equal(st2.boosted.count, 1);
    assert.ok(st2.arbs.some((a) => a.source === "local"));

    // Doctor without an Anthropic key: rule checks + clear message
    const doc = await (await call("/api/doctor", { method: "POST", key: "pw" })).json();
    assert.ok(Array.isArray(doc.checks) && doc.checks.length);
    assert.match(doc.doctor.text, /ANTHROPIC_API_KEY/);

    // Window stop
    const w = await (await call("/api/window", { method: "POST", key: "pw", body: { action: "stop" } })).json();
    assert.equal(w.window.until, 0);

    // Bad JSON
    const bad = await fetch(`http://127.0.0.1:${app.server.address().port}/api/settings`, { method: "POST", headers: { authorization: "Bearer pw" }, body: "{nope" });
    assert.equal(bad.status, 400);
  } finally {
    app.close();
  }
});

test("no password configured → API disabled", async () => {
  const { app, call } = await start({}, demoFetch());
  try {
    assert.equal((await call("/api/state", { key: "" })).status, 503);
  } finally {
    app.close();
  }
});

test("real-mode errors surface: 401 key, unknown slugs, self-ping and alerts", async () => {
  const pings = [];
  const ntfy = [];
  const fake = demoFetch();
  let keyOk = false;
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL(url);
    if (u.host === "ntfy.sh") {
      ntfy.push(opts);
      return new Response("ok");
    }
    if (u.host === "me.example") {
      pings.push(url);
      return new Response("ok");
    }
    if (u.host === "v5.oddspapi.io") {
      if (!keyOk) return new Response(JSON.stringify({ error: 401, code: "invalid_api_key", message: "invalid apiKey" }), { status: 401 });
      return fake(url);
    }
    throw new Error("unexpected " + url);
  };
  const { app, call } = await start(
    { APP_PASSWORD: "pw", ODDSPAPI_KEY: "k", BOOKMAKERS: "stake,pinnacle,notabook", SPORTS: "11", NTFY_TOPIC: "t", MIN_PROFIT: "0", RENDER_EXTERNAL_URL: "https://me.example" },
    fetchImpl,
  );
  try {
    await call("/api/scan", { method: "POST", key: "pw" });
    await waitIdle(app);
    let st = await (await call("/api/state", { key: "pw" })).json();
    assert.ok(st.scan.errors.some((e) => e.status === 401));
    assert.ok(st.health.some((h) => h.level === "error" && /401/.test(h.title)));

    keyOk = true;
    app.state.knownBooks = null;
    app.state.lastScan.startedAt = 0;
    // timer path: tick() pings self once the interval has passed and rescans
    app.state.lastPingAt = 0;
    app.state.window.until = Date.now() + 60_000;
    app.state.lastPingAt = Date.now() - 11 * 60_000;
    await app.tick();
    await waitIdle(app);
    assert.equal(pings.length, 1);
    st = await (await call("/api/state", { key: "pw" })).json();
    assert.ok(st.health.some((h) => /Unknown bookmaker slug: notabook/.test(h.title)));
    assert.ok(st.scan.stats.fixturesWithOdds > 0);
    if (st.arbs.length) assert.ok(ntfy.length >= 1, "alert sent for arbs ≥ MIN_PROFIT");
  } finally {
    app.close();
  }
});

test("site feeds: upload two books, cross-site arb in /api/state, 401 on a bad key, alerts", async () => {
  const ntfy = [];
  const fetchImpl = async (url, opts = {}) => {
    if (new URL(url).host === "ntfy.sh") {
      ntfy.push(opts);
      return new Response("ok");
    }
    throw new Error("unexpected " + url);
  };
  const { app, call } = await start({ APP_PASSWORD: "pw", UPLOAD_KEY: "up", NTFY_TOPIC: "t", MIN_PROFIT: "1", POLY_OFFLINE: "1" }, fetchImpl);
  const st = Math.floor(Date.now() / 1000) + 4 * 3600;
  const hep = { book: "HepBet", scrapedAt: Date.now(), events: [{ sport: "soccer", home: "Galatasaray", away: "Fenerbahçe", startTime: st, markets: [
    { type: "1x2", prices: { "1": 2.6, X: 3.3, "2": 2.7 } },
    { type: "totals", line: 2.5, prices: { over: 1.8, under: 1.95 } },
  ] }] };
  const stake = { book: "stake", scrapedAt: Date.now(), events: [{ sport: "soccer", match: "Fenerbahce SK - Galatasaray SK", startTime: st + 600, markets: [
    { type: "1x2", prices: { "1": 3.1, X: 3.6, "2": 2.3 } },
    { type: "totals", line: 2.5, prices: { over: 1.85, under: 1.9 } },
  ] }] };
  try {
    assert.equal((await call("/api/feed/upload", { method: "POST", key: "wrong", body: hep })).status, 401);
    assert.equal((await call("/api/feed/upload", { method: "POST", body: hep })).status, 401);
    const bad = await call("/api/feed/upload", { method: "POST", key: "up", body: { events: [] } });
    assert.equal(bad.status, 400);

    const r1 = await (await call("/api/feed/upload", { method: "POST", key: "up", body: hep })).json();
    assert.deepEqual([r1.ok, r1.book, r1.events], [true, "hepbet", 1]);
    let state = await (await call("/api/state", { key: "pw" })).json();
    assert.equal(state.arbs.filter((a) => a.source === "feed").length, 0, "one book alone is never an arb");

    const r2 = await (await call("/api/feed/upload", { method: "POST", headers: { "x-upload-key": "up" }, body: stake })).json();
    assert.equal(r2.book, "stake");
    state = await (await call("/api/state", { key: "pw" })).json();
    const feedArbs = state.arbs.filter((a) => a.source === "feed");
    assert.equal(feedArbs.length, 1, "only the 1X2 market is an arb (totals are not)");
    const a = feedArbs[0];
    assert.equal(a.marketType, "1x2");
    assert.equal(a.withStake, true);
    const legs = Object.fromEntries(a.legs.map((l) => [l.outcome, [l.book, l.price]]));
    assert.deepEqual(legs, { "1": ["hepbet", 2.6], X: ["stake", 3.6], "2": ["stake", 3.1] });
    assert.equal(a.legs.find((l) => l.outcome === "2").selection, "Fenerbahçe");
    assert.ok(Math.abs(a.legs.reduce((s, l) => s + l.share, 0) - 1) < 1e-9);
    assert.ok(a.profitPct > 1 && a.profitPct < 2);
    // arbs stay sorted by profit across sources
    for (let i = 1; i < state.arbs.length; i++) assert.ok(state.arbs[i - 1].profitPct >= state.arbs[i].profitPct);

    // feeds summary for the Sources screen
    const byBook = Object.fromEntries(state.feeds.map((f) => [f.book, f]));
    assert.equal(byBook.hepbet.events, 1);
    assert.equal(byBook.hepbet.markets, 2);
    assert.equal(byBook.stake.fresh, true);
    assert.ok(state.health.some((h) => h.source === "feeds" && h.level === "ok"));
    // the rejected upload above had no book, so it is not listed
    assert.equal(state.feeds.length, 2);

    // alert went out for the feed arb (≥ MIN_PROFIT)
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(ntfy.some((o) => /Galatasaray/.test(String(o.body))), "feed arb alerted");

    // feedMaxAgeMin: editable and clamped
    let s = await (await call("/api/settings", { method: "POST", key: "pw", body: { feedMaxAgeMin: 1, alertStakeOnly: true } })).json();
    assert.equal(s.settings.feedMaxAgeMin, 2);
    assert.equal(s.settings.alertStakeOnly, true);
    s = await (await call("/api/settings", { method: "POST", key: "pw", body: { feedMaxAgeMin: 999 } })).json();
    assert.equal(s.settings.feedMaxAgeMin, 240);

    // a stale feed drops out of the arbs and shows as not fresh
    app.state.feeds.hepbet.scrapedAt = Date.now() - 241 * 60_000;
    state = await (await call("/api/state", { key: "pw" })).json();
    assert.equal(state.arbs.filter((a) => a.source === "feed").length, 0);
    assert.equal(state.feeds.find((f) => f.book === "hepbet").fresh, false);
    assert.ok(state.health.some((h) => h.source === "feeds" && h.level === "warn" && /hepbet/.test(h.title)));
  } finally {
    app.close();
  }
});

test("env: FEED_MAX_AGE_MIN and ALERT_STAKE_ONLY", async () => {
  const { envSettings } = await import("../lib/config.mjs");
  assert.equal(envSettings({}).feedMaxAgeMin, 20);
  assert.equal(envSettings({}).alertStakeOnly, false);
  assert.equal(envSettings({ FEED_MAX_AGE_MIN: "0" }).feedMaxAgeMin, 2);
  assert.equal(envSettings({ FEED_MAX_AGE_MIN: "60", ALERT_STAKE_ONLY: "1" }).feedMaxAgeMin, 60);
  assert.equal(envSettings({ ALERT_STAKE_ONLY: "1" }).alertStakeOnly, true);
});

test("alerts: stake-only setting skips arbs with no Stake leg", async () => {
  const { createAlerter } = await import("../lib/alerts.mjs");
  const sent = [];
  const alerter = createAlerter({ topic: "t", fetchImpl: async (u, o) => (sent.push(o), new Response("ok")) });
  const mk = (book, event) => ({ source: "feed", event, market: "1X2", profitPct: 3, legs: [{ selection: "A", book, price: 2.1, share: 0.5 }, { selection: "B", book: "hepbet", price: 2.1, share: 0.5 }] });
  const n = await alerter.notify([mk("casinoper", "X vs Y"), mk("stake ★", "A vs B"), mk("stake", "C vs D")], { minProfit: 1, stakeOnly: true });
  assert.equal(n, 2);
  assert.ok(sent.every((o) => !/X vs Y/.test(o.body)));
});

test("upload key endpoint needs the password", async () => {
  const { app, call } = await start({ APP_PASSWORD: "pw", UPLOAD_KEY: "up", POLY_OFFLINE: "1" });
  try {
    assert.equal((await call("/api/upload-key", { key: "up" })).status, 401);
    assert.deepEqual(await (await call("/api/upload-key", { key: "pw" })).json(), { uploadKey: "up", separate: true });
  } finally {
    app.close();
  }
});

test("demo: a Stake boost is covered on the site feeds", async () => {
  const { app, call } = await start({ DEMO: "1", APP_PASSWORD: "pw", POLY_OFFLINE: "1" });
  try {
    const state = await (await call("/api/state", { key: "pw" })).json();
    const row = state.boostedChecks.find((c) => c.source === "feed" && c.boostedItem?.label === "Galatasaray");
    assert.ok(row, "boost vs sites row present");
    assert.ok(row.profitPct > 0);
    assert.ok(state.arbs.some((a) => a.marketType === "boost-cover" && a.source === "feed"));
  } finally {
    app.close();
  }
});

test("uploads answer cross-origin requests, check the key, and refuse oversize bodies with 413", async () => {
  const { app, base, call } = await start({ APP_PASSWORD: "pw", UPLOAD_KEY: "up", POLY_OFFLINE: "1" });
  try {
    const pre = await call("/api/feed/upload", { method: "OPTIONS", headers: { origin: "https://stake.com", "access-control-request-method": "POST", "access-control-request-headers": "content-type,x-upload-key" } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get("access-control-allow-origin"), "*");
    assert.match(pre.headers.get("access-control-allow-headers"), /x-upload-key/);

    const wrong = await call("/api/upload-check", { headers: { "x-upload-key": "nope" } });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.headers.get("access-control-allow-origin"), "*");
    assert.equal((await wrong.json()).error, "wrong upload key");
    assert.equal((await call("/api/upload-check", { headers: { "x-upload-key": "up" } })).status, 200);

    // The page API stays same-origin only.
    assert.equal((await call("/api/state", { key: "pw" })).headers.get("access-control-allow-origin"), null);

    const big = "x".repeat(9 * 1024 * 1024);
    const r = await fetch(base + "/api/feed/upload", { method: "POST", headers: { "x-upload-key": "up", "content-type": "application/json" }, body: big });
    assert.equal(r.status, 413);
    assert.match((await r.json()).error, /too large/);
  } finally {
    app.close();
  }
});
