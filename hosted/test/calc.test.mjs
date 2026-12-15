import test from "node:test";
import assert from "node:assert/strict";
import { hedge, arb, lossBonus, freeBet } from "../public/calc.mjs";

test("hedge equalises both results", () => {
  const h = hedge({ stake: 100, siteOdds: 2.5, coverOdds: 1.8 });
  assert.equal(h.coverStake, 138.89);
  // site wins: 250 - 100 - 138.89; cover wins: 138.89 * 1.8 - 138.89 - 100
  assert.equal(h.net, 11.11);
  assert.equal(hedge({ stake: 100, siteOdds: 1, coverOdds: 2 }), null);
});

test("arb splits a budget or sizes from one fixed leg", () => {
  const a = arb({ odds: [2.1, 2.05], total: 100 });
  assert.deepEqual(a.stakes, [49.4, 50.6]);
  assert.ok(a.profit > 3 && a.profit < 4);
  const b = arb({ odds: [2.6, 3.8, 3.0], fixed: { index: 0, stake: 50 } });
  assert.equal(b.stakes[0], 50);
  assert.equal(b.stakes[1], r(50 * 2.6 / 3.8));
  assert.ok(b.profitPct > 1.5);
  const loss = arb({ odds: [1.8, 1.9], total: 100 });
  assert.ok(loss.profit < 0);
  assert.equal(arb({ odds: [2], total: 100 }), null);
  assert.equal(arb({ odds: [2, 2] }), null);
});
const r = (x) => Math.round(x * 100) / 100;

test("loss bonus: both results pay the same", () => {
  const x = lossBonus({ stake: 100, bonusPct: 25, siteOdds: 2.0, coverOdds: 2.0, cashPct: 70 });
  assert.equal(x.bonusCash, 17.5);
  assert.equal(x.coverStake, 91.25);
  assert.equal(x.ifSiteWins, x.ifSiteLoses);
  assert.equal(x.evPerRound, 8.75);
  assert.equal(lossBonus({ stake: 100, bonusPct: 25, siteOdds: 0.5, coverOdds: 2, cashPct: 70 }), null);
});

test("free bet EV and lock-in", () => {
  const f = freeBet({ amount: 50, siteOdds: 5, marginPct: 5 });
  assert.equal(f.winIfItWins, 200);
  assert.equal(f.ev, r(200 / 5 / 1.05));
  assert.equal(f.coverStake, undefined);
  const g = freeBet({ amount: 50, siteOdds: 5, marginPct: 5, coverOdds: 1.25 });
  assert.equal(g.coverStake, 160);
  assert.equal(g.lockedProfit, 40);
  assert.equal(g.lockedPct, 80);
});
