// Tests for the pure readers inside sites-userscript/site-odds.user.js.
// The userscript exports them through `module.exports` when no browser is around.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const src = readFileSync(fileURLToPath(new URL("../../sites-userscript/site-odds.user.js", import.meta.url)), "utf8");
const sandbox = { module: { exports: {} }, TextDecoder, URL, console };
vm.runInNewContext(src, sandbox, { filename: "site-odds.user.js" });
const U = sandbox.module.exports;

const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
const LATER = Date.UTC(2026, 11, 16, 18, 0, 0);
const plain = (x) => JSON.parse(JSON.stringify(x));
const fb = () => U.FeedBuilder();

test("brands and platform hosts are recognised", () => {
  assert.equal(U.brandFor("stake.com").brand, "stake");
  assert.equal(U.brandFor("www.hepbet123.com").platform, "betconstruct");
  assert.equal(U.brandFor("casinoper845.com").brand, "casinoper");
  assert.equal(U.brandFor("dumanbet920.com").platform, "betsolutions");
  assert.equal(U.brandFor("example.com"), null);
  assert.equal(U.platformHostFor("sport.dtnhc.com"), "digitain");
  assert.equal(U.platformHostFor("sport.cnsprt2.com"), "digitain");
  assert.equal(U.platformHostFor("sports2.privesports.com"), "betby");
});

test("toUnix handles ms, seconds, ISO and /Date()/", () => {
  assert.equal(U.toUnix(LATER), LATER / 1000);
  assert.equal(U.toUnix(LATER / 1000), LATER / 1000);
  assert.equal(U.toUnix("2026-12-16T18:00:00Z"), LATER / 1000);
  assert.equal(U.toUnix(`/Date(${LATER})/`), LATER / 1000);
  assert.equal(U.toUnix(""), null);
});

test("FeedBuilder keeps complete markets and half-line totals only", () => {
  const b = fb();
  const ev = b.event("soccer", "Fenerbahçe", "Galatasaray", LATER);
  assert.equal(b.market(ev, "1x2", { 1: "2.10", X: "3,40", 2: 3.5 }), true);
  assert.equal(b.market(ev, "1x2", { 1: 2.1, X: 3.4 }), false, "missing outcome");
  assert.equal(b.market(ev, "totals", { over: 1.9, under: 1.9 }, 2), false, "whole line can push");
  assert.equal(b.market(ev, "totals", { over: 1.9, under: 1.9 }, 2.25), false, "quarter line");
  assert.equal(b.market(ev, "totals", { over: 1.85, under: 1.95 }, 2.5), true);
  assert.equal(b.event("soccer", "A", "a", LATER), null, "same team twice");
  const list = plain(b.list());
  assert.equal(list.length, 1);
  assert.equal(list[0].startTime, LATER / 1000);
  assert.deepEqual(list[0].markets[0], { type: "1x2", prices: { 1: 2.1, X: 3.4, 2: 3.5 } });
  assert.deepEqual(list[0].markets[1], { type: "totals", line: 2.5, prices: { over: 1.85, under: 1.95 } });
});

