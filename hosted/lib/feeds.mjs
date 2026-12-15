// Odds feeds uploaded per site (userscripts in the user's browser, or local scrapers),
// compared across every site. One upload = one book's current pre-match prices:
//
// POST /api/feed/upload
// { book: "hepbet", scrapedAt?: ms,
//   events: [{ sport: "soccer", home, away, startTime?: unix seconds,
//              markets: [{ type: "1x2", period?: "ft", line?: 2.5,
//                          prices: { "1": 2.1, "X": 3.4, "2": 3.3 } }] }] }
//
// Market types and their outcome keys (a market is compared only when every key has a price):
//   1x2 → 1, X, 2 · moneyline / dnb → 1, 2 · totals → over, under · btts → yes, no
// Handicaps are not accepted: sign conventions differ too much between sites.

import { splitMatch } from "./names.mjs";
import { looseScore } from "./polymarket.mjs";

export const OUTCOMES = { "1x2": ["1", "X", "2"], moneyline: ["1", "2"], dnb: ["1", "2"], totals: ["over", "under"], btts: ["yes", "no"] };
const MATCH = 0.75;
const clip = (s, n) => String(s ?? "").slice(0, n);

/** Validate and clean one upload. Throws a 400-style error on a bad body. */
export function cleanFeed(body, now = Date.now()) {
  const book = clip(body?.book, 40).toLowerCase().replace(/[^a-z0-9 ._★-]/g, "").trim();
  if (!book) throw Object.assign(new Error("book is required"), { status: 400 });
  const events = [];
  for (const e of (Array.isArray(body.events) ? body.events : []).slice(0, 3000)) {
    let home = clip(e.home, 120).trim();
    let away = clip(e.away, 120).trim();
    if ((!home || !away) && e.match) ({ home = "", away = "" } = splitMatch(e.match) ?? {});
    if (!home || !away) continue;
    const markets = [];
    for (const m of (Array.isArray(e.markets) ? e.markets : []).slice(0, 60)) {
      const type = String(m.type ?? "").toLowerCase();
      const keys = OUTCOMES[type];
      if (!keys) continue;
      const prices = {};
      for (const k of keys) {
        const raw = m.prices?.[k] ?? m.prices?.[k.toUpperCase()];
        const v = Number(String(raw ?? "").replace(",", "."));
        if (v > 1 && v < 1000) prices[k] = v;
      }
      if (!Object.keys(prices).length) continue;
      const line = type === "totals" ? Number(m.line) : null;
      if (type === "totals" && !(line > 0)) continue;
      markets.push({ type, period: clip(m.period || "ft", 10).toLowerCase(), line, prices });
    }
    if (!markets.length) continue;
    const st = Number(e.startTime);
    events.push({ sport: clip(e.sport, 30).toLowerCase(), home, away, startTime: st > 1e9 && st < 1e10 ? st : null, markets });
  }
  return { book, uploadedAt: now, scrapedAt: Number(body.scrapedAt) || now, events };
}

/**
 * feeds: { [book]: cleaned feed }. Returns arbs in the app's common shape.
 * opts: { now, maxAgeMin, minLeadMinutes, stakeBook }
 */
