# Local odds tool

Reads pre-match odds from the betting sites in `sites.json` in a Chrome window on **your own
computer** and uploads them to your Arb Finder. It exists because Bets10, Betandyou and the
other Turkish-facing sites show a "not available in your country" page to servers abroad,
including Render. From a computer in Turkey they load normally.

- One round opens each enabled site, walks its sport pages and reads the odds the pages load.
  Expect roughly 1–3 minutes per site, so 10–15 minutes for a full list.
- It uses the same readers as the phone userscript (`sites-userscript/site-odds.user.js`), so a
  fix to one fixes both.
- It never signs in, never places bets and never clicks anything on the sites.
- If a site shows a "verify you are human" check or a country-block page, that site is skipped
  and the reason is printed. Nothing tries to get around it.

| Site | Reader | Status |
|---|---|---|
| Bets10 | `obg`: the sportsbook's own JSON (`/api/sb/v1/widgets/...`) with the page's `x-sb-*` headers | Built from the old `bson-scraper`; **not run on the live site yet** |
| Betandyou, 1xBet, Betwinner, Melbet | `xbet`: LineFeed JSON (`Get1x2_VZip` list, `GetGameZip` per match) | Built from the old `bwin-scraper`; **not run on the live site yet** |
| Stake, BetConstruct, Digitain, Pronet, Betby, BetSolutions sites | the userscript's readers | Same status as on the phone (see `sites-userscript/PLATFORMS.md`) |

## Set up on Windows (once)

1. Install Python 3.12 from python.org. On the first screen, tick **Add python.exe to PATH**.
2. Get this repository: on GitHub, **Code → Download ZIP**, then unzip it (or `git clone`).
3. Open **Command Prompt**, go to the `local-tool` folder and install the browser part:
   ```
   cd %USERPROFILE%\Downloads\double-arbitrage-main\local-tool
   py -m pip install playwright
   py -m playwright install chromium
   ```
4. Make your own site list and open it in Notepad:
   ```
   copy sites.example.json sites.json
   notepad sites.json
   ```
   Paste each site's current mirror address into its `url`, and set `"enabled": true` for the
   sites you want. Bets10 and Betandyou are filled in with the links you gave on 15 Dec 2026.
5. Put your upload key in a file next to it. The key is in the app under **Settings → Upload key**
   (your app password works too):
   ```
   notepad upload-key.txt
   ```
   Paste the key on the first line and save. This file and `sites.json` stay on your computer;
   git ignores them.

## Run it

First try one site without uploading, and watch the Chrome window it opens:
```
py run.py --only bets10 --no-upload
```
It prints how many events each page gave and saves them to `out\bets10.json`. Then a full round
with upload:
```
py run.py
```
To keep it going, either leave a window open with `py run.py --loop 15` (a round every
15 minutes), or schedule `run-windows.bat`:

1. Open **Task Scheduler → Create Task**.
2. **General:** name it "Arb odds". Choose **Run only when user is logged on** so the Chrome
   window can open.
3. **Triggers:** New → Daily, and tick **Repeat task every 15 minutes** for a duration of 1 day.
4. **Actions:** New → Start a program → pick `local-tool\run-windows.bat`.
5. **Settings:** "If the task is already running" → **Do not start a new instance**.

The computer has to stay on and awake, and signed in to Windows.

## Options in sites.json

| Setting | Default | Meaning |
|---|---|---|
| `server` | your Render address | Where odds are uploaded |
| `headless` | `false` | `true` hides the Chrome window. Some sites block hidden browsers, so start with `false` |
| `browserChannel` | (none) | `"chrome"` uses your installed Google Chrome in place of the downloaded Chromium |
| `maxPagesPerSite` | 25 | Sport and league pages walked per site |
| `siteTimeoutMin` | 6 | Gives up on a site after this many minutes |

When a mirror stops working, paste the new address into `sites.json`. The next round picks it
up; there's no need to restart.

## When a site reads nothing

The tool saves the list of requests the page made to `out\<site>-debug.txt`. Send that file to
Claude, or use `RECON.md` in the repository root with Claude in Chrome to capture the site's odds
requests, and the reader can be fixed from it.

## Tests

`py -m unittest local-tool/test_run.py` (no browser needed). The readers themselves are tested
in `hosted/test/userscript*.test.mjs` (`cd hosted && npm test`).