test("Stake rows: 1x2, moneyline, totals and BTTS; live rows skipped", () => {
  const href = (sport, ms) => `/sports/${sport}/turkey/super-lig/${ms}-fenerbahce-sk-galatasaray`;
  const rows = [
    { href: href("soccer", LATER), teams: ["Fenerbahçe SK", "Galatasaray"], label: "1x2",
      outcomes: [{ name: "Fenerbahçe SK", odds: "2.40" }, { name: "Draw", odds: "3.30" }, { name: "Galatasaray", odds: "2.90" }] },
    { href: href("soccer", LATER), teams: ["Fenerbahçe SK", "Galatasaray"], label: "Asian Total",
      outcomes: [{ name: "Over 2.5", odds: "1.80" }, { name: "Under 2.5", odds: "2.00" }] },
    { href: href("soccer", LATER), teams: ["Fenerbahçe SK", "Galatasaray"], label: "Asian Total",
      outcomes: [{ name: "Over 3", odds: "2.30" }, { name: "Under 3", odds: "1.60" }] },
    { href: href("soccer", LATER), title: "Fenerbahçe SK - Galatasaray", label: "Both Teams to Score",
      outcomes: [{ name: "Yes", odds: "1.70" }, { name: "No", odds: "2.05" }] },
    { href: "/sports/basketball/usa/nba/" + LATER + "-lakers-celtics", teams: ["Los Angeles Lakers", "Boston Celtics"],
      label: "Winner (Incl. Overtime)", outcomes: [{ name: "Lakers", odds: "1.95" }, { name: "Celtics", odds: "1.87" }] },
    { href: href("soccer", NOW - 3600e3), teams: ["Live A", "Live B"], label: "1x2",
      outcomes: [{ name: "A", odds: "2" }, { name: "X", odds: "3" }, { name: "B", odds: "4" }] },
  ];
  const b = fb();
  assert.equal(U.parseStakeRows(rows, b, NOW), 4);
  const list = plain(b.list());
  assert.equal(list.length, 2);
  const fb1 = list.find((e) => e.sport === "soccer");
  assert.deepEqual(fb1.markets.map((m) => m.type).sort(), ["1x2", "btts", "totals"]);
  assert.equal(fb1.markets.find((m) => m.type === "totals").line, 2.5);
  const nba = list.find((e) => e.sport === "basketball");
  assert.deepEqual(nba.markets[0], { type: "moneyline", prices: { 1: 1.95, 2: 1.87 } });
});

const digitainFamily = [
  { Id: 101, N: "Besiktas - Trabzonspor", EPTId: 0, SN: "Soccer", D: "2026-12-16T18:00:00",
    StakeTypes: [
      { N: "1x2", Stakes: [{ GN: "1x2", N: "W1", F: 2.05 }, { GN: "1x2", N: "X", F: 3.5 }, { GN: "1x2", N: "W2", F: 3.6 }] },
      { N: "Total", Stakes: [{ N: "Over", A: 2.5, F: 1.9 }, { N: "Under", A: 2.5, F: 1.9 }, { N: "Over", A: 3, F: 2.6 }, { N: "Under", A: 3, F: 1.5 }] },
      { N: "Handicap", Stakes: [{ N: "W1", A: -1, F: 3.1 }, { N: "W2", A: 1, F: 1.35 }] },
      { N: "Both Teams To Score", Stakes: [{ N: "Yes", F: 1.75 }, { N: "No", F: 2.0 }] },
    ] },
  { Id: 102, N: "Corners", EPTId: 4, SEPN: "Corners",
    StakeTypes: [{ N: "Total", Stakes: [{ N: "Over", A: 9.5, F: 1.8 }, { N: "Under", A: 9.5, F: 1.9 }] }] },
];

test("Digitain: XOR-obfuscated body decodes", () => {
  const json = JSON.stringify(digitainFamily);
  const bytes = Uint8Array.from(Buffer.from(json, "utf8"), (c) => c ^ 8);
  assert.deepEqual(plain(U.decodeDigitain(bytes)), digitainFamily);
  assert.deepEqual(plain(U.decodeDigitain(new TextEncoder().encode(json))), digitainFamily, "plain JSON passes through");
});

test("Digitain: main event parsed, sub-events and handicaps ignored", () => {
  const b = fb();
  assert.equal(U.parseDigitain(digitainFamily, b), 3);
  const [e] = plain(b.list());
  assert.equal(e.home, "Besiktas");
  assert.equal(e.sport, "soccer");
  assert.deepEqual(e.markets.find((m) => m.type === "1x2").prices, { 1: 2.05, X: 3.5, 2: 3.6 });
  assert.deepEqual(e.markets.filter((m) => m.type === "totals").map((m) => m.line), [2.5]);
  assert.deepEqual(plain(U.digitainIds({ Data: [{ Id: 7, N: "A - B" }, { Id: 8, N: "C - D", EPTId: 4 }] })), [7]);
});

