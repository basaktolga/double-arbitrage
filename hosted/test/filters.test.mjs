import test from "node:test";
import assert from "node:assert/strict";
import { filterArbs, sitesIn, hasStakeLeg, isStakeBook, siteOf, normaliseFilters } from "../public/filters.mjs";

const arb = (source, books, profitPct, extra = {}) => ({ source, profitPct, legs: books.map((book) => ({ book, price: 2, share: 1 / books.length })), ...extra });
const ARBS = [
  arb("feed", ["hepbet", "casinoper"], 2.5),
  arb("feed", ["stake", "hepbet"], 1.2, { withStake: true }),
  arb("polymarket", ["stake ★", "polymarket"], 3.1, { boosted: true }),
  arb("oddspapi", ["pinnacle", "bet365"], 0.4),
  arb("local", ["bwin", "bson"], 0.9),
  arb("feed", ["hepbet", "nycbahis"], 0.7, { withStake: true }), // engine flag alone counts
];

test("stake book detection", () => {
  assert.ok(isStakeBook("stake"));
  assert.ok(isStakeBook("Stake ★"));
  assert.ok(isStakeBook("stake.com"));
  assert.ok(!isStakeBook("mistake"));
  assert.ok(!isStakeBook(""));
  assert.equal(siteOf("stake ★"), "stake");
  assert.ok(hasStakeLeg(ARBS[2]));
  assert.ok(!hasStakeLeg(ARBS[0]));
});

test("stake only", () => {
  const r = filterArbs(ARBS, { stakeOnly: true });
  assert.deepEqual(r.map((a) => a.profitPct), [1.2, 3.1, 0.7]);
});

test("site filter matches any leg, and stake covers stake ★", () => {
  assert.deepEqual(filterArbs(ARBS, { site: "hepbet" }).map((a) => a.profitPct), [2.5, 1.2, 0.7]);
  assert.deepEqual(filterArbs(ARBS, { site: "stake" }).map((a) => a.profitPct), [1.2, 3.1]);
  assert.deepEqual(filterArbs(ARBS, { site: "nobody" }), []);
});

test("source filter, including Sites", () => {
  assert.equal(filterArbs(ARBS, { source: "feed" }).length, 3);
  assert.equal(filterArbs(ARBS, { source: "boosted" }).length, 1);
  assert.equal(filterArbs(ARBS, { source: "oddspapi" }).length, 1);
  assert.equal(filterArbs(ARBS, { source: "local" }).length, 1);
  assert.equal(filterArbs(ARBS, { source: "polymarket" }).length, 1);
  assert.equal(filterArbs(ARBS, { source: "all" }).length, ARBS.length);
  assert.equal(filterArbs(ARBS, { source: "nonsense" }).length, ARBS.length);
});

test("minimum profit and combined filters", () => {
  assert.deepEqual(filterArbs(ARBS, { minProfit: 1 }).map((a) => a.profitPct), [2.5, 1.2, 3.1]);
  assert.deepEqual(filterArbs(ARBS, { minProfit: "1", stakeOnly: "true", source: "feed" }).map((a) => a.profitPct), [1.2]);
});

test("sites list and filter normalising", () => {
  assert.deepEqual(sitesIn(ARBS), ["bet365", "bson", "bwin", "casinoper", "hepbet", "nycbahis", "pinnacle", "polymarket", "stake"]);
  assert.deepEqual(normaliseFilters({ minProfit: "abc", source: 5, stakeOnly: 1, site: "Stake ★" }), { source: "all", stakeOnly: false, site: "stake", minProfit: 0 });
  assert.deepEqual(normaliseFilters(), { source: "all", stakeOnly: false, site: "", minProfit: 0 });
});
