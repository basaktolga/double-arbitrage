// Arb Finder — hosted UI. Vanilla JS, no build step.
// Everything that comes from uploads or bookmakers is untrusted text, so it is only
// ever written with textContent, never innerHTML.

const SPORTS = {
  10: "Soccer", 11: "Basketball", 12: "Tennis", 13: "Baseball", 14: "American Football",
  15: "Ice Hockey", 16: "Dota 2", 17: "Counter-Strike", 18: "League of Legends", 19: "Darts",
  20: "MMA", 21: "Boxing", 22: "Handball", 23: "Volleyball", 24: "Snooker", 25: "Table Tennis",
  26: "Rugby", 27: "Cricket", 29: "Futsal", 61: "Valorant",
};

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
let filter = store.get("arb_filter", "all");
let tab = store.get("arb_tab", "arbs");
let pollTimer = null;
let settingsDirty = false;

// ------------------------------------------------------------------ api

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    headers: { authorization: `Bearer ${pw}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) {
    showLogin("Wrong password.");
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
function icon(name, cls = "i") {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", cls);
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(SVG, "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

function pill(text, tone, iconName) {
  const p = el("span", "pill");
  if (tone) p.dataset.tone = tone;
  if (iconName) p.append(icon(iconName));
  p.append(document.createTextNode(text));
  return p;
}

function notice(text, tone) {
  const n = el("p", "notice");
  if (tone) n.dataset.tone = tone;
  n.append(icon(tone ? "alert" : "info"), el("span", null, text));
  return n;
}

const empty = (text) => el("div", "panel empty", text);

function ago(ms) {
  if (ms == null) return "never";
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

function ageShort(sec) {
  if (sec == null) return "";
  if (sec < 60) return `${sec}s`;
  const m = Math.round(sec / 60);
  if (m < 90) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

function startsIn(sec, now) {
  if (!sec) return "";
  const diff = sec * 1000 - now;
  const when = new Date(sec * 1000);
  const hm = when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const day = when.toDateString() === new Date(now).toDateString() ? "today" : when.toLocaleDateString([], { weekday: "short", day: "numeric" });
  if (diff <= 0) return `started ${hm}`;
  const m = Math.round(diff / 60000);
  const rel = m < 90 ? `in ${m} min` : `in ${Math.round(m / 60)} h`;
  return `${day} ${hm} · ${rel}`;
}

const money = (x) => (Math.round(x * 100) / 100).toFixed(2);
const pct = (x) => `${x > 0 ? "+" : ""}${x.toFixed(2)}%`;
const total = () => Math.max(1, Number($("#total").value) || 100);

// ------------------------------------------------------------------ render

function render() {
  if (!data) return;
  const now = data.now;

  // header
  $("#demo-tag").hidden = !data.demo;
  const awake = $("#awake");
  const left = data.window.until - now;
  if (left > 0) {
    const m = Math.round(left / 60000);
    awake.textContent = `Live · ${m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`} left`;
    awake.className = "pill live";
    awake.dataset.tone = "success";
  } else {
    awake.textContent = "Idle · sleeps soon";
    awake.className = "pill";
    delete awake.dataset.tone;
  }
  $("#last-scan").textContent = data.scan ? `Last scan ${ago(now - data.scan.finishedAt)}` : "No scan yet";
  $("#progress").hidden = !data.running;
  $("#progress-text").textContent = data.progress || "Scanning…";
  $("#scan-btn").disabled = data.running;
  $("#scan-btn span").textContent = data.running ? "Scanning…" : "Scan";

  renderArbs(now);
  renderBoosted(now);
  renderSources(now);
  renderSettings(now);
}