test("Betby: Betradar market ids map to our markets", () => {
  const json = { events: {
    e1: { desc: { scheduled: LATER / 1000, sport: "1", competitors: [{ name: "Arsenal" }, { name: "Chelsea" }] },
      markets: {
        1: { "": { 1: { k: "2.2" }, 2: { k: "3.4" }, 3: { k: "3.2" } } },
        18: { "total=2.5": { 12: { k: "1.95" }, 13: { k: "1.85" } }, "total=2.75": { 12: { k: "2.1" }, 13: { k: "1.7" } } },
        29: { "": { 74: { k: "1.7" }, 76: { k: "2.1" } } },
      } },
    e2: { desc: { scheduled: LATER / 1000, sport: "5", competitors: [{ name: "Sinner J." }, { name: "Alcaraz C." }] },
      markets: { 186: { "": { 4: { k: "1.8" }, 5: { k: "2.0" } } } } },
    e3: { desc: { scheduled: NOW / 1000 - 60, sport: "1", competitors: [{ name: "Live" }, { name: "Game" }] },
      markets: { 1: { "": { 1: { k: "2" }, 2: { k: "3" }, 3: { k: "4" } } } } },
  } };
  const b = fb();
  assert.equal(U.parseBetby(json, b, NOW), 4);
  const list = plain(b.list());
  assert.equal(list.length, 2);
  assert.equal(list.find((e) => e.home === "Sinner J.").sport, "tennis");
  assert.deepEqual(list[0].markets.find((m) => m.type === "totals"), { type: "totals", line: 2.5, prices: { over: 1.95, under: 1.85 } });
});

test("BetConstruct swarm result parses prematch games", () => {
  const data = { sport: { 1: { alias: "Soccer", region: { 9: { competition: { 5: { game: {
    77: { team1_name: "Başakşehir", team2_name: "Göztepe", start_ts: LATER / 1000, type: 0, market: {
      a: { market_type: "P1XP2", event: { x: { type: "P1", price: 1.9 }, y: { type: "X", price: 3.4 }, z: { type: "P2", price: 4.2 } } },
      b: { market_type: "OverUnder", base: 2.5, event: { x: { type: "Over", price: 1.8 }, y: { type: "Under", price: 2.0 } } },
      c: { market_type: "BothTeamsToScore", event: { x: { type: "Yes", price: 1.8 }, y: { type: "No", price: 1.95 } } },
    } },
    78: { team1_name: "Live", team2_name: "Game", start_ts: LATER / 1000, type: 1, market: {} },
  } } } } } } } };
  const b = fb();
  assert.equal(U.parseSwarm(data, b, NOW), 3);
  const [e] = plain(b.list());
  assert.equal(e.home, "Başakşehir");
  assert.equal(e.markets.length, 3);
});

test("Pronet / LSports JSON parses 1X2, totals and BTTS", () => {
  const json = { Data: [{
    Fixture: { StartDate: "2026-12-16T18:00:00Z", Sport: { Name: "Football" },
      Participants: [{ Name: "Galatasaray", Position: "1" }, { Name: "Samsunspor", Position: "2" }] },
    Markets: [
      { Id: 1, Bets: [{ Name: "1", Price: "1.45" }, { Name: "X", Price: "4.6" }, { Name: "2", Price: "6.5" }] },
      { Id: 2, Bets: [{ Name: "Over", Line: "2.5", Price: "1.7" }, { Name: "Under", Line: "2.5", Price: "2.1" },
        { Name: "Over", Line: "3.0", Price: "2.3" }, { Name: "Under", Line: "3.0", Price: "1.6" }] },
      { Id: 17, Bets: [{ Name: "Yes", Price: "1.9" }, { Name: "No", Price: "1.85" }] },
    ],
  }] };
  const b = fb();
  assert.equal(U.parseLsports(json, b, NOW), 3);
  const [e] = plain(b.list());
  assert.equal(e.sport, "soccer");
  assert.equal(e.startTime, LATER / 1000);
});

test("BetSolutions events parse Turkish market and outcome names", () => {
  const events = [{ HomeTeamName: "Kasımpaşa", AwayTeamName: "Alanyaspor", StartDate: `/Date(${LATER})/`, SportId: 1,
    EventMarkets: [
      { M: 1, Oc: [{ N: "1", O: 2.3 }, { N: "X", O: 3.2 }, { N: "2", O: 3.0 }] },
      { M: 2, A: '{"h":"2.5"}', Oc: [{ N: "Üst", O: 1.75 }, { N: "Alt", O: 2.0 }] },
      { M: 3, Oc: [{ N: "Var", O: 1.7 }, { N: "Yok", O: 2.05 }] },
    ] }];
  const b = fb();
  assert.equal(U.parseBetSolutions(events, b, { 1: "Maç Sonucu", 2: "Alt/Üst", 3: "Karşılıklı Gol" }, NOW), 3);
  const [e] = plain(b.list());
  assert.deepEqual(e.markets.find((m) => m.type === "totals"), { type: "totals", line: 2.5, prices: { over: 1.75, under: 2 } });
});

