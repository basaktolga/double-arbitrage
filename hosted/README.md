# Arb Finder (hosted)

A web app for your phone that lists every pre-match arbitrage between Stake,
Polymarket and the smaller sites you play, with the exact stake on every leg.
It runs on Render's free plan with no dependencies (Node 20 or newer).

The app never signs in to a betting site and never places a bet. You place every
bet by hand.

## Sources

| Source | How it gets in | What it covers |
|---|---|---|
| **Site feeds** | `sites-userscript/site-odds.user.js` reads the odds a site's page already shows and uploads them from your own browser | Stake's normal odds and the small sites (BetConstruct, Digitain, Pronet, Betby, BetSolutions brands): 1X2, winner, half-line totals, BTTS |
| **Stake boosts** | `stake-userscript/boosted-odds.user.js` uploads Stake's boosted prices | Boosts, covered against the site feeds, Polymarket and OddsPapi |
| **Polymarket** | The server reads Polymarket's public game listings | The cover side for Stake boosts |
| **OddsPapi** | Optional. The server calls the API with your key | Bookmakers like Pinnacle and Bet365 on the main markets |
| **Local scrapers** | Optional. `json-2file-arbfinder/push_to_hosted.py` uploads from a PC | Niche over/under markets the older scrapers find |

Which site platforms were checked against a live page, and how each reader works,
is in [`sites-userscript/PLATFORMS.md`](../sites-userscript/PLATFORMS.md).

Only pre-match events count: anything live, or starting within `MIN_LEAD_MINUTES`,
is skipped. Site feeds older than `FEED_MAX_AGE_MIN` are left out.

## Feed format

Every site upload is one JSON body, sent to `POST /api/feed/upload` with the
`X-Upload-Key` header:

```json
{ "book": "casinoper", "scrapedAt": 1765800000, "events": [
  { "sport": "soccer", "home": "Besiktas", "away": "Trabzonspor", "startTime": 1765908000,
    "markets": [
      { "type": "1x2", "prices": { "1": 2.05, "X": 3.5, "2": 3.6 } },
      { "type": "moneyline", "prices": { "1": 1.8, "2": 2.0 } },
      { "type": "totals", "line": 2.5, "prices": { "over": 1.9, "under": 1.9 } },
      { "type": "btts", "prices": { "yes": 1.7, "no": 2.1 } } ] } ] }
```

- `book` is the site in lower case. Each upload replaces that site's whole feed.
- `scrapedAt` and `startTime` are Unix seconds. `period` is optional (`ft` default).
- Team names are matched across sites with Turkish and short-form aliases
  (`Fenerbahçe SK` and `Fenerbahce` are the same team), and home/away swaps are handled.

## How the arb check works

For every market the app takes the best price per outcome across all sources. If
`Σ 1/price < 1` the market is an arbitrage and the card shows the profit and the
stake on each leg for your total. It never mixes a 2.5 line with 3.5, or full time
with a half. An "arb" where every leg is at one book is dropped as a pricing error.
Stake boosts on both sides of a game are flagged **One book** and never alerted.

## Install the site userscript

The app serves the userscript at `https://<your-service>.onrender.com/site-odds.user.js`.
**Settings → Site odds userscript** shows that link, the server URL and the upload key with
copy buttons.

**iPhone or iPad (Safari):**

1. Install the free **Userscripts** app from the App Store.
2. Settings → Apps → Safari → Extensions → Userscripts: turn it on and allow it on all websites.
3. Open the userscript link above in Safari, tap the Userscripts icon in the address bar
   and tap **Install**.
4. Open a site, tap the blue **Odds** button, then **Cloud setup**. Paste the server URL
   and the upload key.

**Desktop (Chrome, Firefox, Edge):**

1. Install the **Tampermonkey** extension.
2. Open the userscript link above. Tampermonkey shows an install page; click **Install**.
3. Open a site, click **Odds**, then **Cloud setup**, and paste the server URL and key.

**If an upload fails:** tap **Odds → Test connection**. It checks the address and key without
uploading and says what is wrong: a wrong key, a server that is still waking up, or an address it
cannot reach. On iPhone the most common cause is Userscripts allowed only on some sites: set
Settings → Apps → Safari → Extensions → Userscripts → All Websites to Allow.

**Using it:** on a site's sports page tap **Odds → Scan this page**, or **Scan all sports**
to walk the sports one page at a time. **Auto: on** rescans while the page stays open.
If a site uploads nothing, tap **Debug** and send the copied text, as `PLATFORMS.md`
describes.

The Stake boost uploader (`stake-userscript/boosted-odds.user.js`) is installed the
same way and has its own ⚡ **Cloud setup** with the same URL and key.

## Filters

The Opportunities screen filters are kept on your phone:

- **Stake only:** only arbs with a leg on Stake.
- **Site:** only arbs with a leg on that site.
- **Source:** All, Boosted, API (OddsPapi), Polymarket, Scrapers (local) or Sites (feeds).
- **Min profit:** hide anything below this percentage (default 0).

Push alerts have their own server settings: `MIN_PROFIT`, `ALERT_STAKE_ONLY` and
`ALERT_BOOSTED_ONLY`.

## Deploy on Render from a phone

1. Open dashboard.render.com and sign in with GitHub.
2. Tap **New → Blueprint**, pick `basaktolga/double-arbitrage`, branch `main`.
   Render reads `render.yaml` and creates the service `arb-finder` on the free plan.
3. Fill in what it asks for:
   - `APP_PASSWORD`: the page password (required).
   - `ODDSPAPI_KEY`: optional, leave empty to run on site feeds, boosts and Polymarket only.
   - `NTFY_TOPIC`: optional, a long random name; subscribe to it in the ntfy app for alerts.
   - `ANTHROPIC_API_KEY`: optional, turns on the AI doctor.
   - `UPLOAD_KEY` is generated for you.
4. Tap **Apply** and wait for the first deploy to go live.
5. Open `https://<your-service>.onrender.com`, enter the password and tap **Scan now**.
6. Go to **Settings**, copy the upload key and install the userscript as above.

If the service already exists from an older blueprint, open it, go to **Environment**,
add the new variables from the table below, and tap **Manual Deploy → Deploy latest commit**.

## Keep-alive windows (free plan)

Render's free plan sleeps a service after about 15 minutes without traffic. **Scan now**
opens a window (default 2 hours) during which the server pings itself every 10 minutes and
rescans every `SCAN_INTERVAL_MIN`. A userscript upload or opening the page wakes it again;
the first load after sleeping takes about a minute. Results and settings changed in the app
are kept in memory and reset when it sleeps, so put lasting values in the environment.

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `APP_PASSWORD` | none | Required. Page and API password |
| `UPLOAD_KEY` | `APP_PASSWORD` | Key for userscript and local uploads |
| `ODDSPAPI_KEY` | none | Optional. Turns on the OddsPapi comparison |
| `BOOKMAKERS` | `stake,pinnacle,bet365,1xbet` | OddsPapi slugs to compare |
| `SPORTS` | `10,11,12,17` | OddsPapi sport ids |
| `MARKET_TYPES` | winner, 1x2, totals, spreads, … | OddsPapi market types |
| `MAX_FIXTURES_PER_SPORT` | `150` | OddsPapi fixtures priced per sport |
| `STAKE_SLUG` | `stake` | Stake's slug in OddsPapi |
| `LOOKAHEAD_HOURS` | `48` | How far ahead to look |
| `MIN_LEAD_MINUTES` | `10` | Skip events starting sooner than this |
| `SKIP_INTEGER_LINES` | `1` | `0` to include whole-number lines |
| `FEED_MAX_AGE_MIN` | `20` | Site feeds older than this are left out (2 to 240) |
| `BOOSTED_MAX_AGE_MIN` | `45` | Boosts older than this are marked Stale and not alerted |
| `POLYMARKET` | `1` | `0` turns the Polymarket check off |
| `POLY_FEE_PCT` | `0` | Fee taken from Polymarket winnings, in % |
| `MIN_PROFIT` | `1` | Minimum profit % for push alerts |
| `ALERT_STAKE_ONLY` | `0` | `1` to alert only when a leg is on Stake |
| `ALERT_BOOSTED_ONLY` | `0` | `1` to alert only on arbs with a boosted leg |
| `NTFY_TOPIC` / `NTFY_SERVER` | none / `https://ntfy.sh` | Push alerts |
| `WINDOW_HOURS` | `2` | Keep-alive window length |
| `SCAN_INTERVAL_MIN` | `10` | Rescan interval inside a window |
| `SELF_URL` | `RENDER_EXTERNAL_URL` | Own URL for keep-alive pings (Render sets it) |
| `ANTHROPIC_API_KEY` / `ANTHROPIC_MODEL` | none / `claude-sonnet-5-5` | AI doctor |
| `DEMO` | `0` | `1` = fake data, password `demo` |
| `POLY_OFFLINE` | `0` | `1` stops Polymarket calls (tests) |

## The doctor

**Sources** lists every source with its last update, count and freshness, then runs rule
checks (missing keys, stale uploads, unmatched boosts, keep-alive problems). **Ask the AI
doctor** sends that snapshot, never your keys, to Claude for a diagnosis.

## Run locally

```sh
cd hosted
DEMO=1 node server.mjs          # http://localhost:10000, password: demo
npm test                        # node --test, no dependencies
```
