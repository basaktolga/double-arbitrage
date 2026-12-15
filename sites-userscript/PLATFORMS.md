# Where each platform's odds come from

`site-odds.user.js` runs one reader per platform. Every reader turns what it finds into the
feed format and uploads it to `POST <server>/api/feed/upload` with the `X-Upload-Key` header:

```json
{ "book": "casinoper", "scrapedAt": 1765800000, "events": [
  { "sport": "soccer", "home": "Besiktas", "away": "Trabzonspor", "startTime": 1765908000,
    "markets": [ { "type": "1x2", "prices": { "1": 2.05, "X": 3.5, "2": 3.6 } },
                 { "type": "totals", "line": 2.5, "prices": { "over": 1.9, "under": 1.9 } } ] } ] }
```

Rules shared by every reader:

- Pre-match only. Anything that has started is dropped.
- Markets: 1X2, moneyline (2-way winner), totals and BTTS. Totals are kept only on half lines
  (2.5, 3.5 …), because whole and quarter lines can push and would make a fake arbitrage.
- `book` is the brand in lower case (`hepbet`, `casinoper`, …), taken from the site's host name
  (see `BRANDS` at the top of the script). Inside a sportsbook iframe the brand comes from the
  parent page (`document.referrer`).
- The server replaces a book's feed on every upload, so the script keeps everything it has seen
  for 45 minutes and uploads the whole set each time.
- The readers never sign in, place bets or touch the account. They read the same public odds
  the page already shows. API readers fetch again the requests the page itself made, found with
  `performance.getEntriesByType('resource')`.

Status of each platform as of this version:

| Platform | Odds source | Checked against a live page |
|---|---|---|
| Stake | page DOM | Yes, page structure read in a browser (no sign-in) |
| Digitain | XOR-obfuscated JSON | No, built from `exonbet-scraper/` |
| BetConstruct | swarm WebSocket | No, built from the known swarm protocol |
| Pronet | LSports-style REST JSON | No, built from the known LSports shape |
| Betby | SptPub JSON | No, built from `rainbet-scraper/` |
| BetSolutions | SignalR hub | No, built from `betsolutions-scraper/` |
| Betsson OBG (Bets10) | widget JSON with `x-sb-*` headers | No, built from `bson-scraper/` |
| 1xBet platform (1xBet, Betandyou, Betwinner, Melbet) | LineFeed JSON | No, built from `bwin-scraper/` |
| Eris Gaming | GraphQL | No reader yet |

The build browser sits in the United States. Rainbet showed its "not available in the United
States" page and the exonbet mirror did not connect, and the brief rules out signing in to any
account, so only Stake could be checked by hand. Every other reader needs a first run on the
phone with **Debug** if it uploads nothing.

---

## Stake (book `stake`)

- **Source:** the page DOM, because Stake's GraphQL needs a session token.
- **Pages:** `https://stake.com/sports/<sport>` and the country/league pages under it.
  "Scan all sports" walks soccer, basketball, tennis, MMA and ice hockey plus their country pages.
- **Fixture rows:** each row has a link
  `/sports/<sport>/<country>/<league>/<13-digit start time in ms>-<slug>`. The link text is
  `Home - Away`, and both team links share that href. The start time comes from the 13 digits.
- **Market label:** the row shows the market name (`1x2`, `Winner (Incl. Overtime)` for the NBA).
  The reader switches the **Market** dropdown (`Winner` → `Total`, then `Both Teams to Score` on
  soccer) and reads each view. The Total view is labelled `Asian Total` and also lists whole lines
  (2, 3), which are skipped.
- **Outcomes:** `[data-testid="fixture-outcome"]` buttons, name in
  `[data-testid="outcome-button-name"]`, decimal odds as text (`1.54`). Totals read as
  `Over 2.5` / `Under 2.5`, BTTS as `Yes` / `No`.
- **IDs:** none needed. Events are matched across sites by team names and start time.
- **Odds encoding:** plain decimal.

## Digitain (Hipercasino, Casinoper, Bahisnow, Casilot, Napolibet, Betsnice, Bahisteyim, Exonbet)

- **Source:** the sportsbook iframe (`sport.dtnhc.com`, `sport.cnsprt2.com` …). The script runs
  inside the iframe and takes the brand from the parent page.
- **URL pattern:**
  `https://sport.cnsprt2.com/<guid>/common/getevent?eventId=<id>&isLive=false&langId=2&partnerId=<partner>`
  for one match family, plus the list requests (`gettopeventslist`, `…eventslist…`) the page makes.
  The reader re-fetches the list requests it saw, collects match ids from them, then calls
  `getevent` for up to 150 matches, 150–350 ms apart. `langId=2` (English) keeps names ASCII.