test("the copy served by the app matches sites-userscript/", () => {
  const served = readFileSync(fileURLToPath(new URL("../public/site-odds.user.js", import.meta.url)), "utf8");
  assert.equal(served, src, "run: cp sites-userscript/site-odds.user.js hosted/public/");
});

test("the server address is cleaned up from whatever was typed", () => {
  assert.equal(U.serverOrigin("arb-finder-x09a.onrender.com"), "https://arb-finder-x09a.onrender.com");
  assert.equal(U.serverOrigin(" https://arb-finder-x09a.onrender.com/ "), "https://arb-finder-x09a.onrender.com");
  assert.equal(U.serverOrigin("https://arb-finder-x09a.onrender.com/site-odds.user.js#x"), "https://arb-finder-x09a.onrender.com");
  assert.equal(U.serverOrigin("HTTPS://Arb.example.com"), "https://arb.example.com");
  assert.equal(U.serverOrigin("http://localhost:10000/api"), "http://localhost:10000");
  assert.equal(U.serverOrigin("not a url"), "");
  assert.equal(U.serverOrigin(""), "");
});

test("upload errors say what went wrong", () => {
  const o = "https://arb.example.com";
  assert.match(U.uploadErrorText(new Error("HTTP 401"), o), /Wrong upload key/);
  assert.match(U.uploadErrorText(new Error("HTTP 413"), o), /Too much data/);
  assert.match(U.uploadErrorText(new Error("HTTP 404"), o), /not the Arb Finder/);
  assert.match(U.uploadErrorText(new Error("HTTP 502"), o), /server failed/);
  assert.match(U.uploadErrorText(new Error("timeout"), o), /arb\.example\.com did not answer.*wake/);
  assert.match(U.uploadErrorText(new Error("network error"), o), /Could not reach arb\.example\.com.*all websites/);
});

// ── 1xBet platform and Bets10 (OBG). Shapes follow the LineFeed / widget replies the old
//    bwin-scraper and bson-scraper read; not yet checked against a live reply. ──
test("xbet: list game with 1X2, totals and BTTS (E and AE), live and started games skipped", () => {
  const start = Math.round(LATER / 1000);
  const json = { Success: true, Value: [
    { I: 11, O1: "Galatasaray", O2: "Fenerbahce", S: start, SI: 1,
      E: [{ T: 1, C: 2.1, G: 1 }, { T: 2, C: 3.4, G: 1 }, { T: 3, C: 3.2, G: 1 }],
      AE: [{ G: 17, ME: [{ T: 9, C: 1.85, P: 2.5 }, { T: 10, C: 1.95, P: 2.5 }, { T: 9, C: 1.5, P: 2 }, { T: 10, C: 2.5, P: 2 }] },
           { G: 19, ME: [{ T: 180, C: 1.7 }, { T: 181, C: 2.05 }] }] },
    { I: 12, O1: "Old", O2: "Game", S: Math.round(NOW / 1000) - 60, SI: 1, E: [{ T: 1, C: 2 }, { T: 2, C: 3 }, { T: 3, C: 4 }] },
  ] };
  const b = fb();
  U.parseXbet(json, b, NOW);
  const ev = plain(b.list());
  assert.equal(ev.length, 1);
  assert.equal(ev[0].sport, "soccer");
  assert.equal(ev[0].home, "Galatasaray");
  const by = Object.fromEntries(ev[0].markets.map((m) => [m.type + (m.line ?? ""), m.prices]));
  assert.deepEqual(by["1x2"], { 1: 2.1, X: 3.4, 2: 3.2 });
  assert.deepEqual(by["totals2.5"], { over: 1.85, under: 1.95 });
  assert.equal(by["totals2"], undefined, "whole lines are dropped");
  assert.deepEqual(by.btts, { yes: 1.7, no: 2.05 });
  assert.deepEqual(plain(U.xbetIds(json)), [11, 12]);
});

