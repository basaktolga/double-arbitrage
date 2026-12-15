// Polymarket as the cover side for Stake boosts.
//
// Polymarket's public Gamma API lists every upcoming game with its moneyline markets.
// Two shapes matter:
//   • 2-way games (NBA, NHL, tennis, MMA…): one market whose outcomes are the two sides.
//   • 3-way soccer: three Yes/No markets — "Will A win?", "draw?", "Will B win?".
// A Stake boost on side S is covered by buying the opposite position:
//   • 2-way: the other side's token.
//   • 3-way: "No" on S's own market (pays if S does not win — draw included).
// Buying costs the ask; the ask of the second outcome / of "No" is 1 − best bid of the
// first outcome / of "Yes". Decimal odds = 1 / ask. Arb when 1/boost + ask < 1.
//
// Only public, documented endpoints are used, at a normal rate (one listing per tag).

import { nameScore, splitMatch, tokens, MATCH_THRESHOLD } from "./names.mjs";

// Polymarket often uses short names ("Spurs", "Cavaliers") where Stake writes the full
// club name ("San Antonio Spurs"). Accept a name when every token of the shorter one is
// found in the longer one; a game still needs BOTH sides to match.
const tokHit = (a, b) => a === b || (Math.min(a.length, b.length) >= 3 && (a.startsWith(b) || b.startsWith(a)));
export function looseScore(x, y) {
  const base = nameScore(x, y);
  const A = tokens(x);
  const B = tokens(y);
  if (!A.length || !B.length) return base;
  const [short, long] = A.length <= B.length ? [A, B] : [B, A];
  const covered = short.every((t) => long.some((u) => tokHit(t, u)));
  return covered ? Math.max(base, 0.9) : base;
}

const DRAW_RE = /^(draw|tie|berabere|beraberlik|x)$/i;
export function sideIn(label, game) {
  const l = String(label ?? "").trim();
  if (DRAW_RE.test(l)) return "X";
  const s1 = looseScore(l, game.home);
  const s2 = looseScore(l, game.away);
  if (Math.max(s1, s2) < MATCH_THRESHOLD || s1 === s2) return null;
  return s1 > s2 ? "1" : "2";
}

export const GAMMA = "https://gamma-api.polymarket.com";
export const DEFAULT_TAGS = ["soccer", "basketball", "tennis", "mma", "ufc", "boxing", "hockey", "esports", "american-football", "baseball", "cricket"];

const parse = (v) => {
  if (Array.isArray(v)) return v;
  try {
    return JSON.parse(v ?? "[]");
  } catch {
    return [];
  }
};

/** Fetch upcoming game events for the given tags. Returns a flat, de-duplicated list. */
export async function fetchGames({ fetchImpl = globalThis.fetch, tags = DEFAULT_TAGS, now = Date.now(), lookaheadHours = 48, log = () => {} } = {}) {
  const min = new Date(now).toISOString();
  const max = new Date(now + lookaheadHours * 3600_000).toISOString();
  const seen = new Map();
  for (const tag of tags) {
    const url = `${GAMMA}/events?active=true&closed=false&limit=100&tag_slug=${encodeURIComponent(tag)}&end_date_min=${min}&end_date_max=${max}&order=startTime&ascending=true`;
    try {
      const res = await fetchImpl(url, { headers: { accept: "application/json", "accept-encoding": "gzip" } });
      if (!res.ok) {
        log(`polymarket ${tag}: HTTP ${res.status}`);
        continue;
      }
      const list = await res.json();
      for (const e of Array.isArray(list) ? list : []) {
        const g = toGame(e, tag);
        if (g && !seen.has(g.id)) seen.set(g.id, g);
      }
    } catch (err) {
      log(`polymarket ${tag}: ${err.message}`);
    }
  }
  return [...seen.values()];
}

/** Normalise one Gamma event into a game, or null if it is not a plain head-to-head game. */
export function toGame(e, tag = "") {
  const title = String(e?.title ?? "");
  if (/ - /.test(title)) return null; // "A vs. B - Halftime Result", "- Exact Score"…
  const pair = splitMatch(title.replace(/\bvs\.\s/i, "vs "));
  if (!pair) return null;
  const ml = (e.markets ?? []).filter((m) => m.sportsMarketType === "moneyline" && m.active !== false && m.closed !== true);
  if (!ml.length) return null;
  const startMs = Date.parse(e.startTime ?? e.markets?.[0]?.gameStartTime ?? e.endDate ?? "") || null;
  const mk = (m) => ({
    question: String(m.question ?? ""),
    group: String(m.groupItemTitle ?? ""),
    outcomes: parse(m.outcomes).map(String),
    bid: Number(m.bestBid),
    ask: Number(m.bestAsk),
    spread: Number(m.spread),
    liquidity: Number(m.liquidity) || 0,
    slug: String(m.slug ?? ""),
  });
  const markets = ml.map(mk);
  const yesNo = markets.filter((m) => m.outcomes[0] === "Yes");
  const game = { id: String(e.id), slug: String(e.slug ?? ""), title, tag, home: pair.home, away: pair.away, startMs };
  if (yesNo.length >= 2) {
    game.kind = "3way";
    const draw = yesNo.find((m) => /draw/i.test(m.group) || /draw/i.test(m.question));
    const sideMarket = (name) =>
      yesNo
        .filter((m) => m !== draw)
        .map((m) => ({ m, s: looseScore(name, m.group || m.question) }))
        .sort((a, b) => b.s - a.s)[0];
    const h = sideMarket(pair.home);
    const a = sideMarket(pair.away);
    if (!draw || !h || !a || h.m === a.m || h.s < MATCH_THRESHOLD || a.s < MATCH_THRESHOLD) return null;
    game.markets = { "1": h.m, X: draw, "2": a.m };
  } else {
    const m = markets.find((x) => x.outcomes.length === 2 && x.outcomes[0] !== "Yes");
    if (!m) return null;
    game.kind = "2way";
    // Which outcome is the home side?
    const homeFirst = looseScore(pair.home, m.outcomes[0]) >= looseScore(pair.home, m.outcomes[1]);
    game.market = m;
    game.homeIdx = homeFirst ? 0 : 1;
  }
  return game;
}

