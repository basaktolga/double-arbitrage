// Arb Finder — hosted UI. Vanilla JS modules, no build step.
// Everything that comes from uploads, sites or bookmakers is untrusted text, so it is
// only ever written with textContent, never innerHTML.

import { filterArbs, normaliseFilters, sitesIn, siteOf } from "./filters.mjs";
import { hedge, arb as arbCalc, lossBonus, freeBet } from "./calc.mjs";

const SPORTS = {
  10: "Soccer", 11: "Basketball", 12: "Tennis", 13: "Baseball", 14: "American Football",
  15: "Ice Hockey", 16: "Dota 2", 17: "Counter-Strike", 18: "League of Legends", 19: "Darts",
  20: "MMA", 21: "Boxing", 22: "Handball", 23: "Volleyball", 24: "Snooker", 25: "Table Tennis",
  26: "Rugby", 27: "Cricket", 29: "Futsal", 61: "Valorant",
};
const SCRIPT_PATH = "/site-odds.user.js";

const $ = (s) => document.querySelector(s);
const store = {
  get(k, d) {
    try {
      const v = localStorage.getItem(k);
      return v == null ? d : v;
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* private mode */
    }
  },
  del(k) {
    try {
      localStorage.removeItem(k);
    } catch {
      /* ignore */
    }
  },
};

let pw = store.get("arb_pw", "");
let data = null;
let tab = store.get("arb_tab", "arbs");
let pollTimer = null;
let settingsDirty = false;
let filters = (() => {
  try {
    return normaliseFilters(JSON.parse(store.get("arb_filters", "{}")));
  } catch {
    return normaliseFilters({});
  }
})();