- **Odds encoding:** the body is XORed with one byte (key 8 so far). A framing byte (0x04)
  overwrites one byte every 8192 bytes. The decoder tries the key from the first bytes, then all
  256, drops control characters and parses the JSON (same method as `exonbet-scraper/`).
- **Shape:** an array of events. The main match has `N: "Home - Away"`, `EPTId: 0` and no `SEPN`;
  sub-events (`EPTId` 4 corners, 5 cards …) are ignored. Odds sit in
  `StakeTypes[].Stakes[]` as `{ GN: group name, N: outcome name, A: line, F: decimal odds }`.
- **Mapping:** `1x2` with `W1 / X / W2`; `Winner` (2 outcomes) → moneyline; `Total` with
  `Over` / `Under` and line in `A`; `Both Teams To Score` with `Yes` / `No`. Groups named with
  half, handicap, period, team, corner, card and the like are skipped.
- **Brand:** the parent page's host; the partner id in the URL also identifies the brand.

## BetConstruct (Hepbet, Lordpalace, NYCbahis, Betlike, Bahislion)

- **Source:** the swarm WebSocket the site's sportsbook uses.
- **Finding it:** the reader looks in the page's config JSON requests and inline scripts for a
  `wss://…swarm…` address and a `site_id` (also `siteId` / `partner_id`). If either is missing it
  says so; tap **Debug** and send the result.
- **Protocol:** `{"command":"request_session","params":{"site_id":<id>,"language":"eng"},"rid":"r1"}`,
  then one `get` with `source: "betting"`, `what` for sport / region / competition / game /
  market / event fields, and `where` limiting to soccer, basketball, tennis, MMA, ice hockey,
  pre-match games (`type` 0 or 2) starting within 3 days and the market types below.
- **Shape:** `data.sport[id].region[id].competition[id].game[id].market[id].event[id]`.
  Game: `team1_name`, `team2_name`, `start_ts` (unix s), `type` (1 = live).
- **Mapping:** `market_type` `P1XP2` → 1X2 (`P1 / X / P2`), `P1P2` → moneyline, `OverUnder` →
  totals (line in `base`), `BothTeamsToScore` → BTTS (`Yes / No`).
- **Odds encoding:** plain decimal `price`.
- **Note:** Hepbet keeps a `promo_code` in localStorage. The reader does not read or change it.

## Pronet (Tulipbet, Elexbet; older Betebet, Betvole)

- **Source:** the REST API at `https://sb.<domain>/v1/…` that the newer Pronet sportsbook calls.
  The reader re-fetches the non-live `sb.<domain>/v1/` requests the page made (up to 30).
- **Shape (LSports):** objects with `Fixture: { StartDate, Sport: { Name }, Participants: [{ Name,
  Position }] }` and `Markets: [{ Id, Bets: [{ Name, Line, Price }] }]`, found anywhere in the reply.
- **Mapping (LSports market ids):** 1 → 1X2 (`1 / X / 2`), 2 → totals (`Over / Under`, line in
  `Line`), 17 → BTTS, 52 and 226 → moneyline.
- **Odds encoding:** decimal strings.
- **Older Pronet (Betebet, Betvole):** a different front end. If nothing uploads there, tap
  **Debug** on a league page and send the result.

## Betby (Privebet, Rainbet)

- **Source:** the SptPub prematch JSON the sportsbook loads:
  `https://api-…sptpub.com/api/v4/prematch/brand/<brand id>/…` (Privebet runs it in an iframe
  at `sports2.privesports.com`). The reader re-fetches up to 30 of the prematch requests it saw.
- **Shape:** `{ events: { <id>: { desc: { scheduled, sport, competitors: [{ name }, { name }] },
  markets: { <market id>: { <specifier>: { <outcome id>: { k: "<odds>" } } } } } } }`.
- **Mapping (Betradar ids):** market 1 → 1X2 (outcomes 1 / 2 / 3); 18 with specifier
  `total=2.5` → totals (12 over, 13 under); 29 → BTTS (74 yes, 76 no); 186, 219, 251, 340 →
  moneyline (4 / 5).
- **Sport ids:** 1 soccer, 2 basketball, 3 baseball, 4 ice hockey, 5 tennis, 16 American
  football, 117 MMA.
- **Odds encoding:** decimal strings in `k`.

## BetSolutions (Dumanbet)

- **Source:** the SignalR hub `clienthub` at `https://sports.dumanbet<n>.com/signalr`, which the
  sportsbook iframe uses.
- **Protocol:** `GET /signalr/negotiate?clientProtocol=2.1&connectionData=[{"name":"clienthub"}]`,
  open the WebSocket `/signalr/connect?transport=webSockets&…&connectionToken=…`, then
  `GET /signalr/start`. Calls are `{ H: "clienthub", M: <method>, A: [<JSON string>], I: <n> }`;
  replies arrive as `M: "Response"` with the data in `A[1]`.