/** Best game for a Stake "A vs B" string (order-insensitive). */
export function findGame(games, matchStr) {
  const pair = splitMatch(matchStr);
  if (!pair) return null;
  let best = null;
  for (const g of games) {
    const straight = Math.min(looseScore(pair.home, g.home), looseScore(pair.away, g.away));
    const swapped = Math.min(looseScore(pair.home, g.away), looseScore(pair.away, g.home));
    const score = Math.max(straight, swapped);
    if (score < MATCH_THRESHOLD) continue;
    if (!best || score > best.score) best = { game: g, score };
  }
  return best?.game ?? null;
}

/**
 * The cover for a boost on `side` ("1" | "X" | "2"):
 * { selection, price (decimal), ask, spread, liquidity, url } or null.
 */
export function coverFor(game, side) {
  const url = `https://polymarket.com/event/${game.slug}`;
  const ok = (ask) => ask > 0 && ask < 1;
  if (game.kind === "3way") {
    const m = game.markets[side];
    if (!m || !(m.bid >= 0)) return null;
    const ask = round(1 - m.bid, 4); // buy "No"
    if (!ok(ask)) return null;
    const who = side === "X" ? "Draw" : side === "1" ? game.home : game.away;
    const selection = side === "X" ? "NO — draw" : `NO — ${who} wins`;
    return { selection, price: 1 / ask, ask, spread: m.spread, liquidity: m.liquidity, url };
  }
  if (side === "X") return null; // no draw outcome in a 2-way market
  const m = game.market;
  const boostedIdx = side === "1" ? game.homeIdx : 1 - game.homeIdx;
  const coverIdx = 1 - boostedIdx;
  // Ask for outcome 0 is bestAsk; ask for outcome 1 is 1 − bestBid.
  const ask = round(coverIdx === 0 ? m.ask : 1 - m.bid, 4);
  if (!ok(ask)) return null;
  return { selection: m.outcomes[coverIdx], price: 1 / ask, ask, spread: m.spread, liquidity: m.liquidity, url };
}

/**
 * Compare Stake boosted items against Polymarket.
 * Returns { arbs, checks, unmatched } in the app's common arb shape.
 */
export function evaluateBoosts(items, games, { now = Date.now(), uploadedAt = null, feePct = 0, minLeadMinutes = 0 } = {}) {
  const checks = [];
  const unmatched = [];
  const ageSec = uploadedAt ? Math.max(0, Math.round((now - uploadedAt) / 1000)) : null;
  for (const item of items) {
    const game = findGame(games, item.match);
    if (!game) {
      unmatched.push({ ...item, reason: "polymarket: no matching game" });
      continue;
    }
    if (game.startMs && game.startMs < now + minLeadMinutes * 60_000) continue;
    const side = sideIn(item.label, game);
    if (!side) {
      unmatched.push({ ...item, reason: "polymarket: boosted selection is not a match-winner pick" });
      continue;
    }
    const cover = coverFor(game, side);
    if (!cover) {
      unmatched.push({ ...item, reason: side === "X" ? "polymarket: no draw market for this game" : "polymarket: no price" });
      continue;
    }
    const coverPrice = cover.price * (1 - feePct / 100) + feePct / 100; // fee on winnings
    const legs = [
      { selection: item.label, book: "stake ★", price: item.newOdds, oldPrice: item.oldOdds, boosted: true, limit: null, ageSec },
      { selection: cover.selection, book: "polymarket", price: round(coverPrice, 4), boosted: false, limit: null, ageSec: 0, ask: cover.ask, spread: cover.spread, liquidity: Math.round(cover.liquidity), url: cover.url },
    ];
    const sumInv = legs.reduce((s, l) => s + 1 / l.price, 0);
    for (const l of legs) l.share = 1 / l.price / sumInv;
    const row = {
      source: "polymarket",
      fixtureId: null,
      event: `${game.home} vs ${game.away}`,
      startTime: game.startMs ? Math.round(game.startMs / 1000) : null,
      sport: game.tag,
      market: game.kind === "3way" ? "Result (boost vs Polymarket NO)" : "Winner (boost vs Polymarket)",
      marketType: "boost-cover",
      complete: true,
      sameBook: false,
      profitPct: round((1 / sumInv - 1) * 100, 3),
      sumInv,
      boosted: true,
      boostedMarket: true,
      legs,
      maxTotal: null,
      wideSpread: cover.spread > 0.03,
      boostedItem: item,
    };
    checks.push(row);
  }
  checks.sort((a, b) => b.profitPct - a.profitPct);
  return { arbs: checks.filter((c) => c.profitPct > 0), checks, unmatched };
}

function round(x, d) {
  const f = 10 ** d;
  return Math.round(x * f) / f;
}
