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

/**
 * Stake boosts (items from the boost userscript) against the site feeds: for each boost,
 * the best cover for the other outcomes across every site that uploaded the same match.
 * Returns rows in the common arb shape (source "feed", marketType "boost-cover"),
 * one per boost that found a full cover, best first.
 */
export function evaluateBoostsFeeds(items, feeds, { now = Date.now(), maxAgeMin = 20, minLeadMinutes = 5, stakeBook = "stake", uploadedAt = null } = {}) {
  const fresh = Object.values(feeds ?? {}).filter((f) => now - f.scrapedAt <= maxAgeMin * 60_000 && !String(f.book).startsWith(stakeBook));
  const boostAge = uploadedAt ? Math.max(0, Math.round((now - uploadedAt) / 1000)) : null;
  const rows = [];
  for (const item of items ?? []) {
    const pair = splitMatch(item.match);
    const boosted = Number(item.newOdds);
    if (!pair || !(boosted > 1)) continue;
    const side = sideOf(item.label, pair);
    if (!side) continue;
    // cover candidates per outcome, in the boost's own home/away orientation
    const c3 = { 1: [], X: [], 2: [] };
    const c2 = { 1: [], 2: [] };
    let found = null;
    for (const f of fresh) {
      const ageSec = Math.max(0, Math.round((now - f.scrapedAt) / 1000));
      for (const ev of f.events) {
        if (ev.startTime && ev.startTime * 1000 < now + minLeadMinutes * 60_000) continue;
        const straight = Math.min(looseScore(pair.home, ev.home), looseScore(pair.away, ev.away));
        const swapped = Math.min(looseScore(pair.home, ev.away), looseScore(pair.away, ev.home));
        if (Math.max(straight, swapped) < MATCH) continue;
        const flip = swapped > straight;
        found ??= ev;
        for (const m of ev.markets) {
          if (m.period && m.period !== "ft") continue;
          const slot = m.type === "1x2" ? c3 : m.type === "moneyline" ? c2 : null;
          if (!slot) continue;
          for (const [k, price] of Object.entries(m.prices)) {
            const o = flip && (k === "1" || k === "2") ? (k === "1" ? "2" : "1") : k;
            slot[o]?.push({ book: f.book, price, ageSec });
          }
        }
      }
    }
    if (!found) continue;
    const best = (list) => [...list].sort((a, b) => b.price - a.price || a.ageSec - b.ageSec)[0];
    const others = side === "X" ? ["1", "2"] : ["1", "X", "2"].filter((k) => k !== side);
    let covers = null;
    let market = "";
    if (others.every((k) => c3[k].length)) {
      covers = others.map((k) => ({ k, ...best(c3[k]) }));
      market = "Result (boost vs sites)";
    } else if (side !== "X" && c2[side === "1" ? "2" : "1"].length) {
      const k = side === "1" ? "2" : "1";
      covers = [{ k, ...best(c2[k]) }];
      market = "Winner (boost vs sites)";
    }
    if (!covers) continue;
    const name = (k) => (k === "1" ? pair.home : k === "2" ? pair.away : "Draw");
    const legs = [
      { selection: item.label, book: `${stakeBook} ★`, price: boosted, oldPrice: item.oldOdds ?? null, boosted: true, limit: null, ageSec: boostAge },
      ...covers.map((c) => ({ selection: name(c.k), outcome: c.k, book: c.book, price: c.price, boosted: false, limit: null, ageSec: c.ageSec })),
    ];
    const sumInv = legs.reduce((s, l) => s + 1 / l.price, 0);
    for (const l of legs) l.share = 1 / l.price / sumInv;
    rows.push({
      source: "feed",
      fixtureId: null,
      event: `${pair.home} vs ${pair.away}`,
      startTime: found.startTime,
      sport: found.sport || "",
      market,
      marketType: "boost-cover",
      complete: true,
      sameBook: false,
      profitPct: Math.round((1 / sumInv - 1) * 100000) / 1000,
      sumInv,
      boosted: true,
      boostedMarket: true,
      withStake: true,
      legs,
      maxTotal: null,
      boostedItem: item,
    });
  }
  return rows.sort((a, b) => b.profitPct - a.profitPct);
}

const DRAW_RE = /^(draw|tie|berabere|beraberlik|x)$/i;
function sideOf(label, pair) {
  const l = String(label ?? "").trim();
  if (DRAW_RE.test(l)) return "X";
  const s1 = looseScore(l, pair.home);
  const s2 = looseScore(l, pair.away);
  if (Math.max(s1, s2) < MATCH || s1 === s2) return null;
  return s1 > s2 ? "1" : "2";
}