function legRow(l, t) {
  const row = el("div", "leg");
  const left = el("div", "sel");
  left.append(el("span", null, l.selection));
  const book = el("span", `book${l.boosted ? " boosted" : ""}`);
  if (l.boosted) book.append(icon("zap"));
  book.append(document.createTextNode(l.book + (l.ageSec != null ? ` · ${ageShort(l.ageSec)} old` : "") + (l.limit ? ` · max ${Math.round(l.limit)}` : "")));
  left.append(book);
  const price = el("div", "price", l.price.toFixed(2));
  if (l.oldPrice) {
    const wrap = el("div");
    wrap.append(price, el("span", "old", Number(l.oldPrice).toFixed(2)));
    row.append(left, wrap);
  } else row.append(left, price);
  const stake = el("div", "stake", money(t * l.share));
  stake.append(el("small", null, `→ ${money(t * l.share * l.price)}`));
  row.append(stake);
  return row;
}

function arbCard(a, now, { showNegative = false } = {}) {
  const t = total();
  const node = $("#arb-card").content.firstElementChild.cloneNode(true);
  const p = a.profitPct;
  const strong = p >= 1.5;
  node.classList.toggle("strong", strong && p > 0);
  node.classList.toggle("neg", p <= 0);
  const prof = node.querySelector(".profit");
  prof.textContent = a.complete ? pct(p) : "—";
  prof.classList.toggle("thin", p > 0 && p < 0.5);
  prof.classList.toggle("neg", p <= 0 || !a.complete);
  const tags = node.querySelector(".tags");
  if (a.boosted) tags.append(pill("Boosted", "active", "zap"));
  if (a.source === "local") tags.append(pill("Scraper"));
  if (a.source === "polymarket") tags.append(pill("Polymarket"));
  if (a.wideSpread) tags.append(pill("Wide spread", "warn"));
  if (a.boostedStale) tags.append(pill("Stale boost", "warn"));
  if (a.sameBook) tags.append(pill("One book", "danger"));
  node.querySelector(".event").textContent = a.event;
  const meta = [a.market, a.sport, a.tournament, startsIn(a.startTime, now)].filter(Boolean).join(" · ");
  node.querySelector(".meta").textContent = meta;
  const legs = node.querySelector(".legs");
  if (!a.complete || !a.legs.length) {
    legs.append(el("div", "leg missing", "Not every outcome has a price from your bookmakers."));
  } else {
    for (const l of a.legs) legs.append(legRow(l, t));
  }
  const foot = node.querySelector(".arb-foot");
  if (a.source === "polymarket") {
    const poly = a.legs.find((l) => l.book === "polymarket");
    if (poly?.url) {
      const link = el("a", null, "Open on Polymarket");
      link.href = poly.url;
      link.target = "_blank";
      link.rel = "noopener";
      foot.append(link);
    }
    foot.append(notice("Polymarket price is the current best ask; it fills only up to the size on the book. Check depth and the draw / cancellation rules on both sides before betting.", "warn"));
  }
  if (a.sameBook) foot.append(notice("All legs are at the same book. Boosts on both sides are usually only valid inside a multi, or will be voided. Read the promo terms before betting.", "warn"));
  if (a.complete && a.legs.length) {
    const ret = t / a.legs.reduce((s, l) => s + 1 / l.price, 0);
    const r = el("span", null, "Return ");
    r.append(el("b", null, money(ret)), document.createTextNode(` on ${money(t)}`));
    foot.append(r);
    if (a.maxTotal) {
      const m = el("span", null, "Max total ");
      m.append(el("b", null, `≈ ${Math.floor(a.maxTotal)}`));
      foot.append(m);
    }
    if (p > 0 || showNegative) {
      const btn = el("button", "btn btn-secondary btn-sm copy");
      btn.type = "button";
      setCopyBtn(btn, false);
      btn.addEventListener("click", () => copySlip(a, t, btn));
      foot.append(btn);
    }
  }
  return node;
}

function setCopyBtn(btn, text) {
  btn.replaceChildren(icon(text === "Copied" ? "check" : "copy"), el("span", null, text || "Copy slip"));
}

