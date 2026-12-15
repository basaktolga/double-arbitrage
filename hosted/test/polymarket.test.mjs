import test from "node:test";
import assert from "node:assert/strict";
import { toGame, findGame, coverFor, evaluateBoosts, fetchGames } from "../lib/polymarket.mjs";

const soccer = {
  id: "1", slug: "city-chelsea", title: "Manchester City FC vs. Chelsea FC", startTime: "2026-12-20T17:30:00Z",
  markets: [
    { question: "Will Manchester City FC win on 2026-12-20?", groupItemTitle: "Manchester City FC", outcomes: '["Yes","No"]', bestBid: 0.55, bestAsk: 0.56, spread: 0.01, liquidity: "50000", sportsMarketType: "moneyline" },
    { question: "Will Manchester City FC vs. Chelsea FC end in a draw?", groupItemTitle: "Draw (Manchester City FC vs. Chelsea FC)", outcomes: '["Yes","No"]', bestBid: 0.22, bestAsk: 0.23, spread: 0.01, liquidity: "40000", sportsMarketType: "moneyline" },
    { question: "Will Chelsea FC win on 2026-12-20?", groupItemTitle: "Chelsea FC", outcomes: '["Yes","No"]', bestBid: 0.21, bestAsk: 0.22, spread: 0.01, liquidity: "30000", sportsMarketType: "moneyline" },
  ],
};
const nba = {
  id: "2", slug: "spurs-cavs", title: "Spurs vs. Cavaliers", startTime: "2026-12-16T01:00:00Z",
  markets: [{ question: "Spurs vs. Cavaliers", outcomes: '["Spurs","Cavaliers"]', bestBid: 0.64, bestAsk: 0.65, spread: 0.01, liquidity: "121000", sportsMarketType: "moneyline" }],
};

test("parses 3-way soccer and 2-way games; skips sub-markets", () => {
  const g = toGame(soccer, "soccer");
  assert.equal(g.kind, "3way");
  assert.equal(g.markets["1"].group, "Manchester City FC");
  assert.equal(g.markets["2"].group, "Chelsea FC");
  const n = toGame(nba, "basketball");
  assert.equal(n.kind, "2way");
  assert.equal(n.homeIdx, 0);
  assert.equal(toGame({ ...soccer, title: "Manchester City FC vs. Chelsea FC - Halftime Result" }), null);
});

test("cover prices: NO on the boosted side (3-way), other team (2-way)", () => {
  const g = toGame(soccer, "soccer");
  const c = coverFor(g, "1"); // boost on City → buy NO City at 1 - 0.55 = 0.45
  assert.equal(c.ask, 0.45);
  assert.ok(Math.abs(c.price - 1 / 0.45) < 1e-9);
  const n = toGame(nba, "basketball");
  assert.equal(coverFor(n, "1").selection, "Cavaliers");
  assert.equal(coverFor(n, "1").ask, 0.36); // 1 - bid 0.64
  assert.equal(coverFor(n, "2").ask, 0.65); // Spurs ask
  assert.equal(coverFor(n, "X"), null);
});

test("boost arb found and stake split equalises returns", () => {
  const games = [toGame(soccer, "soccer"), toGame(nba, "basketball")];
  assert.equal(findGame(games, "Man City - Chelsea").id, "1");
  const items = [
    { label: "Manchester City", match: "Manchester City vs Chelsea", category: "soccer", newOdds: 2.4, oldOdds: 1.8 }, // 1/2.4 + 0.45 = 0.867 → arb
    { label: "Spurs", match: "San Antonio Spurs - Cleveland Cavaliers", category: "basketball", newOdds: 1.6, oldOdds: 1.5 }, // 0.625+0.36 = 0.985 → arb
    { label: "Draw", match: "Spurs vs Cavaliers", category: "basketball", newOdds: 20 },
    { label: "Somebody", match: "Unknown FC vs Nobody", category: "soccer", newOdds: 3 },
  ];
  const r = evaluateBoosts(items, games, { now: Date.parse("2026-12-15T12:00:00Z") });
  assert.equal(r.arbs.length, 2);
  const top = r.arbs[0];
  assert.equal(top.source, "polymarket");
  assert.ok(top.profitPct > 15 && top.profitPct < 16);
  const ret = top.legs.map((l) => 1000 * l.share * l.price);
  assert.ok(Math.abs(ret[0] - ret[1]) < 1e-6);
  assert.equal(r.unmatched.length, 2);
});

test("fee lowers the cover price; past games skipped", () => {
  const games = [toGame(nba, "basketball")];
  const item = { label: "Spurs", match: "Spurs vs Cavaliers", category: "basketball", newOdds: 1.6 };
  const noFee = evaluateBoosts([item], games, { now: Date.parse("2026-12-15T12:00:00Z") }).checks[0];
  const fee = evaluateBoosts([item], games, { now: Date.parse("2026-12-15T12:00:00Z"), feePct: 2 }).checks[0];
  assert.ok(fee.legs[1].price < noFee.legs[1].price);
  assert.equal(evaluateBoosts([item], games, { now: Date.parse("2026-12-17T00:00:00Z") }).checks.length, 0);
});

test("fetchGames dedupes across tags and survives HTTP errors", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes("tag_slug=tennis")) return { ok: false, status: 500 };
    if (url.includes("tag_slug=boxing")) throw new Error("boom");
    return { ok: true, json: async () => [soccer, nba] };
  };
  const logs = [];
  const games = await fetchGames({ fetchImpl, tags: ["soccer", "basketball", "tennis", "boxing"], log: (t) => logs.push(t) });
  assert.equal(games.length, 2);
  assert.equal(calls.length, 4);
  assert.equal(logs.length, 2);
});
