#!/usr/bin/env python3
"""
Local odds tool: opens each betting site from sites.json in a real Chrome window on your
computer, reads its pre-match odds with the same readers as the phone userscript
(sites-userscript/site-odds.user.js), and uploads every site's odds to your Arb Finder.

    py local-tool\\run.py                 one round over every enabled site, then upload
    py local-tool\\run.py --loop 15       repeat every 15 minutes until you close it
    py local-tool\\run.py --only bets10   just one site (handy when a mirror changes)
    py local-tool\\run.py --no-upload     read and save, but don't upload

Setup and Windows steps: local-tool/README.md.

The upload key comes from the ARB_UPLOAD_KEY environment variable or the file
local-tool/upload-key.txt (one line). Neither is committed to git.

It never signs in, never places bets and never clicks anything on the sites; it only reads
the odds the pages already load. A site that shows a "verify you are human" check is
skipped and reported, not worked around.
"""

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
USERSCRIPT = REPO / "sites-userscript" / "site-odds.user.js"
OUT = HERE / "out"
PROFILE = HERE / ".profile"

# platforms whose odds are read inside the sportsbook iframe, not the brand page
IFRAME_PLATFORMS = {"digitain", "betsolutions", "betby"}
BOT_CHECK_WORDS = ("verify you are human", "checking your browser", "just a moment", "cf-challenge", "captcha")
BLOCK_WORDS = ("not available in your country", "not available in this country", "access denied")


def log(msg):
    print(f"{datetime.now():%H:%M:%S} {msg}", flush=True)


# ───────────────────────── config ─────────────────────────

def load_config(path=None):
    path = Path(path) if path else HERE / "sites.json"
    if not path.exists():
        sys.exit(f"{path} is missing. Copy sites.example.json to sites.json and paste your mirror links in it.")
    cfg = json.loads(path.read_text(encoding="utf-8"))
    cfg.setdefault("server", "")
    cfg.setdefault("headless", False)
    cfg.setdefault("maxPagesPerSite", 25)
    cfg.setdefault("siteTimeoutMin", 6)
    sites = []
    for s in cfg.get("sites", []):
        if not s.get("enabled", True):
            continue
        url = str(s.get("url", "")).strip()
        if not url or "PASTE-" in url:
            log(f"{s.get('book', '?')}: no mirror link yet, skipped")
            continue
        if not url.startswith(("http://", "https://")):
            url = "https://" + url
        sites.append({"book": str(s["book"]).lower(), "platform": str(s["platform"]).lower(), "url": url})
    cfg["sites"] = sites
    return cfg


def upload_key():
    k = os.environ.get("ARB_UPLOAD_KEY", "").strip()
    if not k and (HERE / "upload-key.txt").exists():
        k = (HERE / "upload-key.txt").read_text(encoding="utf-8").strip()
    return k


# ───────────────────────── merging and upload ─────────────────────────

def event_key(e):
    return "|".join([e.get("sport", ""), e["home"].lower(), e["away"].lower(), str(round((e.get("startTime") or 0) / 600))])


def merge(into, events, now=None):
    """Adds one page's events to a book's set; markets from later pages replace earlier ones."""
    now = now or time.time()
    for e in events:
        if not e.get("home") or not e.get("away") or not e.get("markets"):
            continue
        if e.get("startTime") and e["startTime"] <= now:
            continue
        k = event_key(e)
        old = into.get(k)
        markets = {}
        for m in (old["markets"] if old else []) + e["markets"]:
            markets[f"{m['type']}|{m.get('line', '')}"] = m
        into[k] = {**e, "markets": list(markets.values())}
    return into


def post_feed(server, key, book, events, scraped_at_ms, timeout=120):
    body = json.dumps({"book": book, "scrapedAt": scraped_at_ms, "events": events}).encode("utf-8")
    req = urllib.request.Request(server.rstrip("/") + "/api/feed/upload", data=body, method="POST",
                                 headers={"Content-Type": "application/json", "X-Upload-Key": key})
    with urllib.request.urlopen(req, timeout=timeout) as res:  # a sleeping Render server takes ~1 min
        return json.loads(res.read().decode("utf-8") or "{}")