async function copySlip(a, t, btn) {
  const lines = [
    `${a.event} — ${a.market} (${pct(a.profitPct)})`,
    ...a.legs.map((l) => `${l.selection}: ${l.price.toFixed(2)} @ ${l.book} — stake ${money(t * l.share)}`),
    `Re-check every price before betting. Place the boosted / riskier leg first.`,
  ].join("\n");
  try {
    await navigator.clipboard.writeText(lines);
    setCopyBtn(btn, "Copied");
  } catch {
    setCopyBtn(btn, "Copy failed");
  }
  setTimeout(() => setCopyBtn(btn, false), 1500);
}

function renderArbs(now) {
  document.querySelectorAll("#arb-filter button").forEach((c) => c.setAttribute("aria-pressed", String(c.dataset.f === filter)));
  const list = $("#arb-list");
  list.replaceChildren();
  let arbs = data.arbs;
  if (filter === "boosted") arbs = arbs.filter((a) => a.boosted);
  else if (filter === "oddspapi") arbs = arbs.filter((a) => a.source === "oddspapi");
  else if (filter === "local") arbs = arbs.filter((a) => a.source === "local");
  else if (filter === "polymarket") arbs = arbs.filter((a) => a.source === "polymarket");
  $("#badge-arbs").textContent = data.arbs.length ? String(data.arbs.length) : "";
  if (data.scan?.crash) list.append(notice(`Last scan crashed: ${data.scan.crash}. Check Sources.`, "danger"));
  if (!arbs.length) {
    const msg = !data.scan
      ? "No scan yet. Tap Scan; the first scan after the server wakes can take a minute."
      : filter === "boosted"
        ? "No boosted arbs right now. The Boosted tab shows how each boost compared."
        : "No arbitrage in the last scan. That's normal: real arbs are rare and short-lived.";
    list.append(empty(msg));
    return;
  }
  for (const a of arbs) list.append(arbCard(a, now));
}

function renderBoosted(now) {
  const head = $("#boost-head");
  const b = data.boosted;
  head.replaceChildren(
    !b
      ? notice("No boosted odds uploaded yet. On Stake, open the boost panel, choose Cloud setup, then scan all categories.")
      : notice(
          `${b.count} boosted selections uploaded ${ago(now - b.uploadedAt)}.` + (b.fresh ? "" : " Too old, so boosted alerts are paused until a fresh upload.") +
            " Check each boost's terms: Stake marks these as multi-bet boosts, so some may only apply inside a multi, and most have a low max stake.",
          b.fresh ? undefined : "warn",
        ),
  );
  const list = $("#boost-list");
  list.replaceChildren();
  if (!data.boostedChecks.length) list.append(empty(b ? "Nothing compared yet. Run a scan." : "Nothing to compare until boosts are uploaded."));
  for (const c of data.boostedChecks) list.append(arbCard(c, now, { showNegative: true }));

  const un = $("#boost-unmatched");
  un.replaceChildren();
  if (!data.unmatchedBoosted.length) un.append(el("div", "empty", "Every uploaded boost was compared."));
  for (const u of data.unmatchedBoosted.slice(0, 150)) {
    const row = el("div", "row");
    const name = el("div");
    name.append(el("div", "title", u.label), el("div", "sub", [u.match, u.category].filter(Boolean).join(" · ")));
    const odds = el("div", "odds");
    if (u.oldOdds) odds.append(el("s", null, Number(u.oldOdds).toFixed(2)));
    odds.append(el("b", null, Number(u.newOdds).toFixed(2)));
    row.append(name, odds);
    if (u.reason) row.append(el("div", "detail", u.reason));
    un.append(row);
  }
}

