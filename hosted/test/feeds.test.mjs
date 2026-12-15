import test from "node:test";
import assert from "node:assert/strict";
import { cleanFeed, evaluateFeeds } from "../lib/feeds.mjs";

const now = Date.parse("2026-12-15T12:00:00Z");
const st = Math.round(now / 1000) + 7200;

test("cleanFeed validates and normalises", () => {
  const f = cleanFeed({ book: "HepBet", events: [
    { sport: "soccer", match: "Galatasaray - Fenerbahçe", startTime: st, markets: [{ type: "1X2", prices: { "1": "2,10", X: 3.4, "2": 3.5 } }, { type: "spreads", prices: { "1": 2 } }] },
    { sport: "soccer", home: "", away: "x", markets: [{ type: "1x2", prices: { "1": 2 } }] },
  ] }, now);
  assert.equal(f.book, "hepbet");
  assert.equal(f.events.length, 1);
  assert.equal(f.events[0].home, "Galatasaray");
  assert.deepEqual(f.events[0].markets[0].prices, { "1": 2.1, X: 3.4, "2": 3.5 });
  assert.throws(() => cleanFeed({}), /book/);
});

test("cross-site arb with swapped home/away, withStake flag, no same-book arbs", () => {
  const feeds = {
    hepbet: cleanFeed({ book: "hepbet", events: [{ sport: "soccer", home: "Galatasaray", away: "Fenerbahce", startTime: st, markets: [{ type: "1x2", prices: { "1": 2.6, X: 3.3, "2": 2.7 } }, { type: "totals", line: 2.5, prices: { over: 2.05, under: 1.75 } }] }] }, now),
    stake: cleanFeed({ book: "stake", events: [{ sport: "soccer", home: "Fenerbahçe SK", away: "Galatasaray SK", startTime: st, markets: [{ type: "1x2", prices: { "1": 3.1, X: 3.6, "2": 2.3 } }, { type: "totals", line: 2.5, prices: { over: 1.9, under: 2.02 } }] }] }, now),
  };
  const arbs = evaluateFeeds(feeds, { now });
  // 1x2: GS 2.6 (hepbet), X 3.6 (stake), FB 3.1 (stake, swapped) → 0.385+0.278+0.323 = 0.985
  const r = arbs.find((a) => a.marketType === "1x2");
  assert.ok(r && r.profitPct > 1 && r.profitPct < 2);
  assert.equal(r.legs.find((l) => l.outcome === "2").book, "stake");
  assert.equal(r.legs.find((l) => l.outcome === "2").price, 3.1);
  assert.ok(r.withStake);
  // totals: over 2.05 hepbet + under 2.02 stake → arb
  const t = arbs.find((a) => a.marketType === "totals");
  assert.ok(t && t.profitPct > 1);
});

test("stale feeds and started events are ignored", () => {
  const old = cleanFeed({ book: "a", events: [{ home: "A", away: "B", startTime: st, markets: [{ type: "moneyline", prices: { "1": 3, "2": 1.6 } }] }] }, now - 3600_000);
  const fresh = cleanFeed({ book: "b", events: [{ home: "A", away: "B", startTime: st, markets: [{ type: "moneyline", prices: { "1": 1.6, "2": 3 } }] }] }, now);
  assert.equal(evaluateFeeds({ a: old, b: fresh }, { now }).length, 0);
  const a2 = cleanFeed({ book: "a", events: [{ home: "A", away: "B", startTime: Math.round(now / 1000) - 60, markets: [{ type: "moneyline", prices: { "1": 3, "2": 1.6 } }] }] }, now);
  assert.equal(evaluateFeeds({ a: a2, b: fresh }, { now }).length, 0);
});

test("Stake boosts are covered on the site feeds", async () => {
  const { evaluateBoostsFeeds } = await import("../lib/feeds.mjs");
  const now = Date.now();
  const st = Math.floor(now / 1000) + 3 * 3600;
  const feeds = {
    hepbet: cleanFeed({ book: "hepbet", scrapedAt: now, events: [
      { sport: "soccer", home: "Fenerbahçe", away: "Galatasaray", startTime: st, markets: [{ type: "1x2", prices: { "1": 2.9, X: 3.6, "2": 2.3 } }] },
      { sport: "basketball", home: "Lakers", away: "Celtics", startTime: st, markets: [{ type: "moneyline", prices: { "1": 2.0, "2": 1.95 } }] },
    ] }, now),
    casinoper: cleanFeed({ book: "casinoper", scrapedAt: now, events: [
      { sport: "soccer", home: "Galatasaray SK", away: "Fenerbahce SK", startTime: st, markets: [{ type: "1x2", prices: { "1": 2.25, X: 3.8, "2": 3.0 } }] },
    ] }, now),
    stake: cleanFeed({ book: "stake", scrapedAt: now, events: [
      { sport: "soccer", home: "Galatasaray", away: "Fenerbahce", startTime: st, markets: [{ type: "1x2", prices: { "1": 2.1, X: 9.9, "2": 9.9 } }] },
    ] }, now),
  };
  const items = [
    { label: "Galatasaray", match: "Galatasaray vs Fenerbahce", oldOdds: 2.1, newOdds: 2.6 },
    { label: "Boston Celtics", match: "Los Angeles Lakers vs Boston Celtics", oldOdds: 1.9, newOdds: 2.4 },
    { label: "Combo: 3 favourites", match: "", newOdds: 5 },
    { label: "Somebody", match: "Unknown FC vs Nobody FC", newOdds: 3 },
  ];
  const rows = evaluateBoostsFeeds(items, feeds, { now });
  assert.equal(rows.length, 2);
  const gs = rows.find((r) => r.boostedItem.label === "Galatasaray");
  // draw at casinoper 3.8, Fenerbahçe at casinoper 3.0 (hepbet's 2.9 is lower); Stake's own odds never cover
  const legs = Object.fromEntries(gs.legs.map((l) => [l.selection, [l.book, l.price]]));
  assert.deepEqual(legs, { Galatasaray: ["stake ★", 2.6], Draw: ["casinoper", 3.8], Fenerbahce: ["casinoper", 3.0] });
  assert.equal(gs.marketType, "boost-cover");
  assert.ok(gs.profitPct > 1.5 && gs.profitPct < 2.5);
  const nba = rows.find((r) => r.boostedItem.label === "Boston Celtics");
  assert.equal(nba.market, "Winner (boost vs sites)");
  assert.deepEqual(nba.legs.map((l) => [l.book, l.price]), [["stake ★", 2.4], ["hepbet", 2.0]]);
  assert.ok(Math.abs(nba.legs.reduce((s, l) => s + l.share, 0) - 1) < 1e-9);
  // stale feeds give no cover
  assert.equal(evaluateBoostsFeeds(items, feeds, { now: now + 30 * 60_000, maxAgeMin: 20 }).length, 0);
});