// ------------------------------------------------------------------ api

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    headers: { authorization: `Bearer ${pw}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) {
    showLogin("That password didn't work.");
    throw new Error("unauthorized");
  }
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
  return j;
}

// ------------------------------------------------------------------ helpers

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

const SVG = "http://www.w3.org/2000/svg";
function icon(name) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", "i");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(SVG, "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

function label(text, kind, iconName) {
  const s = el("span", `status-label${kind ? " " + kind : ""}`);
  if (iconName) s.append(icon(iconName));
  s.append(document.createTextNode(text));
  return s;
}

function ago(ms) {
  if (ms == null || !Number.isFinite(ms)) return "never";
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s ago`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

function ageShort(sec) {
  if (sec == null) return "";
  if (sec < 60) return `${sec} s`;
  const m = Math.round(sec / 60);
  if (m < 90) return `${m} min`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} d`;
}

function duration(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 60) return `${m} m`;
  return `${Math.floor(m / 60)} h ${m % 60} m`;
}

function startsIn(sec, now) {
  if (!sec) return "";
  const diff = sec * 1000 - now;
  const when = new Date(sec * 1000);
  const hm = when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const sameDay = when.toDateString() === new Date(now).toDateString();
  const day = sameDay ? "" : when.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" }) + " ";
  if (diff <= 0) return `started ${day}${hm}`;
  return `in ${duration(diff)}, ${day}${hm}`;
}

const money = (x) => (Math.round(x * 100) / 100).toFixed(2);
const pct = (x) => `${x > 0 ? "+" : ""}${Number(x).toFixed(2)}%`;
const total = () => Math.max(1, Number($("#total").value) || 100);
const titleCase = (s) => String(s ?? "").replace(/\b[a-z]/g, (c) => c.toUpperCase());

// ------------------------------------------------------------------ render

function render() {
  if (!data) return;
  const now = data.now;
  $("#demo-tag").hidden = !data.demo;
  renderTop(now);
  renderArbs(now);
  renderBoosts(now);
  renderSources(now);
  renderSettings(now);
}

function renderTop(now) {
  const left = data.window.until - now;
  $("#awake").textContent = left > 0 ? `Awake, ${duration(left)} left` : "Asleep soon: the server sleeps about 15 min after the last visit";
  $("#last-scan").textContent = data.running ? data.progress || "Scanning…" : data.scan ? `Last scan ${ago(now - data.scan.finishedAt)}` : "No scan yet";
  const btn = $("#scan-btn");
  btn.disabled = data.running;
  btn.querySelector("span").textContent = data.running ? "Scanning…" : "Scan now";
}

function legRow(l, t) {
  const row = el("div", "leg");
  const sel = el("div", "sel");
  sel.append(el("b", null, l.selection));
  const bits = [titleCase(siteOf(l.book)) + (l.boosted ? " boost" : "")];
  if (l.ageSec != null) bits.push(`${ageShort(l.ageSec)} old`);
  if (l.limit) bits.push(`max ${Math.round(l.limit)}`);
  sel.append(el("span", "site", bits.join(" · ")));
  const price = el("div", "price", Number(l.price).toFixed(2));
  if (l.oldPrice) price.append(el("s", null, Number(l.oldPrice).toFixed(2)));
  const stake = el("div", "stake", money(t * l.share));
  stake.append(el("small", null, `returns ${money(t * l.share * l.price)}`));
  row.append(sel, price, stake);
  if (l.book === "polymarket" && (l.ask != null || l.spread != null || l.liquidity != null)) {
    const p = el("div", "poly");
    if (l.ask != null) p.append(el("span", null, `Ask ${Number(l.ask).toFixed(3)}`));
    if (l.spread != null) p.append(el("span", null, `Spread ${Number(l.spread).toFixed(3)}`));
    if (l.liquidity != null) p.append(el("span", null, `Liquidity ${Math.round(l.liquidity).toLocaleString()}`));
    row.append(p);
  }
  return row;
}

function isStale(a) {
  if (a.boostedStale) return true;
  const max = (data.settings.feedMaxAgeMin ?? 20) * 60;
  return a.source === "feed" && (a.legs ?? []).some((l) => !l.boosted && l.ageSec > max * 0.75);
}

function arbCard(a, now) {
  const t = total();
  const card = el("article", "card");
  const head = el("div", "card-head");
  const top = el("div", "card-top");
  const p = Number(a.profitPct);
  const prof = el("div", `profit${!a.complete || !(p > 0) ? " neg" : ""}`, a.complete && Number.isFinite(p) ? pct(p) : "Incomplete");
  const labels = el("div", "labels");
  if (a.boosted) labels.append(label("Boosted", "boosted", "zap"));
  if (a.source === "polymarket" || (a.legs ?? []).some((l) => l.book === "polymarket")) labels.append(label("Polymarket", "poly"));
  if (isStale(a)) labels.append(label("Stale", "warn"));
  if (a.wideSpread) labels.append(label("Wide spread", "warn"));
  if (a.sameBook) labels.append(label("One book", "warn"));
  top.append(prof, labels);
  head.append(top, el("h3", "event", a.event));
  const meta = [startsIn(a.startTime, now), a.market, titleCase(a.sport), a.tournament].filter(Boolean).join(" · ");
  head.append(el("p", "card-meta", meta));
  card.append(head);

  const legs = el("div", "legs");
  if (!a.complete || !a.legs?.length) legs.append(el("div", "leg missing", "Not every outcome has a price yet."));
  else for (const l of a.legs) legs.append(legRow(l, t));
  card.append(legs);

  if (a.complete && a.legs?.length) {
    const foot = el("div", "card-foot");
    const ret = t / a.legs.reduce((s, l) => s + 1 / l.price, 0);
    const tot = el("p", "total", "Returns ");
    tot.append(el("b", "money", money(ret)), document.createTextNode(` on ${money(t)}`));
    if (a.maxTotal) tot.append(document.createTextNode(` · max total about ${Math.floor(a.maxTotal)}`));
    const actions = el("div", "actions");
    const poly = a.legs.find((l) => l.book === "polymarket" && l.url);
    if (poly && /^https:\/\/polymarket\.com\//.test(poly.url)) {
      const link = el("a", "btn secondary dense");
      link.href = poly.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.append(icon("external"), el("span", null, "Polymarket"));
      actions.append(link);
    }
    const copy = el("button", "btn secondary dense");
    copy.type = "button";
    setCopyBtn(copy, "Copy slip");
    copy.addEventListener("click", () => copySlip(a, t, copy));
    actions.append(copy);
    foot.append(tot, actions);
    card.append(foot);
  }
  if (a.sameBook) card.append(el("p", "note", "Every leg is at the same book. Boosts on both sides are often void or only valid inside a multi."));
  return card;
}

function setCopyBtn(btn, text, done = false) {
  btn.replaceChildren(icon(done ? "check" : "copy"), el("span", null, text));
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = el("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.append(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

async function copySlip(a, t, btn) {
  const lines = [
    `${a.event}, ${a.market} (${pct(a.profitPct)})`,
    ...a.legs.map((l) => `${l.selection}: ${Number(l.price).toFixed(2)} at ${siteOf(l.book)}${l.boosted ? " (boost)" : ""}, stake ${money(t * l.share)}`),
    `Total ${money(t)}, returns ${money(t / a.legs.reduce((s, l) => s + 1 / l.price, 0))}. Check every price before betting.`,
  ].join("\n");
  const ok = await copyText(lines);
  setCopyBtn(btn, ok ? "Copied" : "Copy failed", ok);
  setTimeout(() => setCopyBtn(btn, "Copy slip"), 1500);
}

function renderArbs(now) {
  // filter controls
  const siteSel = $("#f-site");
  const sites = sitesIn(data.arbs);
  if (filters.site && !sites.includes(filters.site)) sites.push(filters.site);
  const want = ["", ...sites].join("|");
  if (siteSel.dataset.opts !== want) {
    siteSel.replaceChildren(new Option("All sites", ""), ...sites.map((s) => new Option(titleCase(s), s)));
    siteSel.dataset.opts = want;
  }
  siteSel.value = filters.site;
  $("#f-source").value = filters.source;
  $("#f-stake").checked = filters.stakeOnly;
  if (document.activeElement !== $("#f-min")) $("#f-min").value = String(filters.minProfit);

  const crash = data.scan?.crash;
  $("#scan-crash").hidden = !crash;
  if (crash) $("#scan-crash").textContent = `The last scan stopped with an error: ${crash}. Sources has details.`;

  const list = filterArbs(data.arbs, filters);
  $("#arb-count").textContent = data.arbs.length ? `${list.length} of ${data.arbs.length}` : "";
  const box = $("#arb-list");
  box.replaceChildren(...list.map((a) => arbCard(a, now)));
  const empty = $("#arb-empty");
  empty.hidden = list.length > 0;
  empty.textContent = !data.arbs.length
    ? data.scan || data.feeds?.length ? "No opportunities right now." : "No data yet. Tap Scan now or upload site odds with the userscript."
    : "No opportunities match these filters.";
}

function saveFilters() {
  filters = normaliseFilters(filters);
  store.set("arb_filters", JSON.stringify(filters));
  if (data) renderArbs(data.now);
}

// ------------------------------------------------------------------ boosts

const boostKey = (it) => [it?.label, it?.match, it?.newOdds].join("|");

function renderBoosts(now) {
  const b = data.boosted;
  $("#boost-meta").textContent = b ? `${b.count} uploaded ${ago(now - b.uploadedAt)}` : "";
  const stale = $("#boost-stale");
  stale.hidden = !b || b.fresh;
  stale.textContent = "These boosts are older than the freshness limit, so they are marked Stale and not alerted. Upload again from Stake.";
  const box = $("#boost-list");
  const un = $("#boost-uncovered");
  const empty = $("#boost-empty");
  if (!b || !b.items?.length) {
    box.replaceChildren();
    un.replaceChildren();
    $("#boost-uncovered-wrap").hidden = true;
    empty.hidden = false;
    empty.textContent = "No Stake boosts uploaded yet.";
    return;
  }
  empty.hidden = true;
  // best cover per boost across OddsPapi, Polymarket and the site feeds
  const best = new Map();
  for (const c of data.boostedChecks ?? []) {
    if (!c.boostedItem || !c.complete) continue;
    const k = boostKey(c.boostedItem);
    const cur = best.get(k);
    if (!cur || (c.profitPct ?? -999) > (cur.profitPct ?? -999)) best.set(k, c);
  }
  const reasons = new Map();
  for (const u of data.unmatchedBoosted ?? []) if (!reasons.has(boostKey(u))) reasons.set(boostKey(u), u.reason);
  const covered = [];
  const uncovered = [];
  for (const it of b.items) {
    const c = best.get(boostKey(it));
    if (c) covered.push(c);
    else uncovered.push(it);
  }
  covered.sort((x, y) => (y.profitPct ?? -999) - (x.profitPct ?? -999));
  box.replaceChildren(...covered.map((c) => arbCard(c, now)));
  $("#boost-uncovered-wrap").hidden = !uncovered.length;
  un.replaceChildren(
    ...uncovered.map((it) => {
      const row = el("div", "row");
      const name = el("div");
      name.append(el("div", "name", it.label), el("div", "meta", [it.match, it.category].filter(Boolean).join(" · ")));
      const right = el("div", "right");
      if (it.oldOdds) right.append(el("s", null, Number(it.oldOdds).toFixed(2)));
      right.append(el("b", null, Number(it.newOdds).toFixed(2)));
      row.append(name, right);
      row.append(el("div", "detail", reasons.get(boostKey(it)) || "No site, Polymarket or API price for the other side yet."));
      return row;
    }),
  );
}

// ------------------------------------------------------------------ sources

function sourceRow(name, ok, stateText, detail) {
  const row = el("div", "row");
  row.append(el("div", "name", name));
  row.append(el("div", `state ${ok === true ? "ok" : ok === false ? "bad" : "off"}`, stateText));
  if (detail) row.append(el("div", "detail", detail));
  return row;
}

function renderSources(now) {
  const rows = [];
  const s = data.scan;
  const errs = (src) => (s?.errors ?? []).filter((e) => e.source === src);
  // OddsPapi
  const oddsOff = data.health.some((h) => h.source === "oddspapi" && h.level === "off");
  if (oddsOff) rows.push(sourceRow("OddsPapi", null, "Off", "Optional. Set ODDSPAPI_KEY on Render to add bookmakers like Pinnacle."));
  else {
    const e = errs("oddspapi");
    rows.push(sourceRow("OddsPapi", s ? !e.length : null, s ? (e.length ? "Error" : "Fresh") : "No scan yet",
      [s ? `Last scan ${ago(now - s.finishedAt)}, ${s.stats.fixturesWithOdds} fixtures with odds, ${data.arbs.filter((a) => a.source === "oddspapi").length} arbs` : "", e[0]?.message].filter(Boolean).join(". ")));
  }
  // Stake boosts
  const b = data.boosted;
  rows.push(sourceRow("Stake boosts", b ? b.fresh : null, b ? (b.fresh ? "Fresh" : "Stale") : "Nothing yet",
    b ? `Uploaded ${ago(now - b.uploadedAt)}, ${b.count} boosts` : "Upload with the Stake boost userscript."));
  // Stake odds and every site feed
  const feeds = data.feeds ?? [];
  const stake = feeds.find((f) => f.book === "stake");
  const feedRow = (name, f) => sourceRow(name, f.error ? false : f.fresh, f.error ? "Error" : f.fresh ? "Fresh" : "Stale",
    [f.uploadedAt ? `Uploaded ${ago(now - f.uploadedAt)}, ${f.events} events, ${f.markets} markets` : "", f.error ? `Last upload failed: ${f.error.message}` : ""].filter(Boolean).join(". "));
  rows.push(stake ? feedRow("Stake odds", stake) : sourceRow("Stake odds", null, "Nothing yet", "Upload with the site odds userscript on stake.com."));
  // Polymarket
  if (!data.settings.polymarket) rows.push(sourceRow("Polymarket", null, "Off", "Turned off in Settings."));
  else {
    const e = errs("polymarket");
    const pm = s?.polymarket;
    rows.push(sourceRow("Polymarket", pm ? !e.length : e.length ? false : null, pm ? (e.length ? "Error" : "Fresh") : e.length ? "Error" : "Not checked yet",
      [pm ? `Last check ${ago(now - s.finishedAt)}, ${pm.games} games, ${pm.checked} boosts priced` : "Checked during a scan when boosts are uploaded.", e[0]?.message].filter(Boolean).join(". ")));
  }
  for (const f of feeds) if (f.book !== "stake") rows.push(feedRow(titleCase(f.book), f));
  if (!feeds.some((f) => f.book !== "stake")) rows.push(sourceRow("Site feeds", null, "Nothing yet", "Install the site odds userscript and scan a site."));
  if (data.local) rows.push(sourceRow("Local scrapers", data.local.count > 0, data.local.count ? "Fresh" : "Empty", `Uploaded ${ago(now - data.local.uploadedAt)}, ${data.local.count} arbs`));
  $("#source-rows").replaceChildren(...rows);

  // doctor checks
  const order = { error: 0, warn: 1, off: 2, ok: 3 };
  const checks = [...(data.health ?? [])].sort((a, b2) => order[a.level] - order[b2.level]);
  const words = { ok: "OK", warn: "Warning", error: "Error", off: "Off" };
  $("#health").replaceChildren(
    ...(checks.length
      ? checks.map((c) => sourceRow(c.title, c.level === "ok" ? true : c.level === "off" ? null : false, words[c.level] ?? c.level, c.detail))
      : [el("div", "row", "No checks yet.")]),
  );
  $("#doctor-btn").hidden = !data.aiEnabled;
  $("#doctor-hint").textContent = data.aiEnabled ? "Sends these checks (no secrets) to Claude for a plain-language diagnosis." : "Set ANTHROPIC_API_KEY on Render to get an AI diagnosis here.";
  if (data.doctor) {
    $("#doctor-out").hidden = false;
    $("#doctor-out").textContent = `${data.doctor.text}\n\nAsked ${ago(now - data.doctor.at)}.`;
  }

  // scan stats
  const items = s
    ? [
        ["Fixtures", s.stats.fixtures],
        ["With odds", s.stats.fixturesWithOdds],
        ["Markets checked", s.stats.markets],
        ["Books priced", Object.keys(s.stats.books ?? {}).length],
        ["Scan time", `${Math.round((s.finishedAt - s.startedAt) / 1000)} s`],
        ["Errors", s.errors.length],
      ]
    : [["Last scan", "None yet"]];
  $("#scan-stats").replaceChildren(
    ...items.map(([k, v]) => {
      const d = el("div");
      d.append(el("dt", null, k), el("dd", null, String(v)));
      return d;
    }),
  );
  $("#logs").textContent = (data.logs ?? []).map((l) => `${new Date(l.at).toLocaleTimeString()} ${l.level === "info" ? "" : l.level.toUpperCase() + " "}${l.text}`).join("\n");
}

// ------------------------------------------------------------------ settings

function renderSettings(now) {
  const left = data.window.until - now;
  $("#win-text").textContent = left > 0
    ? `Awake for ${duration(left)} more, scanning every ${data.settings.scanIntervalMin} min.${data.selfPing ? "" : " The server doesn't know its own address, so it may sleep sooner."}`
    : "Asleep soon. The free Render server sleeps about 15 minutes after the last visit. Scan now wakes it.";
  $("#alerts-state").textContent = data.alertsEnabled ? "on." : "off. Set NTFY_TOPIC on Render to turn them on.";
  $("#srv-url").value = location.origin;
  const link = el("a", null, location.origin + SCRIPT_PATH);
  link.href = SCRIPT_PATH;
  $("#script-url").replaceChildren(link);
  if (settingsDirty) return;
  const f = $("#settings");
  const s = data.settings;
  f.elements.bookmakers.value = (s.bookmakers ?? []).join(", ");
  f.elements.marketTypes.value = (s.marketTypes ?? []).join(", ");
  for (const k of ["minProfit", "lookaheadHours", "minLeadMinutes", "maxFixturesPerSport", "scanIntervalMin", "windowHours", "feedMaxAgeMin", "boostedMaxAgeMin", "polyFeePct"]) f.elements[k].value = s[k];
  for (const k of ["skipIntegerLines", "alertBoostedOnly", "alertStakeOnly", "polymarket"]) f.elements[k].checked = Boolean(s[k]);
  const box = $("#sports");
  box.replaceChildren(
    ...Object.entries(SPORTS).map(([id, name]) => {
      const l = el("label", "check");
      const cb = el("input");
      cb.type = "checkbox";
      cb.value = id;
      cb.checked = (s.sports ?? []).includes(Number(id));
      l.append(cb, el("span", null, name));
      return l;
    }),
  );
}

let keyLoaded = false;
async function loadUploadKey() {
  if (keyLoaded) return;
  try {
    const r = await api("/api/upload-key");
    $("#up-key").value = r.uploadKey;
    $("#up-key-hint").textContent = r.separate ? "Kept secret like a password. Change it on Render (UPLOAD_KEY)." : "UPLOAD_KEY isn't set on Render, so the app password is used.";
    keyLoaded = true;
  } catch {
    $("#up-key-hint").textContent = "Couldn't load the upload key.";
  }
}

// ------------------------------------------------------------------ calculator

function out(form, rows, msg) {
  const dl = form.querySelector(".calc-out");
  if (!rows) {
    dl.replaceChildren(el("div", "msg", msg || "Fill in every field with odds above 1."));
    return;
  }
  dl.replaceChildren(
    ...rows.map(([k, v, tone]) => {
      const d = el("div");
      d.append(el("dt", null, k), el("dd", tone, v));
      return d;
    }),
  );
}
const tone = (x) => (x > 0 ? "pos" : x < 0 ? "neg" : undefined);
const n = (form, name) => {
  const v = form.elements[name]?.value;
  return v === "" || v == null ? NaN : Number(v);
};

const CALCS = {
  hedge(f) {
    const r = hedge({ stake: n(f, "stake"), siteOdds: n(f, "siteOdds"), coverOdds: n(f, "coverOdds") });
    out(f, r && [["Cover stake", money(r.coverStake)], ["Net either way", money(r.net), tone(r.net)], ["Net %", pct(r.netPct), tone(r.net)], ["Total staked", money(r.totalStaked)]]);
  },
  arb(f) {
    const o = [n(f, "o1"), n(f, "o2"), n(f, "o3")].filter((x) => Number.isFinite(x));
    const mode = f.elements.mode.value;
    const amt = n(f, "amount");
    if (mode !== "total" && Number(mode) >= o.length) return out(f, null, "That leg has no odds.");
    const r = arbCalc({ odds: o, total: mode === "total" ? amt : undefined, fixed: mode === "total" ? undefined : { index: Number(mode), stake: amt } });
    out(f, r && [...r.stakes.map((s, i) => [`Stake ${i + 1}`, money(s)]), ["Total", money(r.total)], ["Returns", money(r.return)], ["Profit", money(r.profit), tone(r.profit)], ["Profit %", pct(r.profitPct), tone(r.profit)]]);
  },
  loss(f) {
    const r = lossBonus({ stake: n(f, "stake"), bonusPct: n(f, "bonusPct"), cashPct: n(f, "cashPct"), siteOdds: n(f, "siteOdds"), coverOdds: n(f, "coverOdds") });
    out(f, r && [["Cover stake", money(r.coverStake)], ["Value per round", money(r.evPerRound), tone(r.evPerRound)], ["Bonus as cash", money(r.bonusCash)], ["If the site bet wins", money(r.ifSiteWins), tone(r.ifSiteWins)], ["If it loses", money(r.ifSiteLoses), tone(r.ifSiteLoses)]]);
  },
  free(f) {
    const cover = n(f, "coverOdds");
    const r = freeBet({ amount: n(f, "amount"), siteOdds: n(f, "siteOdds"), marginPct: Number.isFinite(n(f, "marginPct")) ? n(f, "marginPct") : 5, coverOdds: Number.isFinite(cover) ? cover : undefined });
    const rows = r && [["Expected value", money(r.ev), tone(r.ev)], ["EV % of the free bet", pct(r.evPct)], ["Winnings if it wins", money(r.winIfItWins)]];
    if (r && r.coverStake != null) rows.push(["Cover stake", money(r.coverStake)], ["Locked profit", money(r.lockedProfit), tone(r.lockedProfit)], ["Locked % of the free bet", pct(r.lockedPct), tone(r.lockedProfit)]);
    out(f, rows);
  },
};

for (const f of document.querySelectorAll("form.calc")) {
  const run = () => CALCS[f.dataset.calc](f);
  f.addEventListener("input", run);
  f.addEventListener("submit", (e) => e.preventDefault());
  run();
}

// ------------------------------------------------------------------ actions

async function refresh() {
  try {
    data = await api("/api/state");
    render();
  } catch (e) {
    if (e.message !== "unauthorized") $("#last-scan").textContent = `Can't reach the server (${e.message}). It may be waking up.`;
  }
  schedule();
}

