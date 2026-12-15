// Calculator maths for the Calculator tab. Pure functions, no DOM, so they can be tested.
// Odds are decimal. Every function returns null when the inputs can't give an answer.

const ok = (...xs) => xs.every((x) => Number.isFinite(x));
const odds = (x) => Number.isFinite(x) && x > 1;
const r2 = (x) => Math.round(x * 100) / 100;

/**
 * Hedge a site bet: you staked `stake` at `siteOdds`; cover the other side at `coverOdds`
 * so the result is the same whichever side wins.
 */
export function hedge({ stake, siteOdds, coverOdds }) {
  if (!ok(stake) || stake <= 0 || !odds(siteOdds) || !odds(coverOdds)) return null;
  const cover = (stake * siteOdds) / coverOdds;
  const net = stake * siteOdds - stake - cover;
  return { coverStake: r2(cover), net: r2(net), totalStaked: r2(stake + cover), netPct: r2((net / (stake + cover)) * 100) };
}

/**
 * Arbitrage stakes for 2 or 3 outcomes. Give `total` to split a budget, or `fixed: { index, stake }`
 * to set one leg and size the others from it.
 */
export function arb({ odds: list, total, fixed }) {
  const o = (list ?? []).map(Number);
  if (o.length < 2 || o.length > 3 || !o.every(odds)) return null;
  const sumInv = o.reduce((s, x) => s + 1 / x, 0);
  let T;
  if (fixed && Number.isInteger(fixed.index) && o[fixed.index] && fixed.stake > 0) {
    T = fixed.stake * o[fixed.index] * sumInv;
  } else if (ok(total) && total > 0) {
    T = total;
  } else return null;
  const stakes = o.map((x) => (T / x) / sumInv);
  const ret = T / sumInv;
  return { stakes: stakes.map(r2), total: r2(T), return: r2(ret), profit: r2(ret - T), profitPct: r2((1 / sumInv - 1) * 100), sumInv };
}

/**
 * First-deposit loss bonus: you stake `stake` at `siteOdds`; if it loses, the site credits
 * `bonusPct`% of the stake as a bonus, of which you expect to turn `cashPct`% into cash.
 * Cover the other side at `coverOdds` so both results pay the same.
 */
export function lossBonus({ stake, bonusPct, siteOdds, coverOdds, cashPct }) {
  if (!ok(stake, bonusPct, cashPct) || stake <= 0 || bonusPct < 0 || cashPct < 0 || !odds(siteOdds) || !odds(coverOdds)) return null;
  const bonusCash = (stake * bonusPct * cashPct) / 10000;
  const cover = (stake * siteOdds - bonusCash) / coverOdds;
  if (cover < 0) return null;
  const ifSiteWins = stake * (siteOdds - 1) - cover;
  const ifSiteLoses = -stake + cover * (coverOdds - 1) + bonusCash;
  return { coverStake: r2(cover), bonusCash: r2(bonusCash), evPerRound: r2(ifSiteWins), ifSiteWins: r2(ifSiteWins), ifSiteLoses: r2(ifSiteLoses) };
}

/**
 * Free bet (stake not returned). EV uses the site's margin to estimate the fair win chance.
 * With `coverOdds`, also the stake that locks the same profit on both results.
 */
export function freeBet({ amount, siteOdds, marginPct = 5, coverOdds }) {
  if (!ok(amount, marginPct) || amount <= 0 || marginPct < 0 || !odds(siteOdds)) return null;
  const win = amount * (siteOdds - 1);
  const fairProb = 1 / siteOdds / (1 + marginPct / 100);
  const out = { winIfItWins: r2(win), ev: r2(win * fairProb), evPct: r2(((win * fairProb) / amount) * 100) };
  if (odds(coverOdds)) {
    const cover = win / coverOdds;
    out.coverStake = r2(cover);
    out.lockedProfit = r2(win - cover);
    out.lockedPct = r2(((win - cover) / amount) * 100);
  }
  return out;
}