function renderSources(now) {
  const box = $("#health");
  box.replaceChildren();
  const order = { error: 0, warn: 1, off: 2, ok: 3 };
  const checks = [...data.health].sort((a, b) => order[a.level] - order[b.level]);
  const bad = checks.filter((c) => c.level === "error").length;
  const badge = $("#badge-health");
  badge.textContent = bad ? String(bad) : "";
  if (bad) badge.dataset.tone = "danger";
  else delete badge.dataset.tone;
  const names = { oddspapi: "OddsPapi", stake: "Stake boosted", local: "Local scrapers", server: "Server" };
  const levels = { ok: ["Healthy", "success"], warn: ["Warning", "warn"], error: ["Error", "danger"], off: ["Off", undefined] };
  if (!checks.length) box.append(el("div", "empty", "No checks yet."));
  for (const c of checks) {
    const row = el("div", "row");
    const t = el("div");
    t.append(el("div", "title", c.title), el("div", "sub", names[c.source] ?? c.source));
    const [label, tone] = levels[c.level] ?? [c.level];
    row.append(t, pill(label, tone));
    if (c.detail) row.append(el("div", "detail", c.detail));
    box.append(row);
  }
  if (data.doctor) $("#doctor-out").textContent = `${data.doctor.text}\n\nAsked ${ago(now - data.doctor.at)}.`;

  const st = $("#scan-stats");
  st.replaceChildren();
  const s = data.scan;
  const items = s
    ? [
        [s.stats.fixtures, "fixtures"],
        [s.stats.fixturesWithOdds, "with odds"],
        [s.stats.markets, "markets checked"],
        [Object.keys(s.stats.books).length, "books priced"],
        [Math.round((s.finishedAt - s.startedAt) / 1000) + "s", "scan time"],
        [s.errors.length, "errors"],
      ]
    : [["—", "No scan yet"]];
  for (const [v, k] of items) st.append(el("dt", null, k[0].toUpperCase() + k.slice(1)), el("dd", null, String(v)));
  if (s?.usedFallback) st.append(el("dd", "full hint", "Used slower per-fixture odds (main-odds endpoint not allowed for this key)."));
  $("#logs").textContent = data.logs.map((l) => `${new Date(l.at).toLocaleTimeString()} ${l.level === "info" ? "" : l.level.toUpperCase() + " "}${l.text}`).join("\n");
}

function renderSettings(now) {
  const left = data.window.until - now;
  $("#win-text").textContent = left > 0
    ? `Awake for another ${Math.round(left / 60000)} min, rescanning every ${data.settings.scanIntervalMin} min.${data.selfPing ? "" : " The self-ping URL is unknown, so it may sleep sooner."}`
    : "Closed. The server sleeps about 15 minutes after the last visit. Tap Scan to wake it.";
  $("#alerts-state").textContent = data.alertsEnabled ? "on (ntfy)" : "off. Set NTFY_TOPIC on the server to turn them on.";
  if (settingsDirty) return;
  const f = $("#settings");
  const s = data.settings;
  f.bookmakers.value = s.bookmakers.join(", ");
  for (const k of ["minProfit", "lookaheadHours", "minLeadMinutes", "maxFixturesPerSport", "scanIntervalMin", "windowHours"]) f[k].value = s[k];
  f.skipIntegerLines.checked = s.skipIntegerLines;
  f.alertBoostedOnly.checked = s.alertBoostedOnly;
  const box = $("#sports");
  box.replaceChildren();
  for (const [id, name] of Object.entries(SPORTS)) {
    const l = el("label");
    const cb = el("input");
    cb.type = "checkbox";
    cb.value = id;
    cb.checked = s.sports.includes(Number(id));
    cb.addEventListener("change", () => (settingsDirty = true));
    l.append(cb, document.createTextNode(name));
    box.append(l);
  }
}

// ------------------------------------------------------------------ actions

async function refresh() {
  try {
    data = await api("/api/state");
    render();
  } catch (e) {
    if (e.message !== "unauthorized") $("#last-scan").textContent = `Can't reach server (${e.message}) — it may be waking up…`;
  }
  schedule();
}