def upload_error(e):
    if isinstance(e, urllib.error.HTTPError):
        return {401: "wrong upload key (check upload-key.txt)", 413: "too much data in one upload",
                404: "that address isn't your Arb Finder (check `server` in sites.json)"}.get(e.code, f"HTTP {e.code}")
    if isinstance(e, urllib.error.URLError):
        return f"could not reach the server ({e.reason})"
    return str(e)


# ───────────────────────── browser part ─────────────────────────

def page_state(page):
    """'bot-check', 'blocked' or ''. Looks only at the page text, never touches the page."""
    try:
        text = page.evaluate("() => (document.title + ' ' + (document.body ? document.body.innerText : '')).slice(0, 4000).toLowerCase()")
    except Exception:
        return ""
    if any(w in text for w in BOT_CHECK_WORDS):
        return "bot-check"
    if any(w in text for w in BLOCK_WORDS):
        return "blocked"
    return ""


def inject(frame, site, script, obg_headers):
    frame.evaluate(
        "([s, h]) => { window.__SOUP_SITE__ = s; window.__SOUP_OBG_HEADERS__ = h; }",
        [{"brand": site["book"], "platform": site["platform"]}, obg_headers],
    )
    frame.evaluate(script)
    return frame.evaluate("() => !!window.__soup")


def scan_page(page, site, script, obg_headers):
    """Runs the reader on this page (and its sportsbook iframes). Returns (events, errors, log lines)."""
    frames = [page.main_frame]
    if site["platform"] in IFRAME_PLATFORMS:
        frames += [f for f in page.frames if f != page.main_frame and f.url.startswith("http")]
    best = ([], 0, [])
    for fr in frames:
        try:
            if not inject(fr, site, script, obg_headers):
                continue
            r = fr.evaluate("() => window.__soup.scan()")
        except Exception as e:
            best = best if best[0] else ([], best[1] + 1, best[2] + [f"reader failed: {e}"])
            continue
        if len(r["events"]) > len(best[0]):
            best = (r["events"], r["errors"], r["log"])
        elif not best[0]:
            best = (best[0], best[1] + r["errors"], best[2] + r["log"])
    return best


def walk_targets(page, site, script, obg_headers, limit):
    try:
        inject(page.main_frame, site, script, obg_headers)
        if not page.evaluate("() => window.__soup.needsWalk"):
            return []
        return page.evaluate("() => window.__soup.targets()")[:limit]
    except Exception:
        return []


def save_debug(page, site):
    OUT.mkdir(exist_ok=True)
    try:
        reqs = page.evaluate("() => window.__soup ? window.__soup.requests() : performance.getEntriesByType('resource').map(e => e.name).slice(-80)")
    except Exception:
        reqs = []
    path = OUT / f"{site['book']}-debug.txt"
    path.write_text(f"url {page.url}\nrequests:\n" + "\n".join(reqs), encoding="utf-8")
    return path


def read_site(ctx, site, script, cfg):
    """Opens one site, walks its sport pages and returns its merged events."""
    deadline = time.time() + cfg["siteTimeoutMin"] * 60
    page = ctx.new_page()
    obg_headers = {}

    def on_request(req):
        if "/api/sb/" in req.url:
            for k, v in req.headers.items():
                if k.lower().startswith(("x-sb-", "brandid", "marketcode", "x-obg-")):
                    obg_headers[k.lower()] = v
    page.on("request", on_request)

    events = {}
    notes = []
    try:
        page.goto(site["url"], wait_until="domcontentloaded", timeout=60000)
        page.wait_for_timeout(7000)
        state = page_state(page)
        if state:
            return {}, [f"{state}: the site showed a {'human check' if state == 'bot-check' else 'country block'} page, skipped"]
        queue = [site["url"]] + [u for u in walk_targets(page, site, script, obg_headers, cfg["maxPagesPerSite"]) if u != site["url"]]
        for i, url in enumerate(queue[: cfg["maxPagesPerSite"]]):
            if time.time() > deadline:
                notes.append("time limit reached")
                break
            if i:
                page.goto(url, wait_until="domcontentloaded", timeout=60000)
                page.wait_for_timeout(5000)
            try:  # let lazy lists load
                page.mouse.wheel(0, 3000)
                page.wait_for_timeout(1500)
            except Exception:
                pass
            evs, errs, lines = scan_page(page, site, script, obg_headers)
            merge(events, evs)
            log(f"  {site['book']}: page {i + 1}/{len(queue)} {len(evs)} events" + (f", {errs} parse errors" if errs else "") +
                (f" ({lines[-1]})" if lines and not evs else ""))
        if not events:
            notes.append(f"no odds read; request list saved to {save_debug(page, site).name}")
    except Exception as e:
        notes.append(f"failed: {e}")
        try:
            save_debug(page, site)
        except Exception:
            pass
    finally:
        page.close()
    return events, notes