function schedule() {
  clearTimeout(pollTimer);
  if (!pw) return;
  const fast = data && (data.running || data.window.until > data.now);
  pollTimer = setTimeout(refresh, document.hidden ? 60_000 : fast ? (data.running ? 2000 : 15_000) : 30_000);
}

function showTab(name) {
  if (!document.getElementById(`tab-${name}`)) name = "arbs";
  tab = name;
  store.set("arb_tab", name);
  for (const s of document.querySelectorAll(".tab")) s.hidden = s.id !== `tab-${name}`;
  for (const b of document.querySelectorAll(".tabs button")) {
    if (b.dataset.tab === name) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  if (name === "settings" && pw) loadUploadKey();
  window.scrollTo(0, 0);
}

function showLogin(msg) {
  $("#app").hidden = true;
  $("#login").hidden = false;
  $("#login-err").hidden = !msg;
  $("#login-err").textContent = msg ?? "";
  clearTimeout(pollTimer);
}

$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  pw = $("#login-pw").value;
  try {
    data = await api("/api/state");
    store.set("arb_pw", pw);
    $("#login").hidden = true;
    $("#app").hidden = false;
    keyLoaded = false;
    showTab(tab);
    render();
    schedule();
  } catch (err) {
    if (err.message !== "unauthorized") showLogin(err.message);
  }
});

