#!/usr/bin/env node
/**
 * Hosted arb finder — Stake boosted odds + OddsPapi bookmakers + local scraper results.
 *
 *   node server.mjs            → http://localhost:10000   (DEMO=1 for fake data)
 *
 * Zero dependencies (Node 20+). Built for Render's free plan: tapping Scan opens a
 * keep-alive window (default 2 h) during which the server pings itself and rescans
 * on a timer. When the window closes it stops pinging and Render puts it to sleep.
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

import { createClient } from "./lib/oddspapi.mjs";
import { runScan, normaliseLocal } from "./lib/scanner.mjs";
import { cleanUpload } from "./lib/boosted.mjs";
import { envSettings, applySettings } from "./lib/config.mjs";
import { createAlerter } from "./lib/alerts.mjs";
import { healthChecks, aiDiagnosis } from "./lib/doctor.mjs";
import { demoFetch, demoBoosted, demoFeeds } from "./lib/demo.mjs";
import { fetchGames, evaluateBoosts } from "./lib/polymarket.mjs";
import { cleanFeed, evaluateFeeds, evaluateBoostsFeeds } from "./lib/feeds.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(HERE, "public");
const MAX_BODY = 8 * 1024 * 1024;
const UPLOAD_PATHS = new Set(["/api/stake/upload", "/api/local/upload", "/api/feed/upload", "/api/upload-check"]);
// Uploads come from userscripts running on the betting sites. Safari's Userscripts app sends
// them like a page request, so the upload routes answer cross-origin requests. They take the
// upload key in a header and use no cookies.
const UPLOAD_CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, x-upload-key",
  "access-control-max-age": "86400",
};
const PING_EVERY_MS = 10 * 60_000;
const UPLOAD_RESCAN_DEBOUNCE_MS = 2 * 60_000;
const MAX_FEEDS = 60;

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
};

export function createApp({ env = process.env, fetchImpl = globalThis.fetch, tickMs = 30_000 } = {}) {
  const demo = env.DEMO === "1";
  const password = env.APP_PASSWORD || (demo ? "demo" : "");
  const uploadKey = env.UPLOAD_KEY || password;
  const selfUrl = (env.RENDER_EXTERNAL_URL || env.SELF_URL || "").replace(/\/$/, "");
  const oddsFetch = demo ? demoFetch() : fetchImpl;
  const polyFetch = demo || env.POLY_OFFLINE === "1" ? async () => ({ ok: false, status: 503, json: async () => [] }) : fetchImpl;

  const logs = [];
  const log = (text, level = "info") => {
    logs.push({ at: Date.now(), level, text });
    if (logs.length > 300) logs.shift();
    if (env.NODE_ENV !== "test") console.log(`[${level}] ${text}`);
  };

  const client = createClient({ apiKey: demo ? "demo" : env.ODDSPAPI_KEY, fetchImpl: oddsFetch, log: (t) => log(t, "warn") });
  const alerter = createAlerter({ topic: env.NTFY_TOPIC, server: env.NTFY_SERVER, fetchImpl, log: (t) => log(t, "warn") });

  const state = {
    settings: envSettings(env),
    boosted: demo ? demoBoosted() : null, // { uploadedAt, items }
    local: null, // { uploadedAt, scrapedAt, arbs }
    feeds: demo ? demoFeeds() : {}, // { [book]: cleaned feed } from the site userscript
    feedErrors: {}, // { [book]: { at, message } } last rejected upload per book
    lastScan: null,
    running: false,
    progress: "",
    window: { until: 0, openedAt: 0 },
    lastPingAt: 0,
    pingFailures: 0,
    lastUploadScanAt: 0,
    knownBooks: null, // { at, slugs[] }
    doctor: null, // { at, text, ok }
    alertsSent: 0,
  };

  // ------------------------------------------------------------ scanning

  async function refreshBooks() {
    if (!env.ODDSPAPI_KEY && !demo) return;
    if (state.knownBooks && Date.now() - state.knownBooks.at < 12 * 3600_000) return;
    try {
      const list = await client.bookmakers();
      state.knownBooks = { at: Date.now(), slugs: list.map((b) => String(b.slug).toLowerCase()) };
    } catch (e) {
      log(`bookmaker list unavailable: ${e.message}`, "warn");
    }
  }

  function unknownBooks() {
    if (!state.knownBooks?.slugs?.length) return [];
    return state.settings.bookmakers.filter((b) => !state.knownBooks.slugs.includes(b));
  }

  async function scan(reason = "manual") {
    if (state.running) return false;
    state.running = true;
    state.progress = "Starting…";
    log(`scan started (${reason})`);
    try {
      await refreshBooks();
      const boostedDoc = boostedFresh() ? state.boosted : state.boosted ? { ...state.boosted, stale: true } : null;
      // OddsPapi is optional: without a key the scan only checks boosts against Polymarket.
      const result = !env.ODDSPAPI_KEY && !demo
        ? { startedAt: Date.now(), finishedAt: Date.now(), arbs: [], boostedChecks: [], unmatchedBoosted: [], stats: { sports: 0, fixtures: 0, fixturesWithOdds: 0, markets: 0, books: {} }, errors: [], skippedBooks: [], usedFallback: false }
        : await runScan({
        client,
        settings: state.settings,
        boostedDoc,
        progress: (p) => {
          state.progress = p;
        },
      });
      if (state.settings.polymarket && boostedDoc?.items?.length) {
        state.progress = "Checking boosts against Polymarket…";
        try {
          const games = await fetchGames({ fetchImpl: polyFetch, lookaheadHours: state.settings.lookaheadHours, log: (t) => log(t, "warn") });
          const pm = evaluateBoosts(boostedDoc.items, games, {
            uploadedAt: boostedDoc.uploadedAt,
            feePct: state.settings.polyFeePct,
            minLeadMinutes: state.settings.minLeadMinutes,
          });
          result.polymarket = { games: games.length, checked: pm.checks.length, unmatched: pm.unmatched.length };
          result.arbs.push(...pm.arbs);
          result.boostedChecks.push(...pm.checks);
          result.arbs.sort((a, b) => b.profitPct - a.profitPct);
          result.boostedChecks.sort((a, b) => (b.profitPct ?? -999) - (a.profitPct ?? -999));
          log(`polymarket: ${games.length} games, ${pm.checks.length} boosts priced, ${pm.arbs.length} arbs`);
        } catch (e) {
          result.errors.push({ source: "polymarket", message: e.message, status: null, code: null });
        }
      }
      result.reason = reason;
      state.lastScan = result;
      log(`scan done: ${result.arbs.length} arbs, ${result.boostedChecks.length} boosted checks, ${result.errors.length} errors`);
      for (const e of result.errors.slice(0, 5)) log(e.message, "error");
      const alertable = [...result.arbs.filter((a) => !a.boosted || boostedFresh()), ...localArbs(), ...feedArbs(), ...siteBoostArbs()];
      await sendAlerts(alertable);
    } catch (e) {
      log(`scan crashed: ${e.stack || e.message}`, "error");
      state.lastScan = { ...(state.lastScan ?? {}), crashedAt: Date.now(), crash: e.message };
    } finally {
      state.running = false;
      state.progress = "";
    }
    return true;
  }

  function boostedFresh() {
    return state.boosted && Date.now() - state.boosted.uploadedAt <= state.settings.boostedMaxAgeMin * 60_000;
  }

  function alertOpts() {
    const s = state.settings;
    return { minProfit: s.minProfit, boostedOnly: s.alertBoostedOnly, stakeOnly: s.alertStakeOnly };
  }

  async function sendAlerts(arbs) {
    const n = await alerter.notify(arbs, alertOpts());
    if (n) log(`sent ${n} alert(s)`);
    state.alertsSent += n;
    return n;
  }

  function feedArbs(now = Date.now()) {
    const s = state.settings;
    if (demo) for (const f of Object.values(state.feeds)) if (f.demo) f.scrapedAt = f.uploadedAt = now - 90_000;
    return evaluateFeeds(state.feeds, { now, maxAgeMin: s.feedMaxAgeMin, minLeadMinutes: s.minLeadMinutes, stakeBook: s.stakeSlug });
  }

  /** Stake boosts covered on the site feeds (cheap, computed on demand). */
  function feedBoostChecks(now = Date.now()) {
    if (!state.boosted?.items?.length) return [];
    const s = state.settings;
    const fresh = Boolean(boostedFresh());
    return evaluateBoostsFeeds(state.boosted.items, state.feeds, {
      now, maxAgeMin: s.feedMaxAgeMin, minLeadMinutes: s.minLeadMinutes, stakeBook: s.stakeSlug, uploadedAt: state.boosted.uploadedAt,
    }).map((r) => ({ ...r, boostedStale: !fresh }));
  }

  const siteBoostArbs = () => feedBoostChecks().filter((r) => r.profitPct > 0 && !r.boostedStale);

  function feedSummary(now = Date.now()) {
    const maxAge = state.settings.feedMaxAgeMin * 60_000;
    const books = new Set([...Object.keys(state.feeds), ...Object.keys(state.feedErrors)]);
    return [...books].sort().map((book) => {
      const f = state.feeds[book];
      const err = state.feedErrors[book];
      return {
        book,
        uploadedAt: f?.uploadedAt ?? null,
        scrapedAt: f?.scrapedAt ?? null,
        events: f?.events.length ?? 0,
        markets: f ? f.events.reduce((n, e) => n + e.markets.length, 0) : 0,
        fresh: Boolean(f && now - f.scrapedAt <= maxAge),
        error: err && (!f || err.at > f.uploadedAt) ? err : null,
      };
    });
  }

  function localArbs() {
    if (!state.local) return [];
    return normaliseLocal({ arbs: state.local.arbs, scrapedAt: state.local.scrapedAt ?? state.local.uploadedAt });
  }

  // ------------------------------------------------------------ keep-alive

  function openWindow(hours = state.settings.windowHours) {
    const now = Date.now();
    state.window = { until: Math.max(state.window.until, now + hours * 3600_000), openedAt: state.window.openedAt && state.window.until > now ? state.window.openedAt : now };
    if (state.lastPingAt === 0) state.lastPingAt = now; // first ping one interval from now
  }

  async function tick() {
    const now = Date.now();
    if (state.window.until <= now) return;
    if (selfUrl && now - state.lastPingAt >= PING_EVERY_MS) {
      state.lastPingAt = now;
      try {
        const r = await fetchImpl(`${selfUrl}/healthz?ping=1`, { headers: { "user-agent": "arb-finder-keepalive" } });
        state.pingFailures = r.ok ? 0 : state.pingFailures + 1;
      } catch (e) {
        state.pingFailures++;
        log(`self-ping failed: ${e.message}`, "warn");
      }
    }
    const last = state.lastScan?.startedAt ?? 0;
    if (!state.running && now - last >= state.settings.scanIntervalMin * 60_000) scan("timer");
  }
  const timer = tickMs > 0 ? setInterval(tick, tickMs) : null;
  timer?.unref?.();

  // ------------------------------------------------------------ http helpers

  const safeEq = (a, b) => {
    const A = Buffer.from(String(a));
    const B = Buffer.from(String(b));
    return A.length === B.length && crypto.timingSafeEqual(A, B);
  };
  const bearer = (req, url) => {
    const h = req.headers.authorization ?? "";
    if (h.startsWith("Bearer ")) return h.slice(7);
    return req.headers["x-upload-key"] ?? url.searchParams.get("key") ?? "";
  };

  function send(res, status, body, headers = {}) {
    const isJson = typeof body !== "string" && !Buffer.isBuffer(body);
    res.writeHead(status, {
      "content-type": isJson ? "application/json" : "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...headers,
    });
    res.end(isJson ? JSON.stringify(body) : body);
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on("data", (c) => {
        size += c.length;
        // Keep reading past the limit so the client gets a 413 and not a dropped connection.
        if (size <= MAX_BODY) chunks.push(c);
      });
      req.on("end", () => {
        if (size > MAX_BODY) return reject(Object.assign(new Error(`upload too large (${Math.round(size / 1024)} KB, max ${MAX_BODY / 1024 / 1024} MB)`), { status: 413 }));
        const raw = Buffer.concat(chunks).toString("utf8");
        if (!raw) return resolve({});
        try {
          resolve(JSON.parse(raw));
        } catch {
          reject(Object.assign(new Error("invalid JSON"), { status: 400 }));
        }
      });
      req.on("error", reject);
    });
  }

  function snapshot() {
    return {
      now: Date.now(),
      demo,
      hasOddsKey: Boolean(env.ODDSPAPI_KEY),
      settings: state.settings,
      lastScan: state.lastScan?.stats ? state.lastScan : null,
      apiCalls: client.calls,
      unknownBooks: unknownBooks(),
      boosted: state.boosted ? { uploadedAt: state.boosted.uploadedAt, count: state.boosted.items.length } : null,
      local: state.local ? { uploadedAt: state.local.uploadedAt, scrapedAt: state.local.scrapedAt, count: localArbs().length } : null,
      feeds: feedSummary(),
      selfUrl,
      window: state.window,
      pingFailures: state.pingFailures,
      alertsEnabled: alerter.enabled,
    };
  }

  function publicState() {
    const snap = snapshot();
    const scanRes = state.lastScan;
    const arbs = [
      ...(scanRes?.arbs ?? []).map((a) => ({ ...a, boostedStale: a.boosted && !boostedFresh() })),
      ...localArbs(),
      ...feedArbs(snap.now),
    ];
    const siteBoosts = feedBoostChecks(snap.now);
    arbs.push(...siteBoosts.filter((r) => r.profitPct > 0));
    arbs.sort((a, b) => b.profitPct - a.profitPct);
    const boostedChecks = [...(scanRes?.boostedChecks ?? []), ...siteBoosts].sort((a, b) => (b.profitPct ?? -999) - (a.profitPct ?? -999));
    return {
      now: snap.now,
      demo,
      running: state.running,
      progress: state.progress,
      window: state.window,
      selfPing: Boolean(selfUrl),
      settings: state.settings,
      alertsEnabled: alerter.enabled,
      aiEnabled: Boolean(env.ANTHROPIC_API_KEY),
      scan: scanRes
        ? {
            startedAt: scanRes.startedAt,
            finishedAt: scanRes.finishedAt,
            reason: scanRes.reason,
            stats: scanRes.stats,
            errors: scanRes.errors,
            usedFallback: scanRes.usedFallback,
            crash: scanRes.crash ?? null,
            polymarket: scanRes.polymarket ?? null,
          }
        : null,
      arbs: arbs.slice(0, 300),
      boostedChecks: boostedChecks.slice(0, 400),
      unmatchedBoosted: scanRes?.unmatchedBoosted ?? [],
      boosted: state.boosted
        ? { uploadedAt: state.boosted.uploadedAt, count: state.boosted.items.length, fresh: Boolean(boostedFresh()), items: state.boosted.items.slice(0, 300) }
        : null,
      local: snap.local,
      feeds: snap.feeds,
      health: healthChecks(snap),
      doctor: state.doctor,
      logs: logs.slice(-80),
    };
  }

  // ------------------------------------------------------------ routes

  async function handle(req, res) {
    const url = new URL(req.url, "http://x");
    const p = url.pathname;

    if (p === "/healthz") return send(res, 200, { ok: true, awakeUntil: state.window.until });

    if (UPLOAD_PATHS.has(p)) {
      for (const [k, v] of Object.entries(UPLOAD_CORS)) res.setHeader(k, v);
      if (req.method === "OPTIONS") return send(res, 204, "");
    }

    if (p.startsWith("/api/")) {
      if (!password) return send(res, 503, { error: "APP_PASSWORD is not set on the server" });
      const token = bearer(req, url);

      // Lets a userscript test its address and key without uploading anything.
      if (p === "/api/upload-check" && req.method === "GET") {
        if (!(safeEq(token, uploadKey) || safeEq(token, password))) return send(res, 401, { error: "wrong upload key" });
        return send(res, 200, { ok: true });
      }

      // Uploads (userscript / local scrapers) use the upload key.
      if (req.method === "POST" && (p === "/api/stake/upload" || p === "/api/local/upload" || p === "/api/feed/upload")) {
        if (!(safeEq(token, uploadKey) || safeEq(token, password))) return send(res, 401, { error: "wrong upload key" });
        const body = await readBody(req);
        if (p === "/api/feed/upload") {
          let feed;
          try {
            feed = cleanFeed(body);
          } catch (e) {
            const book = String(body?.book ?? "").slice(0, 40).toLowerCase().replace(/[^a-z0-9 ._★-]/g, "");
            if (book) state.feedErrors[book] = { at: Date.now(), message: e.message };
            throw e;
          }
          if (!state.feeds[feed.book] && Object.keys(state.feeds).length >= MAX_FEEDS) {
            return send(res, 400, { error: `too many sites (max ${MAX_FEEDS})` });
          }
          state.feeds[feed.book] = feed;
          delete state.feedErrors[feed.book];
          const markets = feed.events.reduce((n, e) => n + e.markets.length, 0);
          log(`feed upload: ${feed.book} — ${feed.events.length} events, ${markets} markets`);
          sendAlerts([...feedArbs(), ...siteBoostArbs()]).catch((e) => log(`feed alerts failed: ${e.message}`, "warn"));
          return send(res, 200, { ok: true, book: feed.book, events: feed.events.length, markets });
        }
        if (p === "/api/stake/upload") {
          const items = cleanUpload(body);
          state.boosted = { uploadedAt: Date.now(), items };
          log(`stake upload: ${items.length} boosted items`);
          if (!state.running && Date.now() - state.lastUploadScanAt > UPLOAD_RESCAN_DEBOUNCE_MS) {
            state.lastUploadScanAt = Date.now();
            scan("stake upload");
          }
          return send(res, 200, { ok: true, count: items.length });
        }
        const arbs = Array.isArray(body.arbs) ? body.arbs.slice(0, 1000) : [];
        state.local = { uploadedAt: Date.now(), scrapedAt: Number(body.scrapedAt) || null, arbs };
        log(`local upload: ${arbs.length} arbs`);
        return send(res, 200, { ok: true, count: arbs.length });
      }

      if (!safeEq(token, password)) return send(res, 401, { error: "unauthorized" });

      if (p === "/api/state" && req.method === "GET") return send(res, 200, publicState());

      // For the userscript setup steps in Settings. Only someone with the password gets it.
      if (p === "/api/upload-key" && req.method === "GET") return send(res, 200, { uploadKey, separate: Boolean(env.UPLOAD_KEY) });

      if (p === "/api/scan" && req.method === "POST") {
        openWindow();
        const started = await Promise.race([scan("manual").then(() => true), new Promise((r) => setTimeout(() => r(true), 50))]);
        return send(res, 202, { ok: true, started, window: state.window });
      }

      if (p === "/api/window" && req.method === "POST") {
        const body = await readBody(req);
        if (body.action === "stop") state.window = { until: 0, openedAt: 0 };
        else openWindow(Number(body.hours) > 0 ? Math.min(6, Number(body.hours)) : state.settings.windowHours);
        return send(res, 200, { ok: true, window: state.window });
      }

      if (p === "/api/settings") {
        if (req.method === "GET") return send(res, 200, state.settings);
        if (req.method === "POST") {
          const { settings, rejected } = applySettings(state.settings, await readBody(req));
          state.settings = settings;
          log(`settings updated${rejected.length ? ` (ignored: ${rejected.join(", ")})` : ""}`);
          return send(res, 200, { settings, rejected });
        }
      }

      if (p === "/api/doctor" && req.method === "POST") {
        const snap = snapshot();
        const checks = healthChecks(snap);
        const brief = {
          checks,
          settings: snap.settings,
          lastScan: snap.lastScan ? { stats: snap.lastScan.stats, errors: snap.lastScan.errors, usedFallback: snap.lastScan.usedFallback, unmatchedBoosted: snap.lastScan.unmatchedBoosted.slice(0, 25) } : null,
          recentApiCalls: snap.apiCalls.slice(-30),
          unknownBooks: snap.unknownBooks,
          boosted: snap.boosted,
          local: snap.local,
          feeds: snap.feeds,
          window: snap.window,
          recentLogs: logs.slice(-40),
        };
        try {
          const r = await aiDiagnosis(brief, { apiKey: env.ANTHROPIC_API_KEY, model: env.ANTHROPIC_MODEL || "claude-sonnet-5-5", fetchImpl });
          state.doctor = { at: Date.now(), ...r };
        } catch (e) {
          state.doctor = { at: Date.now(), ok: false, text: `AI doctor error: ${e.message}` };
        }
        return send(res, 200, { checks, doctor: state.doctor });
      }

      return send(res, 404, { error: "not found" });
    }

    // Static files
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "method not allowed");
    const rel = p === "/" ? "index.html" : decodeURIComponent(p).replace(/^\/+/, "");
    const file = path.resolve(PUBLIC, rel);
    if (!file.startsWith(PUBLIC + path.sep)) return send(res, 403, "forbidden");
    fs.readFile(file, (err, data) => {
      if (err) return send(res, 404, "not found");
      res.writeHead(200, {
        "content-type": TYPES[path.extname(file)] ?? "application/octet-stream",
        "cache-control": "no-cache",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
      });
      res.end(data);
    });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (!res.headersSent) send(res, e.status ?? 500, { error: e.status ? e.message : "server error" });
      if (!e.status) log(`request failed: ${e.stack || e.message}`, "error");
    });
  });

  return { server, state, scan, tick, openWindow, close: () => { if (timer) clearInterval(timer); server.close(); } };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const app = createApp();
  const port = Number(process.env.PORT ?? 10000);
  app.server.listen(port, "0.0.0.0", () => {
    console.log(`arb finder listening on :${port}${process.env.DEMO === "1" ? " (DEMO data, password: demo)" : ""}`);
    if (!process.env.APP_PASSWORD && process.env.DEMO !== "1") console.log("WARNING: APP_PASSWORD is not set — the API is disabled until you set it.");
  });
}