test("xbet: GetGameZip reply (GE groups) and tennis winner", () => {
  const json = { Success: true, Value: { I: 77, O1: "Player A", O2: "Player B", S: Math.round(LATER / 1000), SI: 4,
    GE: [{ G: 101, E: [[{ T: 401, C: 1.6 }], [{ T: 402, C: 2.3 }]] }] } };
  const b = fb();
  U.parseXbet(json, b, NOW);
  const ev = plain(b.list());
  assert.equal(ev[0].sport, "tennis");
  assert.deepEqual(ev[0].markets, [{ type: "moneyline", prices: { 1: 1.6, 2: 2.3 } }]);
});

test("obg: events, markets and selections from widget replies", () => {
  const start = new Date(LATER).toISOString();
  const r1 = { data: { events: [
    { id: "e1", label: "Besiktas - Trabzonspor", startDate: start, categoryName: "Football", phase: "Prematch" },
    { id: "e2", participants: [{ label: "Team X", side: 1 }, { label: "Team Y", side: 2 }], startDate: start },
  ] } };
  const r2 = { data: {
    markets: [
      { id: "m1", eventId: "e1", marketFriendlyName: "Match Result" },
      { id: "m2", eventId: "e1", marketFriendlyName: "Total Goals" },
      { id: "m3", eventId: "e1", marketFriendlyName: "Both Teams To Score" },
      { id: "m4", eventId: "e1", marketFriendlyName: "1st Half - Total Goals" },
    ],
    marketSelections: [
      { id: "s1", marketId: "m1", label: "Besiktas", odds: 2.05, sortOrder: 1 },
      { id: "s2", marketId: "m1", label: "Draw", odds: 3.5, sortOrder: 2 },
      { id: "s3", marketId: "m1", label: "Trabzonspor", odds: 3.6, sortOrder: 3 },
      { id: "s4", marketId: "m2", label: "Over 2.5", odds: 1.9, sortOrder: 1 },
      { id: "s5", marketId: "m2", label: "Under 2.5", odds: 1.9, sortOrder: 2 },
      { id: "s6", marketId: "m3", label: "Yes", odds: 1.75, sortOrder: 1 },
      { id: "s7", marketId: "m3", label: "No", odds: 2.0, sortOrder: 2 },
      { id: "s8", marketId: "m4", label: "Over 0.5", odds: 1.3, sortOrder: 1 },
      { id: "s9", marketId: "m4", label: "Under 0.5", odds: 3.2, sortOrder: 2 },
    ] } };
  const acc = U.obgCollect(r1);
  U.obgCollect(r2, acc);
  assert.deepEqual(plain(U.obgMissing(acc)), ["e2"]);
  const b = fb();
  U.parseObg(acc, b, NOW);
  const ev = plain(b.list());
  assert.equal(ev.length, 1);
  assert.equal(ev[0].home, "Besiktas");
  assert.equal(ev[0].sport, "soccer");
  const by = Object.fromEntries(ev[0].markets.map((m) => [m.type + (m.line ?? ""), m.prices]));
  assert.deepEqual(by["1x2"], { 1: 2.05, X: 3.5, 2: 3.6 });
  assert.deepEqual(by["totals2.5"], { over: 1.9, under: 1.9 });
  assert.deepEqual(by.btts, { yes: 1.75, no: 2 });
  assert.equal(by["totals0.5"], undefined, "first-half totals are skipped");
});

test("new brands: Bets10 and 1xBet-platform mirrors", () => {
  assert.deepEqual(plain(U.brandFor("www.10057bets10.com")), { brand: "bets10", platform: "obg" });
  assert.deepEqual(plain(U.brandFor("betandyou-42599.top")), { brand: "betandyou", platform: "xbet" });
  assert.deepEqual(plain(U.brandFor("1xbet.com")), { brand: "1xbet", platform: "xbet" });
  assert.equal(U.brandFor("betwinner-52364.pro").platform, "xbet");
});
