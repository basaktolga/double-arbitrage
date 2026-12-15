// Runs the userscript's Bets10 (OBG) and 1xBet-platform readers the way local-tool/run.py does
// (window.__SOUP_SITE__ set, then window.__soup.scan()), against a fake site on localhost.
// The replies are made up in the shapes the old scrapers read; real sites may differ.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import http from "node:http";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const src = readFileSync(fileURLToPath(new URL("../../sites-userscript/site-odds.user.js", import.meta.url)), "utf8");
const START = Math.round(Date.now() / 1000) + 86400;

function fakeSite(routes) {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers });
    const path = req.url.split("?")[0];
    const body = routes[path] ? routes[path](new URL(req.url, "http://x").searchParams, req) : null;
    res.writeHead(body ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(body ?? { error: "no route" }));
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, seen, origin: `http://127.0.0.1:${server.address().port}` })));
}

function runScript({ origin, path, site, resources, obgHeaders }) {
  const loc = new URL(origin + path);
  const window = {
    __SOUP_SITE__: site,
    __SOUP_OBG_HEADERS__: obgHeaders || {},
    location: loc,
    fetch: (u, o = {}) => fetch(new URL(u, origin), { method: o.method, headers: o.headers, body: o.body }),
    performance: { getEntriesByType: () => resources.map((r) => ({ name: origin + r })) },
    document: { referrer: "", body: {}, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null },
    XMLHttpRequest: function () {},
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout: (f) => setTimeout(f, 0), // no politeness delays in tests
    clearTimeout, setInterval: () => 0, URL, URLSearchParams, TextDecoder, AbortController, console,
  };
  window.XMLHttpRequest.prototype = { open() {}, setRequestHeader() {} };
  window.window = window;
  window.top = window;
  window.self = window;
  vm.runInNewContext(src, Object.assign(window, { navigator: {} }), { filename: "site-odds.user.js" });
  assert.ok(window.__soup, "headless hook is exposed");
  return window.__soup;
}

test("headless 1xBet-platform reader: list + per-match replies, partner id reused", async () => {
  const game = (id, o1, o2) => ({ I: id, O1: o1, O2: o2, S: START, SI: 1, E: [{ T: 1, C: 2.2 }, { T: 2, C: 3.3 }, { T: 3, C: 3.1 }] });
  const { server, seen, origin } = await fakeSite({
    "/service-api/LineFeed/Get1x2_VZip": (q) => ({ Success: true, Value: q.get("sports") === "1" ? [game(5, "Alpha FC", "Beta FC")] : [] }),
    "/service-api/LineFeed/GetGameZip": (q) => ({ Success: true, Value: { I: Number(q.get("id")), O1: "Alpha FC", O2: "Beta FC", S: START, SI: 1,
      GE: [{ G: 17, E: [[{ T: 9, C: 1.8, P: 2.5 }], [{ T: 10, C: 2.0, P: 2.5 }]] }, { G: 19, E: [[{ T: 180, C: 1.66 }], [{ T: 181, C: 2.1 }]] }] } }),
  });
  try {
    const soup = runScript({ origin, path: "/en/line/football", site: { brand: "betandyou", platform: "xbet" },
      resources: ["/service-api/LineFeed/GetChampsZip?sport=1&lng=en&partner=42&country=190&gr=77"] });
    assert.equal(soup.platform, "xbet");
    const r = await soup.scan();
    assert.equal(r.events.length, 1);
    const types = JSON.parse(JSON.stringify(r.events[0].markets.map((m) => m.type).sort()));
    assert.deepEqual(types, ["1x2", "btts", "totals"]);
    const list = seen.find((s) => s.url.startsWith("/service-api/LineFeed/Get1x2_VZip"));
    assert.match(list.url, /partner=42/);
    assert.match(list.url, /country=190/);
    assert.ok(seen.some((s) => s.url.startsWith("/service-api/LineFeed/GetGameZip?id=5")));
  } finally { server.closeAllConnections(); server.close(); }
});

test("headless Bets10 reader: replays widget requests with the x-sb headers, opens events without odds", async () => {
  const start = new Date(START * 1000).toISOString();
  const { server, seen, origin } = await fakeSite({
    "/api/sb/v1/widgets/events-table/v2": (q, req) => (req.headers["x-sb-type"] !== "b2c" ? null : {
      data: { events: [{ id: "ev1", label: "Kasimpasa - Rizespor", startDate: start, categoryName: "Football" }] } }),
    "/api/sb/v1/widgets/event/v2": () => ({ data: { accordionSummaries: {
      "MW3W": { label: "Match Result", marketIds: ["m1"] }, "CORNERS": { label: "Total Corners", marketIds: ["m9"] } } } }),
    "/api/sb/v1/widgets/event-market/v1": (q) => {
      assert.equal(q.get("marketids"), "m1", "only the main markets are asked for");
      return { data: { markets: [{ id: "m1", eventId: "ev1", marketFriendlyName: "Match Result" }],
        marketSelections: [{ marketId: "m1", label: "Kasimpasa", odds: 2.4, sortOrder: 1 }, { marketId: "m1", label: "Draw", odds: 3.2, sortOrder: 2 },
          { marketId: "m1", label: "Rizespor", odds: 2.9, sortOrder: 3 }] } };
    },
  });
  try {
    const soup = runScript({ origin, path: "/en/sportsbook/football/turkey/turkey-super-lig", site: { brand: "bets10", platform: "obg" },
      resources: ["/api/sb/v1/widgets/events-table/v2?categoryIds=1&eventPhase=Prematch"], obgHeaders: { "x-sb-type": "b2c" } });
    const r = await soup.scan();
    assert.equal(r.events.length, 1, r.log.join("\n"));
    assert.equal(r.events[0].home, "Kasimpasa");
    assert.deepEqual(JSON.parse(JSON.stringify(r.events[0].markets)), [{ type: "1x2", prices: { 1: 2.4, X: 3.2, 2: 2.9 } }]);
    assert.ok(seen.every((s) => s.headers["x-sb-type"] === "b2c"), "every odds request carries the page's headers");
    assert.ok(soup.targets().some((u) => u.endsWith("/en/sportsbook/basketball")));
  } finally { server.closeAllConnections(); server.close(); }
});