def run_round(cfg, only=None, do_upload=True):
    from playwright.sync_api import sync_playwright  # imported here so the tests run without it

    script = USERSCRIPT.read_text(encoding="utf-8")
    key = upload_key()
    if do_upload and (not cfg["server"] or not key):
        sys.exit("Set `server` in sites.json and put your upload key in local-tool/upload-key.txt (or ARB_UPLOAD_KEY).")
    sites = [s for s in cfg["sites"] if not only or s["book"] == only.lower()]
    if not sites:
        log("No enabled sites with a mirror link in sites.json.")
        return {}
    OUT.mkdir(exist_ok=True)
    summary = {}
    started = time.time()
    with sync_playwright() as p:
        ctx = p.chromium.launch_persistent_context(
            str(PROFILE), headless=bool(cfg["headless"]), locale="en-US",
            viewport={"width": 1366, "height": 900}, channel=cfg.get("browserChannel") or None,
        )
        try:
            for site in sites:
                log(f"{site['book']}: opening {site['url']}")
                t0 = time.time()
                events, notes = read_site(ctx, site, script, cfg)
                evs = list(events.values())
                (OUT / f"{site['book']}.json").write_text(json.dumps({"book": site["book"], "events": evs}, indent=1, ensure_ascii=False), encoding="utf-8")
                res = {"events": len(evs), "markets": sum(len(e["markets"]) for e in evs), "notes": notes, "seconds": round(time.time() - t0)}
                if evs and do_upload:
                    try:
                        r = post_feed(cfg["server"], key, site["book"], evs, int(time.time() * 1000))
                        res["uploaded"] = r.get("events", len(evs))
                    except Exception as e:
                        res["notes"].append("upload failed: " + upload_error(e))
                summary[site["book"]] = res
                log(f"{site['book']}: {res['events']} events, {res['markets']} markets in {res['seconds']} s"
                    + (f", uploaded" if res.get("uploaded") is not None else "") + ("; " + "; ".join(notes) if notes else ""))
        finally:
            ctx.close()
    log(f"Round done in {round((time.time() - started) / 60, 1)} min: " +
        ", ".join(f"{b} {r['events']}" for b, r in summary.items()))
    (OUT / "last-run.json").write_text(json.dumps({"at": started, "sites": summary}, indent=1), encoding="utf-8")
    return summary


def main(argv=None):
    ap = argparse.ArgumentParser(description="Read betting sites' odds in a local browser and upload them to the Arb Finder.")
    ap.add_argument("--config", help="path to sites.json (default: local-tool/sites.json)")
    ap.add_argument("--only", help="only this book, e.g. bets10")
    ap.add_argument("--loop", type=float, metavar="MIN", help="repeat every MIN minutes")
    ap.add_argument("--no-upload", action="store_true", help="read and save to local-tool/out, don't upload")
    args = ap.parse_args(argv)
    while True:
        cfg = load_config(args.config)  # re-read each round so new mirror links apply without a restart
        t0 = time.time()
        try:
            run_round(cfg, only=args.only, do_upload=not args.no_upload)
        except SystemExit:
            raise
        except Exception as e:
            log(f"round failed: {e!r}")
        if not args.loop:
            return
        wait = max(60, args.loop * 60 - (time.time() - t0))
        log(f"next round in {round(wait / 60, 1)} min (Ctrl+C to stop)")
        time.sleep(wait)


if __name__ == "__main__":
    main()