function schedule() {
  clearTimeout(pollTimer);
  const fast = data && (data.running || data.window.until > data.now);
  pollTimer = setTimeout(refresh, document.hidden ? 60_000 : fast ? (data.running ? 2000 : 15_000) : 30_000);
}

function showTab(name) {
  tab = name;
  store.set("arb_tab", name);
  for (const s of document.querySelectorAll(".tab")) s.hidden = s.id !== `tab-${name}`;
  for (const b of document.querySelectorAll(".tabs button")) {
    if (b.dataset.tab === name) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  window.scrollTo(0, 0);
}

function showLogin(msg) {
  $("#app").hidden = true;
  $("#login").hidden = false;
  mesh.start();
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
    mesh.stop();
    $("#app").hidden = false;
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
    /* surfaced by refresh */
  }
  setTimeout(refresh, 400);
});

$("#arb-filter").addEventListener("click", (e) => {
  const c = e.target.closest("button");
  if (!c) return;
  filter = c.dataset.f;
  store.set("arb_filter", filter);
  render();
});

$("#total").value = store.get("arb_total", "100");
$("#total").addEventListener("input", () => {
  store.set("arb_total", $("#total").value);
  render();
});

for (const b of document.querySelectorAll(".tabs button")) b.addEventListener("click", () => showTab(b.dataset.tab));

$("#doctor-btn").addEventListener("click", async () => {
  const btn = $("#doctor-btn");
  btn.disabled = true;
  btn.querySelector("span").textContent = "Thinking…";
  try {
    const r = await api("/api/doctor", { method: "POST" });
    $("#doctor-out").textContent = r.doctor?.text ?? "No reply.";
    await refresh();
  } catch (e) {
    $("#doctor-out").textContent = `Failed: ${e.message}`;
  } finally {
    btn.disabled = false;
    btn.querySelector("span").textContent = "Diagnose";
  }
});

$("#settings").addEventListener("input", () => (settingsDirty = true));
$("#settings").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const body = {
    bookmakers: f.bookmakers.value,
    sports: [...document.querySelectorAll("#sports input:checked")].map((c) => c.value).join(","),
    skipIntegerLines: f.skipIntegerLines.checked,
    alertBoostedOnly: f.alertBoostedOnly.checked,
  };
  for (const k of ["minProfit", "lookaheadHours", "minLeadMinutes", "maxFixturesPerSport", "scanIntervalMin", "windowHours"]) body[k] = f[k].value;
  try {
    const r = await api("/api/settings", { method: "POST", body });
    settingsDirty = false;
    $("#settings-msg").textContent = r.rejected.length ? `Saved. Ignored invalid: ${r.rejected.join(", ")}` : "Saved. Next scan uses these.";
    await refresh();
  } catch (err) {
    $("#settings-msg").textContent = `Not saved: ${err.message}`;
  }
});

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
  showLogin();
});

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && pw) refresh();
});

// ------------------------------------------------------------------ chrome

function setThemeIcon() {
  const dark = document.documentElement.classList.contains("dark");
  const btn = $("#theme");
  btn.replaceChildren(icon(dark ? "sun" : "moon"));
  btn.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
  btn.title = dark ? "Light mode" : "Dark mode";
  document.querySelector('meta[name="theme-color"]').content = dark ? "#0a101c" : "#ffffff";
}
$("#theme").addEventListener("click", () => {
  const dark = !document.documentElement.classList.contains("dark");
  document.documentElement.classList.toggle("dark", dark);
  store.set("arb_theme", dark ? "dark" : "light");
  setThemeIcon();
});
setThemeIcon();

const onScroll = () => ($("#topbar").dataset.scrolled = String(window.scrollY > 4));
window.addEventListener("scroll", onScroll, { passive: true });

