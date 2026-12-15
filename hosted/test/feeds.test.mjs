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
