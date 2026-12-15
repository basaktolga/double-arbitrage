// Pure filter logic for the opportunities list. Shared by the browser (app.js) and
// the server (alerts), and covered by test/filters.test.mjs.

/** Stake's normal book ("stake") and its boosted prices ("stake ★") both count. */
export const isStakeBook = (book) => String(book ?? "").trim().toLowerCase().startsWith("stake");

/** One name per site: "stake ★" and "stake" are the same site for filtering. */
export const siteOf = (book) => String(book ?? "").replace(/\s*★\s*$/, "").trim().toLowerCase();

/** True when at least one leg is on Stake (or the engine already said so). */
export const hasStakeLeg = (a) => a?.withStake === true || (a?.legs ?? []).some((l) => isStakeBook(l.book));

export const SOURCES = ["all", "boosted", "oddspapi", "polymarket", "local", "feed"];

export function sourceMatches(a, source) {
  switch (source) {
    case "boosted":
      return Boolean(a.boosted);
    case "oddspapi":
    case "polymarket":
    case "local":
    case "feed":
      return a.source === source;
    default:
      return true;
  }
}

/** Every site seen in the given arbs, sorted. */
export function sitesIn(arbs) {
  const s = new Set();
  for (const a of arbs ?? []) for (const l of a.legs ?? []) if (l.book) s.add(siteOf(l.book));
  return [...s].sort();
}

/** Clean a filter object read from storage or the form. */
export function normaliseFilters(f = {}) {
  const min = Number(f.minProfit);
  return {
    source: SOURCES.includes(f.source) ? f.source : "all",
    stakeOnly: f.stakeOnly === true || f.stakeOnly === "true",
    site: typeof f.site === "string" ? siteOf(f.site) : "",
    minProfit: Number.isFinite(min) ? Math.max(0, Math.min(100, min)) : 0,
  };
}

export function filterArbs(arbs, filters) {
  const f = normaliseFilters(filters);
  return (arbs ?? []).filter(
    (a) =>
      sourceMatches(a, f.source) &&
      (!f.stakeOnly || hasStakeLeg(a)) &&
      (!f.site || (a.legs ?? []).some((l) => siteOf(l.book) === f.site)) &&
      (Number(a.profitPct) || 0) >= f.minProfit,
  );
}