- **Calls:** `ClientGetMarketNames {LanguageId}`, `getSports {gamblerToken:"", languageId}`
  (leagues for sports 1, 2, 3, up to 80), `getEvents {leagueId, languageId}`, and
  `GetEventMarkets {eventId, leagueId, languageId}` for events without markets (up to 200).
- **Shape:** events `{ Id, LeagueId, HomeTeamName, AwayTeamName, EventMarkets: [{ M: market id,
  A: '{"h":"2.5"}', Oc: [{ N: outcome name, O: odds }] }] }`. Market names come from
  `ClientGetMarketNames`.
- **Mapping:** `Maç Sonucu` / `Match Result` → 1X2; a 2-outcome winner → moneyline;
  `Alt/Üst` / `Total` with line from `A.h` → totals (`Üst` over, `Alt` under);
  `Karşılıklı Gol` / `Both Teams To Score` → BTTS (`Var` yes, `Yok` no).
- **Odds encoding:** plain decimal `O`.

## Eris Gaming (Betim, Nolimit, Bycasino, Zlot)

- **Source:** a GraphQL API. No reader yet, because no request or response could be captured
  from here. On a league page, tap **Debug** and send the copied text; it lists the requests the
  page made, which is enough to write the reader.

## Betsson OBG (Bets10, book `bets10`)

- **Source:** `https://<mirror>/api/sb/v1/widgets/...`, the JSON the sportsbook loads. The API refuses
  calls without the page's `x-sb-*` headers. The userscript records them from the page's own requests
  (XHR and fetch are wrapped from the moment the script loads); the local tool reads them from the
  browser's request log and hands them over in `window.__SOUP_OBG_HEADERS__`.
- **Reading:** the reader sends again the widget requests the page made (up to 40, not live), then for
  listed events that came without odds asks `event/v2?eventId=<id>&subTabs=133` for the market ids of
  the main markets and `event-market/v1?marketids=...` for their odds (up to 80 events), as
  `bson-scraper/main.py` did.
- **Shape:** `data.events[] { id, label "Home - Away" or participants[{ label, side }], startDate }`,
  `data.markets[] { id, eventId, marketFriendlyName }`, `data.marketSelections[] { marketId, label, odds, sortOrder }`.
- **Mapping:** `Match Result` / `Maç Sonucu` (3 selections) → 1X2; a 2-selection `Match Winner` → moneyline;
  `Total Goals` / `Toplam Gol` with labels `Over 2.5` / `Under 2.5` (`Üst` / `Alt`) → totals;
  `Both Teams To Score` / `Karşılıklı Gol` (`Yes` / `No`, `Evet` / `Hayır`) → BTTS. Half, team, corner,
  card and handicap markets are skipped.
- **Walk:** `/en/sportsbook/football`, `/basketball`, `/tennis`, `/ice-hockey` and league links under them.

## 1xBet platform (1xBet, Betandyou, Betwinner, Melbet)

- **Source:** `https://<mirror>/service-api/LineFeed/...`. The reader takes `partner`, `country` and `gr`
  from the LineFeed requests the page made, then calls
  `Get1x2_VZip?sports=<1|3|4|2>&count=1000&lng=en&mode=4&getEmpty=true` for soccer, basketball, tennis
  and ice hockey, sends again up to 20 of the page's own LineFeed requests, and calls
  `GetGameZip?id=<game>&...&isSubGames=true&GroupEvents=true&grMode=4` for up to 120 games.
- **Shape:** games `{ I, O1, O2, S (unix s), SI (sport id) }` with odds `{ T, C, P, G }` in `E`, `AE[].ME`
  or `GE[].E[][]`.
- **Mapping (`T`):** 1 / 2 / 3 → 1X2; 9 / 10 with `P` = line → totals over / under; 180 / 181 → BTTS
  yes / no; 401 / 402 → moneyline. These codes come from the platform's usual layout and need checking
  on a live reply (see `RECON.md`).
- **Sports (`SI`):** 1 soccer, 2 ice hockey, 3 basketball, 4 tennis, 56 MMA.

---

## When a site uploads nothing

1. Open a league or match list on the site and wait until odds show.
2. Tap **Odds**, then **Scan this page**. The status line shows events, markets and parse errors.
3. If it still shows 0 events, tap **Debug**. It copies the page's request list and a slice of
   the page to the clipboard. Send that text, and the reader can be fixed from it.
4. If the site moved to a new numbered domain that doesn't contain the brand name, add a line to
   `BRANDS` at the top of the script.