$("#scan-btn").addEventListener("click", async () => {
  $("#scan-btn").disabled = true;
  try {
    await api("/api/scan", { method: "POST" });
  } catch {
    /* shown by refresh */
  }
  setTimeout(refresh, 400);
});

$("#total").value = store.get("arb_total", "100");
$("#total").addEventListener("input", () => {
  store.set("arb_total", $("#total").value);
  if (data) render();
});
$("#f-stake").addEventListener("change", (e) => {
  filters.stakeOnly = e.target.checked;
  saveFilters();
});
$("#f-site").addEventListener("change", (e) => {
  filters.site = e.target.value;
  saveFilters();
});
$("#f-source").addEventListener("change", (e) => {
  filters.source = e.target.value;
  saveFilters();
});
$("#f-min").addEventListener("input", (e) => {
  filters.minProfit = e.target.value === "" ? 0 : Number(e.target.value);
  saveFilters();
});

for (const b of document.querySelectorAll(".tabs button")) b.addEventListener("click", () => showTab(b.dataset.tab));

$("#doctor-btn").addEventListener("click", async () => {
  const btn = $("#doctor-btn");
  btn.disabled = true;
  btn.textContent = "Asking…";
  try {
    const r = await api("/api/doctor", { method: "POST" });
    $("#doctor-out").hidden = false;
    $("#doctor-out").textContent = r.doctor?.text ?? "No reply.";
    await refresh();
  } catch (e) {
    $("#doctor-out").hidden = false;
    $("#doctor-out").textContent = `Failed: ${e.message}`;
  } finally {
    btn.disabled = false;
    btn.textContent = "Ask the AI doctor";
  }
});