// The one place ASCII appears: Tessera's gradient mesh, drawn as a drifting
// character field behind the login card.
const mesh = (() => {
  const canvas = $("#mesh");
  const ctx = canvas.getContext("2d");
  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const blobs = [
    { x: 0.12, y: 0.25, r: 0.42, c: hex("#533afd"), sx: 0.06, sy: 0.05, ph: 0, w: 1 },
    { x: 0.5, y: 0.1, r: 0.36, c: hex("#a99cff"), sx: 0.05, sy: 0.06, ph: 2.1, w: 0.9 },
    { x: 0.85, y: 0.22, r: 0.4, c: hex("#f96bee"), sx: 0.05, sy: 0.07, ph: 3.4, w: 0.9 },
    { x: 0.7, y: 0.55, r: 0.38, c: hex("#ea2261"), sx: 0.07, sy: 0.04, ph: 4.2, w: 0.8 },
  ];
  const RAMP = "    ....····::::--==++**#";
  const hash = (x, y) => {
    const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const noise = (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const fs = 12;
  let W = 0, H = 0, cols = 0, rows = 0, cw = 7, ch = 14, raf = 0, last = 0, on = false;

  function resize() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const r = canvas.getBoundingClientRect();
    W = r.width;
    H = r.height;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = `400 ${fs}px "Geist Mono", ui-monospace, monospace`;
    ctx.textBaseline = "top";
    cw = ctx.measureText("M").width;
    ch = fs * 1.18;
    cols = Math.ceil(W / cw) + 1;
    rows = Math.ceil(H / ch) + 1;
  }

  function frame(t) {
    const time = t / 1000;
    const alpha = document.documentElement.classList.contains("dark") ? 0.85 : 1;
    ctx.clearRect(0, 0, W, H);
    const aspect = W / Math.max(H, 1);
    const pos = blobs.map((b) => ({ x: b.x + Math.sin(time * b.sx + b.ph) * 0.06, y: b.y + Math.cos(time * b.sy * 1.3 + b.ph) * 0.12, r2: b.r * b.r, b }));
    for (let j = 0; j < rows; j++) {
      const ny = (j * ch) / H;
      for (let i = 0; i < cols; i++) {
        const nx = (i * cw) / W;
        let ws = 0, r = 0, g = 0, bl = 0;
        for (const p of pos) {
          const dx = (nx - p.x) * aspect * 0.55, dy = ny - p.y;
          const w = p.b.w * Math.exp(-(dx * dx + dy * dy) / p.r2);
          ws += w;
          r += p.b.c[0] * w;
          g += p.b.c[1] * w;
          bl += p.b.c[2] * w;
        }
        let v = Math.min(1, ws * 0.62) * (0.5 + 0.6 * noise(i * 0.09 + time * 0.25, j * 0.16 - time * 0.18)) * 0.9;
        v = Math.max(0, Math.min(1, v));
        v = v * v * (1.15 - 0.15 * v);
        const chr = RAMP[Math.floor(v * (RAMP.length - 1))];
        if (chr === " ") continue;
        const inv = 1 / Math.max(ws, 1e-6);
        ctx.fillStyle = `rgba(${(r * inv) | 0},${(g * inv) | 0},${(bl * inv) | 0},${(0.16 + v * 0.56) * alpha})`;
        ctx.fillText(chr, i * cw, j * ch);
      }
    }
  }

  function loop(t) {
    if (!on) return;
    raf = requestAnimationFrame(loop);
    if (t - last < 50) return; // ~20 fps is plenty for drifting atmosphere
    last = t;
    frame(t);
  }

  addEventListener("resize", () => on && (resize(), frame(performance.now())));
  return {
    start() {
      if (on) return;
      on = true;
      resize();
      document.fonts?.ready.then(() => on && (resize(), frame(performance.now())));
      if (reduce) frame(12_000);
      else raf = requestAnimationFrame(loop);
    },
    stop() {
      on = false;
      cancelAnimationFrame(raf);
    },
  };
})();

// ------------------------------------------------------------------ boot

showTab(tab);
if (!pw) showLogin();
else {
  $("#app").hidden = false;
  refresh();
}