export function evaluateFeeds(feeds, { now = Date.now(), maxAgeMin = 20, minLeadMinutes = 5, stakeBook = "stake" } = {}) {
  const fresh = Object.values(feeds ?? {}).filter((f) => now - f.scrapedAt <= maxAgeMin * 60_000);
  // 1) cluster events across books
  const clusters = []; // { sport, home, away, startTime, entries: [{ book, ageSec, swapped, ev }] }
  for (const f of fresh) {
    const ageSec = Math.max(0, Math.round((now - f.scrapedAt) / 1000));
    for (const ev of f.events) {
      if (ev.startTime && ev.startTime * 1000 < now + minLeadMinutes * 60_000) continue;
      let hit = null;
      for (const c of clusters) {
        if (c.sport && ev.sport && c.sport !== ev.sport) continue;
        if (c.startTime && ev.startTime && Math.abs(c.startTime - ev.startTime) > 3 * 3600) continue;
        const straight = Math.min(looseScore(ev.home, c.home), looseScore(ev.away, c.away));
        const swapped = Math.min(looseScore(ev.home, c.away), looseScore(ev.away, c.home));
        const score = Math.max(straight, swapped);
        if (score >= MATCH && (!hit || score > hit.score)) hit = { c, score, swapped: swapped > straight };
      }
      if (hit) {
        if (!hit.c.entries.some((x) => x.book === f.book)) hit.c.entries.push({ book: f.book, ageSec, swapped: hit.swapped, ev });
        hit.c.startTime ??= ev.startTime;
      } else {
        clusters.push({ sport: ev.sport, home: ev.home, away: ev.away, startTime: ev.startTime, entries: [{ book: f.book, ageSec, swapped: false, ev }] });
      }
    }
  }
  // 2) per cluster and market, best price per outcome
  const arbs = [];
  for (const c of clusters) {
    if (c.entries.length < 2) continue;
    const markets = new Map(); // key → { type, period, line, cands: { outcome: [] } }
    for (const { book, ageSec, swapped, ev } of c.entries) {
      for (const m of ev.markets) {
        const key = `${m.type}|${m.period}|${m.line ?? ""}`;
        if (!markets.has(key)) markets.set(key, { type: m.type, period: m.period, line: m.line, cands: {} });
        const slot = markets.get(key);
        for (const [k, price] of Object.entries(m.prices)) {
          const out = swapped && (k === "1" || k === "2") ? (k === "1" ? "2" : "1") : k;
          (slot.cands[out] ??= []).push({ book, price, ageSec });
        }
      }
    }
    for (const m of markets.values()) {
      const keys = OUTCOMES[m.type];
      if (!keys.every((k) => m.cands[k]?.length)) continue;
      const legs = keys.map((k) => {
        const best = [...m.cands[k]].sort((a, b) => b.price - a.price || a.ageSec - b.ageSec)[0];
        return { selection: label(k, m, c), outcome: k, book: best.book, price: best.price, boosted: false, limit: null, ageSec: best.ageSec };
      });
      if (new Set(legs.map((l) => l.book)).size < 2) continue;
      const sumInv = legs.reduce((s, l) => s + 1 / l.price, 0);
      if (sumInv >= 1) continue;
      for (const l of legs) l.share = 1 / l.price / sumInv;
      arbs.push({
        source: "feed",
        fixtureId: null,
        event: `${c.home} vs ${c.away}`,
        startTime: c.startTime,
        sport: c.sport || "",
        market: describe(m),
        marketType: m.type,
        complete: true,
        sameBook: false,
        profitPct: Math.round((1 / sumInv - 1) * 100000) / 1000,
        sumInv,
        boosted: false,
        withStake: legs.some((l) => l.book === stakeBook),
        books: [...new Set(c.entries.map((e) => e.book))],
        legs,
        maxTotal: null,
      });
    }
  }
  return arbs.sort((a, b) => b.profitPct - a.profitPct);
}

function label(k, m, c) {
  if (k === "1") return c.home;
  if (k === "2") return c.away;
  if (k === "X") return "Draw";
  if (k === "over" || k === "under") return `${k === "over" ? "Over" : "Under"} ${m.line}`;
  return k === "yes" ? "BTTS yes" : "BTTS no";
}

function describe(m) {
  const name = { "1x2": "1X2", moneyline: "Winner", dnb: "Draw no bet", totals: "Total", btts: "Both teams score" }[m.type];
  const line = m.type === "totals" ? ` ${m.line}` : "";
  const period = m.period && m.period !== "ft" ? ` (${m.period})` : "";
  return `${name}${line}${period}`;
}