$("#settings").addEventListener("input", () => (settingsDirty = true));
$("#settings").addEventListener("change", () => (settingsDirty = true));
$("#settings").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const body = {
    bookmakers: f.elements.bookmakers.value,
    marketTypes: f.elements.marketTypes.value,
    sports: [...document.querySelectorAll("#sports input:checked")].map((c) => c.value).join(","),
  };
  for (const k of ["skipIntegerLines", "alertBoostedOnly", "alertStakeOnly", "polymarket"]) body[k] = f.elements[k].checked;
  for (const k of ["minProfit", "lookaheadHours", "minLeadMinutes", "maxFixturesPerSport", "scanIntervalMin", "windowHours", "feedMaxAgeMin", "boostedMaxAgeMin", "polyFeePct"]) body[k] = f.elements[k].value;
  try {
    const r = await api("/api/settings", { method: "POST", body });
    settingsDirty = false;
    $("#settings-msg").textContent = r.rejected.length ? `Saved. These were not valid and kept their old value: ${r.rejected.join(", ")}.` : "Saved. The next scan uses these.";
    await refresh();
  } catch (err) {
    $("#settings-msg").textContent = `Not saved: ${err.message}`;
  }
});

for (const b of document.querySelectorAll("button.copy")) {
  b.addEventListener("click", async () => {
    const v = document.getElementById(b.dataset.copy).value;
    const ok = v && (await copyText(v));
    setCopyBtn(b, ok ? "Copied" : "Copy failed", ok);
    setTimeout(() => setCopyBtn(b, "Copy"), 1500);
  });
}

$("#win-extend").addEventListener("click", async () => {
  await api("/api/window", { method: "POST", body: { action: "extend", hours: 2 } }).catch(() => {});
  refresh();
});
$("#win-stop").addEventListener("click", async () => {
  await api("/api/window", { method: "POST", body: { action: "stop" } }).catch(() => {});
  refresh();
});
$("#logout").addEventListener("click", () => {
  store.del("arb_pw");
  pw = "";
  $("#up-key").value = "";
  keyLoaded = false;
  showLogin();
});

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && pw) refresh();
});

// ------------------------------------------------------------------ boot

showTab(tab);
if (!pw) showLogin();
else {
  $("#app").hidden = false;
  refresh();
}
