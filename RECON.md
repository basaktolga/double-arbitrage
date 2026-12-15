# Recon brief: how each betting site loads its odds

Paste everything below the line into a Claude that has **Claude in Chrome** on a computer in
Turkey. It captures how each site loads its pre-match odds, so the readers in
`sites-userscript/site-odds.user.js` (used by `local-tool/run.py` and the phone userscript) can be
checked and fixed. Fill in the mirror links first.

---

I'm building a tool that reads pre-match football odds from a few betting sites for my own
odds comparison. Please study how each site below loads its odds, using Claude in Chrome on
my computer, and write down what you find. **Only read.** Don't sign in, don't create an
account, don't place bets, and don't click deposit or bonus buttons. If a site shows a
"verify you are human" check, stop on that site and tell me rather than trying to pass it.

Sites (current mirror links):

- **Bets10:** https://www.10057bets10.com/en/sportsbook/football  (Betsson "OBG" sportsbook)
- **Betandyou:** https://betandyou-42599.top/en/line/football  (1xBet platform)
- *(add more lines here: site name and link)*

For each site:

1. Open the link in a new tab. Go to a **pre-match** (not live) football league page with
   several upcoming matches, for example the Turkish Süper Lig or the English Premier League.
   Wait until the odds show.
2. Read the tab's network requests (XHR / fetch and any WebSocket). Find the requests whose
   replies contain the match names and odds. For each one, write down:
   - the full URL with its query parameters, and the method (GET or POST, plus the body if POST)
   - any **custom request headers** the page sends to it (for Bets10, headers starting with
     `x-sb-`, `brandid`, `marketcode`). Write the names and values, **but leave out cookies,
     `Authorization`, and anything that looks like a personal session or user token.**
   - a **trimmed sample of the reply**: one or two matches only, keeping the field names, team
     names, start time, market names, outcome names, odds values and lines (such as 2.5).
     Say if the odds look encoded or obfuscated rather than plain numbers.
3. Open one upcoming match and find which request brings **Total goals over/under 2.5** and
   **Both teams to score**. Note its URL pattern and a trimmed sample the same way.
4. Check whether the data can be fetched again directly. In the page's own context, run
   `fetch('<URL>').then(r => r.status)` for one list URL, once as the page sent it and once
   without the custom headers, and note the status codes.
5. Note how you got to the league page (the URL path for football, basketball, tennis) and
   anything that changes between visits (ids in URLs, partner or country numbers, tokens).

Answer these specifically:

- **Bets10:** Which `/api/sb/v1/widgets/...` endpoints carry the league lists and which carry
  the odds (`events-table`, `event-list`, `event/v2`, `event-market/v1`, others)? Which `x-sb-*`
  headers are required (step 4)? Do replies have `events`, `markets` and `marketSelections`, and
  what are the market names for 1X2, total goals and both teams to score, and the selection
  labels (for example "Over 2.5", "Draw")?
- **Betandyou:** Which LineFeed or line-feed URLs does the page call (`Get1x2_VZip`,
  `GetChampsZip`, `GetGameZip`, `main-line-feed/v3/...`)? What are the `partner`, `country`, `gr`
  and `lng` parameters? In the replies, which `T` numbers are home / draw / away, over / under
  (with `P` = line) and both teams to score yes / no?

Write the findings for each site to `recon/<site>/FINDINGS.md` in my `double-arbitrage`
folder, with each trimmed reply sample as `recon/<site>/<short-name>.json`. Keep each sample
under about 200 lines, and don't save HAR files, cookies or tokens. If you can't write files,
put everything in your reply so I can pass it on.
