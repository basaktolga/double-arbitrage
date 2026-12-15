// ==UserScript==
// @name         Site Odds Uploader
// @description  Reads pre-match odds (1X2, Total 2.5, moneyline, BTTS) on Stake and the supported betting sites and uploads them to your hosted Arb Finder. Never places bets.
// @version      1.2
// @match        *://*/*
// @grant        GM_xmlhttpRequest
// @grant        GM.xmlHttpRequest
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      *
// @run-at       document-idle
// ==/UserScript==

/*
 * One script for every platform. It does nothing on a site that is not listed in BRANDS
 * or PLATFORM_HOSTS below, so the broad @match only exists because the sites keep
 * moving to new numbered domains.
 *
 * How odds are read (details and response shapes in PLATFORMS.md):
 *   stake         page DOM (fixture rows, outcome buttons), Market dropdown switched to Total / BTTS
 *   digitain      the site's own XOR-obfuscated JSON (getevent / event lists), found in the page's
 *                 network history and fetched again
 *   betby         the SptPub prematch JSON (api-*.sptpub.com/api/v4/prematch/...), same way
 *   pronet        LSports-style JSON from sb.<domain>/v1/..., same way
 *   betconstruct  its own swarm WebSocket session (request_session + get), using the site's config
 *   betsolutions  the SignalR "clienthub" (getSports / getEvents / GetEventMarkets)
 *   obg           Bets10's sportsbook JSON (/api/sb/v1/widgets/...), sent again with the page's x-sb-* headers
 *   xbet          1xBet-platform LineFeed JSON (1xBet, Betandyou, Betwinner, Melbet mirrors)
 *   eris          no reader yet: use Debug to copy what the page loads
 *
 * Everything parsed is uploaded as  { book, scrapedAt, events: [{ sport, home, away, startTime,
 * markets: [{ type, line?, prices }] }] }  to  <server>/api/feed/upload  with the upload key.
 */

(function () {
  'use strict';

  // ───────────────────────── brand → domain config ─────────────────────────
  // `host` is tested against location.hostname. Numbered mirrors (hepbet123.com) match too.
  // Add a brand here when a site moves to a domain that no longer contains its name.
  const BRANDS = [
    { brand: 'stake', platform: 'stake', host: /(^|\.)(stake\.(com|bet|games|ac|pet|mba|jp|br)|searedup\.com)$/ },
    // BetConstruct
    { brand: 'hepbet', platform: 'betconstruct', host: /(^|\.)hepbet\d*\./ },
    { brand: 'lordpalace', platform: 'betconstruct', host: /(^|\.)lordpalace\d*\./ },
    { brand: 'nycbahis', platform: 'betconstruct', host: /(^|\.)nycbahis\d*\./ },
    { brand: 'betlike', platform: 'betconstruct', host: /(^|\.)betlike\d*\./ },
    { brand: 'bahislion', platform: 'betconstruct', host: /(^|\.)bahislion\d*\./ },
    // Digitain (the sportsbook itself runs in an iframe, see PLATFORM_HOSTS)
    { brand: 'hipercasino', platform: 'digitain', host: /(^|\.)hipercasino\d*\./ },
    { brand: 'casinoper', platform: 'digitain', host: /(^|\.)casinoper\d*\./ },
    { brand: 'bahisnow', platform: 'digitain', host: /(^|\.)bahisnow\d*\./ },
    { brand: 'casilot', platform: 'digitain', host: /(^|\.)casilot\d*\./ },
    { brand: 'napolibet', platform: 'digitain', host: /(^|\.)napolibet\d*\./ },
    { brand: 'betsnice', platform: 'digitain', host: /(^|\.)betsnice\d*\./ },
    { brand: 'bahisteyim', platform: 'digitain', host: /(^|\.)bahisteyim\d*\./ },
    { brand: 'exonbet', platform: 'digitain', host: /(^|\.)exonbet\d*\./ },
    // Pronet
    { brand: 'tulipbet', platform: 'pronet', host: /(^|\.)tulipbet\d*\./ },
    { brand: 'elexbet', platform: 'pronet', host: /(^|\.)elexbet\d*\./ },
    { brand: 'betebet', platform: 'pronet', host: /(^|\.)betebet\d*\./ },
    { brand: 'betvole', platform: 'pronet', host: /(^|\.)betvole\d*\./ },
    // Eris Gaming
    { brand: 'betim', platform: 'eris', host: /(^|\.)betim\d*\./ },
    { brand: 'nolimit', platform: 'eris', host: /(^|\.)nolimit(bet)?\d*\./ },
    { brand: 'bycasino', platform: 'eris', host: /(^|\.)bycasino\d*\./ },
    { brand: 'zlot', platform: 'eris', host: /(^|\.)zlot\d*\./ },
    // Betby
    { brand: 'privebet', platform: 'betby', host: /(^|\.)privebet\d*\./ },
    { brand: 'rainbet', platform: 'betby', host: /(^|\.)rainbet\.com$/ },
    // BetSolutions
    { brand: 'dumanbet', platform: 'betsolutions', host: /(^|\.)dumanbet\d*\./ },
    // Betsson OBG (Bets10 numbered mirrors such as www.10057bets10.com)
    { brand: 'bets10', platform: 'obg', host: /(^|\.)\d*bets10\d*\./ },
    // 1xBet platform (mirrors like betandyou-42599.top, betwinner-52364.pro)
    { brand: '1xbet', platform: 'xbet', host: /(^|\.)1x-?bet[-\d]*\./ },
    { brand: 'betandyou', platform: 'xbet', host: /(^|\.)betandyou[-\d]*\./ },
    { brand: 'betwinner', platform: 'xbet', host: /(^|\.)betwinner[-\d]*\./ },
    { brand: 'melbet', platform: 'xbet', host: /(^|\.)melbet[-\d]*\./ },
  ];

  // Sportsbook iframes. The brand comes from the parent page (document.referrer).
  const PLATFORM_HOSTS = [
    { platform: 'digitain', host: /(^|\.)(dtnhc|cnsprt\d*)\.com$/ },
    { platform: 'betby', host: /(^|\.)(privesports\.com|sptpub\.com)$/ },
    { platform: 'betsolutions', host: /^sports\.dumanbet\d*\./ },
  ];

  // ───────────────────────── pure helpers (also used by tests) ─────────────────────────
  const num = (s) => {
    const v = parseFloat(String(s ?? '').trim().replace(',', '.'));
    return Number.isFinite(v) ? v : NaN;
  };
  const isHalfLine = (l) => Number.isFinite(l) && Math.abs((l % 1) - 0.5) < 1e-9;
  const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

  function brandFor(hostname) {
    const h = String(hostname || '').toLowerCase();
    const b = BRANDS.find((x) => x.host.test(h));
    return b ? { brand: b.brand, platform: b.platform } : null;
  }
  function platformHostFor(hostname) {
    const h = String(hostname || '').toLowerCase();
    const p = PLATFORM_HOSTS.find((x) => x.host.test(h));
    return p ? p.platform : null;
  }

  /** Unix seconds from ms, s, ISO or "/Date(ms)/". */
  function toUnix(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'string') {
      const m = v.match(/Date\((\d+)/);
      if (m) return Math.round(Number(m[1]) / 1000);
      if (/^\d+$/.test(v)) v = Number(v);
      else { const t = Date.parse(v); return Number.isFinite(t) ? Math.round(t / 1000) : null; }
    }
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    return v > 1e12 ? Math.round(v / 1000) : Math.round(v);
  }

  /** Accumulates events and markets, one entry per match. */
  function FeedBuilder() {
    const events = new Map();
    let errors = 0;
    const key = (home, away, start) => [home.toLowerCase(), away.toLowerCase(), start ? Math.round(start / 600) : ''].join('|');
    return {
      event(sport, home, away, startTime) {
        home = clean(home); away = clean(away);
        if (!home || !away || home.toLowerCase() === away.toLowerCase()) return null;
        const st = toUnix(startTime);
        const k = key(home, away, st);
        if (!events.has(k)) events.set(k, { sport: sport || '', home, away, startTime: st, markets: {} });
        return events.get(k);
      },
      market(ev, type, prices, line) {
        if (!ev) return false;
        const p = {};
        for (const [k, v] of Object.entries(prices || {})) {
          const n = num(v);
          if (n > 1 && n < 1000) p[k] = Math.round(n * 1000) / 1000;
        }
        const need = { '1x2': ['1', 'X', '2'], moneyline: ['1', '2'], totals: ['over', 'under'], btts: ['yes', 'no'] }[type];
        if (!need || !need.every((k) => p[k])) return false;
        if (type === 'totals' && !isHalfLine(Number(line))) return false; // whole/quarter lines can push
        ev.markets[type + '|' + (type === 'totals' ? Number(line) : '')] = type === 'totals' ? { type, line: Number(line), prices: p } : { type, prices: p };
        return true;
      },
      error() { errors++; },
      get errors() { return errors; },
      list() {
        return [...events.values()]
          .map((e) => ({ sport: e.sport, home: e.home, away: e.away, startTime: e.startTime, markets: Object.values(e.markets) }))
          .filter((e) => e.markets.length);
      },
    };
  }

  // ── Stake: rows pulled from the DOM → events ──
  // row: { href, sport, teams: [home, away] | null, title, label, outcomes: [{ name, odds }] }
  const STAKE_SPORTS = {
    soccer: 'soccer', basketball: 'basketball', tennis: 'tennis', mma: 'mma', 'ice-hockey': 'ice-hockey',
    'american-football': 'american-football', baseball: 'baseball', volleyball: 'volleyball', handball: 'handball',
    boxing: 'boxing', 'table-tennis': 'table-tennis', esports: 'esports', darts: 'darts',
  };
  function parseStakeRows(rows, fb, now = Date.now()) {
    let added = 0;
    for (const r of rows) {
      try {
        const m = String(r.href || '').match(/\/sports\/([a-z0-9-]+)\/.*?\/(\d{13})-[^/]+\/?$/);
        if (!m) continue;
        const startMs = Number(m[2]);
        if (startMs <= now) continue; // live or started: pre-match only
        let [home, away] = r.teams || [];
        if ((!home || !away) && r.title && r.title.includes(' - ')) [home, away] = r.title.split(' - ');
        if (!home || !away) continue;
        const ev = fb.event(STAKE_SPORTS[m[1]] || m[1], home, away, startMs);
        const label = String(r.label || '').toLowerCase();
        const outs = (r.outcomes || []).filter((o) => num(o.odds) > 1);
        const name = (o) => clean(o.name).toLowerCase();
        let ok = false;
        if (outs.length === 3 && /1x2|match result|full time/.test(label)) {
          ok = fb.market(ev, '1x2', { 1: outs[0].odds, X: outs[1].odds, 2: outs[2].odds });
        } else if (outs.length === 2 && /winner|moneyline|match/.test(label) && !/draw/.test(outs.map(name).join(' '))) {
          ok = fb.market(ev, 'moneyline', { 1: outs[0].odds, 2: outs[1].odds });
        } else if (outs.length === 2 && /total/.test(label) && !/corner|card|team|half|period|quarter|set|map/.test(label)) {
          const over = outs.find((o) => /^over\b/i.test(clean(o.name)));
          const under = outs.find((o) => /^under\b/i.test(clean(o.name)));
          const lo = over && num(clean(over.name).replace(/^over\s*/i, ''));
          const lu = under && num(clean(under.name).replace(/^under\s*/i, ''));
          if (over && under && lo === lu) ok = fb.market(ev, 'totals', { over: over.odds, under: under.odds }, lo);
        } else if (outs.length === 2 && /both teams to score/.test(label)) {
          const yes = outs.find((o) => /^yes$/i.test(clean(o.name)));
          const no = outs.find((o) => /^no$/i.test(clean(o.name)));
          if (yes && no) ok = fb.market(ev, 'btts', { yes: yes.odds, no: no.odds });
        }
        if (ok) added++;
      } catch (e) { fb.error(); }
    }
    return added;
  }

  // ── Digitain: XOR-obfuscated JSON ──
  // Bytes are XORed with one key byte (8); a framing byte (0x04) overwrites one byte every 8192.
  // Control characters are dropped after decoding, as the repo scraper does; English (langId=2) keeps it ASCII.
  function decodeDigitain(bytes) {
    if (!bytes || !bytes.length) return null;
    const td = new TextDecoder('utf-8');
    const tryParse = (arr) => {
      let s = td.decode(arr);
      const i = [s.indexOf('['), s.indexOf('{')].filter((x) => x >= 0).sort((a, b) => a - b)[0];
      if (i == null) return null;
      try { return JSON.parse(s.slice(i)); } catch (e) { return null; }
    };
    const first = bytes[0];
    if (first === 0x5b || first === 0x7b) { const j = tryParse(bytes); if (j) return j; }
    const keys = [];
    for (let i = 0; i < Math.min(4, bytes.length); i++) keys.push(bytes[i] ^ 0x5b, bytes[i] ^ 0x7b);
    for (let k = 0; k < 256; k++) keys.push(k);
    const seen = new Set();
    for (const k of keys) {
      if (seen.has(k)) continue;
      seen.add(k);
      const out = new Uint8Array(bytes.length);
      let n = 0;
      for (let i = 0; i < bytes.length; i++) {
        const c = bytes[i] ^ k;
        if (c >= 0x20 || c === 9 || c === 10 || c === 13) out[n++] = c;
      }
      const j = tryParse(out.subarray(0, n));
      if (j) return j;
    }
    return null;
  }

  const DIGITAIN_SPORT = { 1: 'soccer', 2: 'basketball', 3: 'tennis', 4: 'ice-hockey', 5: 'volleyball', 6: 'handball' };
  const sportName = (s) => {
    const t = String(s || '').toLowerCase();
    if (/soccer|football|futbol/.test(t) && !/american/.test(t)) return 'soccer';
    if (/basket/.test(t)) return 'basketball';
    if (/tennis|tenis/.test(t) && !/table|masa/.test(t)) return 'tennis';
    if (/mma|ufc|mixed/.test(t)) return 'mma';
    if (/hockey|hokey/.test(t)) return 'ice-hockey';
    if (/volley|voleybol/.test(t)) return 'volleyball';
    if (/handball|hentbol/.test(t)) return 'handball';
    return t.replace(/[^a-z0-9-]/g, '');
  };

  /** One Digitain getevent family (array) or a single event object → events. */
  function parseDigitain(json, fb) {
    const list = Array.isArray(json) ? json : (json && (json.Events || json.events || json.Data)) || (json ? [json] : []);
    const mains = list.filter((e) => e && typeof e === 'object' && String(e.N || '').includes(' - ') && !e.SEPN && !(e.EPTId > 0));
    let added = 0;
    for (const e of mains) {
      try {
        const [home, away] = String(e.N).split(' - ');
        const sport = e.SN ? sportName(e.SN) : (DIGITAIN_SPORT[e.SId ?? e.SID ?? e.SportId] || '');
        const ev = fb.event(sport, home, away, e.D ?? e.StartDate ?? e.SD ?? e.Date);
        for (const st of e.StakeTypes || []) {
          const stakes = (st.Stakes || []).filter((s) => num(s.F) > 1);
          if (!stakes.length) continue;
          const gn = clean(st.N || stakes[0].GN || '').toLowerCase().replace(/:$/, '');
          const names = stakes.map((s) => clean(s.N).toLowerCase());
          const bad = /half|handicap|double|period|quarter|\bset|corner|card|\bteam\b|asian|exact|odd|even|minute|race|interval/.test(gn);
          if (bad) continue;
          if (stakes.length === 3 && /^(1x2|match result|result|full time result|winner)$/.test(gn)) {
            const pick = (re, i) => stakes.find((s) => re.test(clean(s.N).toLowerCase())) || stakes[i];
            if (fb.market(ev, '1x2', { 1: pick(/^(w1|1|home)$/, 0).F, X: pick(/^(x|draw)$/, 1).F, 2: pick(/^(w2|2|away)$/, 2).F })) added++;
          } else if (stakes.length === 2 && /^(winner|match winner|moneyline|winner \(incl\. overtime\)|12)$/.test(gn) && !names.includes('x')) {
            if (fb.market(ev, 'moneyline', { 1: stakes[0].F, 2: stakes[1].F })) added++;
          } else if (/^(total|totals|total goals|over\/under)$/.test(gn)) {
            const byLine = {};
            for (const s of stakes) {
              const side = /^over/.test(clean(s.N).toLowerCase()) ? 'over' : /^under/.test(clean(s.N).toLowerCase()) ? 'under' : null;
              const line = num(s.A);
              if (side && Number.isFinite(line)) (byLine[line] ||= {})[side] = s.F;
            }
            for (const [line, p] of Object.entries(byLine)) if (fb.market(ev, 'totals', p, Number(line))) added++;
          } else if (/^both teams to score$/.test(gn)) {
            const yes = stakes.find((s) => /^yes$/i.test(clean(s.N)));
            const no = stakes.find((s) => /^no$/i.test(clean(s.N)));
            if (yes && no && fb.market(ev, 'btts', { yes: yes.F, no: no.F })) added++;
          }
        }
      } catch (err) { fb.error(); }
    }
    return added;
  }

  /** Ids of matches in a Digitain event list (for getevent calls). */
  function digitainIds(json) {
    const ids = [];
    const walk = (o, d) => {
      if (!o || typeof o !== 'object' || d > 6) return;
      if (Array.isArray(o)) { o.forEach((x) => walk(x, d + 1)); return; }
      if (Number.isInteger(o.Id) && String(o.N || '').includes(' - ') && !(o.EPTId > 0)) ids.push(o.Id);
      for (const v of Object.values(o)) if (v && typeof v === 'object') walk(v, d + 1);
    };
    walk(json, 0);
    return [...new Set(ids)];
  }

  // ── Betby / SptPub (Betradar-style market and outcome ids) ──
  const BETBY_SPORT = { 1: 'soccer', 2: 'basketball', 3: 'baseball', 4: 'ice-hockey', 5: 'tennis', 16: 'american-football', 117: 'mma' };
  function findCompetitors(o, d = 0) {
    if (!o || typeof o !== 'object' || d > 5) return null;
    const c = o.competitors;
    if (Array.isArray(c) && c.length >= 2 && c[0] && c[1] && c[0].name && c[1].name) return [c[0].name, c[1].name];
    for (const v of Object.values(o)) {
      if (v && typeof v === 'object') { const r = findCompetitors(v, d + 1); if (r) return r; }
    }
    return null;
  }
  function parseBetby(json, fb, now = Date.now()) {
    const evs = json && json.events;
    if (!evs || typeof evs !== 'object') return 0;
    let added = 0;
    for (const e of Object.values(evs)) {
      try {
        if (!e || !e.markets) continue;
        const desc = e.desc || e.description || e;
        const names = findCompetitors(desc) || findCompetitors(e);
        if (!names) continue;
        const start = toUnix(desc.scheduled ?? desc.start_time ?? e.scheduled);
        if (start && start * 1000 <= now) continue;
        const ev = fb.event(BETBY_SPORT[desc.sport] || sportName(desc.sport_name || ''), names[0], names[1], start);
        const mk = e.markets;
        const k = (m, spec, o) => mk[m] && mk[m][spec] && mk[m][spec][o] && mk[m][spec][o].k;
        if (mk['1'] && fb.market(ev, '1x2', { 1: k('1', '', '1'), X: k('1', '', '2'), 2: k('1', '', '3') })) added++;
        for (const id of ['186', '219', '251', '340']) {
          if (mk[id] && fb.market(ev, 'moneyline', { 1: k(id, '', '4'), 2: k(id, '', '5') })) { added++; break; }
        }
        if (mk['18']) {
          for (const spec of Object.keys(mk['18'])) {
            const line = num((spec.match(/total=([\d.]+)/) || [])[1]);
            if (fb.market(ev, 'totals', { over: k('18', spec, '12'), under: k('18', spec, '13') }, line)) added++;
          }
        }
        if (mk['29'] && fb.market(ev, 'btts', { yes: k('29', '', '74'), no: k('29', '', '76') })) added++;
      } catch (err) { fb.error(); }
    }
    return added;
  }

  // ── BetConstruct swarm "get" result ──
  // data.sport[id].region[id].competition[id].game[id].market[id].event[id]
  function parseSwarm(data, fb, now = Date.now()) {
    let added = 0;
    const vals = (o) => (o && typeof o === 'object' ? Object.values(o) : []);
    const games = [];
    for (const sp of vals(data && data.sport)) {
      const sport = sportName(sp.alias || sp.name);
      const comps = [...vals(sp.competition), ...vals(sp.region).flatMap((r) => vals(r.competition))];
      for (const c of comps) for (const g of vals(c.game)) games.push([sport, g]);
    }
    for (const [sport, g] of games) {
      try {
        if (!g.team1_name || !g.team2_name) continue;
        if (g.start_ts && g.start_ts * 1000 <= now) continue;
        if (g.type === 1) continue; // live
        const ev = fb.event(sport, g.team1_name, g.team2_name, g.start_ts);
        for (const m of vals(g.market)) {
          const evs = vals(m.event);
          const by = (re) => evs.find((x) => re.test(String(x.type || x.type_1 || x.name || '')));
          const t = String(m.market_type || m.type || '');
          if (t === 'P1XP2' || t === 'MatchResult') {
            if (fb.market(ev, '1x2', { 1: (by(/^(P1|W1)$/) || {}).price, X: (by(/^X$/) || {}).price, 2: (by(/^(P2|W2)$/) || {}).price })) added++;
          } else if (t === 'P1P2' || t === 'MatchWinner') {
            if (fb.market(ev, 'moneyline', { 1: (by(/^(P1|W1)$/) || {}).price, 2: (by(/^(P2|W2)$/) || {}).price })) added++;
          } else if (t === 'OverUnder' || t === 'TotalGoals' || t === 'Total') {
            const line = num(m.base ?? (evs[0] && evs[0].base));
            if (fb.market(ev, 'totals', { over: (by(/^Over$/i) || {}).price, under: (by(/^Under$/i) || {}).price }, line)) added++;
          } else if (t === 'BothTeamsToScore') {
            if (fb.market(ev, 'btts', { yes: (by(/^Yes$/i) || {}).price, no: (by(/^No$/i) || {}).price })) added++;
          }
        }
      } catch (err) { fb.error(); }
    }
    return added;
  }

  // ── Pronet / LSports-style JSON ──
  // { Fixture: { StartDate, Sport: { Name }, Participants: [{ Name, Position }] }, Markets: [{ Id, Name, Bets: [{ Name, Line?, Price }] }] }
  const LS_1X2 = new Set([1]);
  const LS_TOTAL = new Set([2]);
  const LS_BTTS = new Set([17]);
  const LS_12 = new Set([52, 226]);
  function parseLsports(json, fb, now = Date.now()) {
    let added = 0;
    const found = [];
    const walk = (o, d) => {
      if (!o || typeof o !== 'object' || d > 8) return;
      if (Array.isArray(o)) { o.forEach((x) => walk(x, d + 1)); return; }
      const fx = o.Fixture || o.fixture;
      if (fx && (o.Markets || o.markets)) { found.push(o); return; }
      for (const v of Object.values(o)) if (v && typeof v === 'object') walk(v, d + 1);
    };
    walk(json, 0);
    for (const o of found) {
      try {
        const fx = o.Fixture || o.fixture;
        const parts = fx.Participants || fx.participants || [];
        const home = (parts.find((p) => String(p.Position) === '1') || parts[0] || {}).Name;
        const away = (parts.find((p) => String(p.Position) === '2') || parts[1] || {}).Name;
        const start = toUnix(fx.StartDate || fx.startDate);
        if (start && start * 1000 <= now) continue;
        const ev = fb.event(sportName((fx.Sport && fx.Sport.Name) || ''), home, away, start);
        for (const m of o.Markets || o.markets || []) {
          const id = Number(m.Id ?? m.id);
          const bets = (m.Bets || m.bets || []).filter((b) => num(b.Price ?? b.price) > 1);
          const price = (re) => { const b = bets.find((x) => re.test(clean(x.Name ?? x.name))); return b && (b.Price ?? b.price); };
          if (LS_1X2.has(id)) { if (fb.market(ev, '1x2', { 1: price(/^1$/), X: price(/^x$/i), 2: price(/^2$/) })) added++; }
          else if (LS_12.has(id)) { if (fb.market(ev, 'moneyline', { 1: price(/^1$/), 2: price(/^2$/) })) added++; }
          else if (LS_BTTS.has(id)) { if (fb.market(ev, 'btts', { yes: price(/^yes$/i), no: price(/^no$/i) })) added++; }
          else if (LS_TOTAL.has(id)) {
            const byLine = {};
            for (const b of bets) {
              const side = /^over$/i.test(clean(b.Name ?? b.name)) ? 'over' : /^under$/i.test(clean(b.Name ?? b.name)) ? 'under' : null;
              const line = num(String(b.Line ?? b.BaseLine ?? b.line ?? '').split(' ')[0]);
              if (side && Number.isFinite(line)) (byLine[line] ||= {})[side] = b.Price ?? b.price;
            }
            for (const [line, p] of Object.entries(byLine)) if (fb.market(ev, 'totals', p, Number(line))) added++;
          }
        }
      } catch (err) { fb.error(); }
    }
    return added;
  }

  // ── BetSolutions events (SignalR responses) ──
  // event: { Id, HomeTeamName, AwayTeamName, StartDate?, SportId?, EventMarkets: [{ M, A, Oc: [{ N, O }] }] }
  // marketNames: { [M]: name } from ClientGetMarketNames, when the hub sent it.
  function parseBetSolutions(events, fb, marketNames = {}, now = Date.now()) {
    let added = 0;
    for (const e of events) {
      try {
        const start = toUnix(e.StartDate ?? e.EventDate ?? e.D ?? e.StartTime);
        if (start && start * 1000 <= now) continue;
        const ev = fb.event(DIGITAIN_SPORT[e.SportId] || '', e.HomeTeamName, e.AwayTeamName, start);
        for (const m of e.EventMarkets || []) {
          const name = clean(marketNames[m.M] || m.N || m.Name || '').toLowerCase();
          const oc = (m.Oc || []).filter((o) => num(o.O) > 1);
          const by = (re) => { const o = oc.find((x) => re.test(clean(x.N).toLowerCase())); return o && o.O; };
          let line = null;
          try { const a = typeof m.A === 'string' ? JSON.parse(m.A) : m.A; line = a && a.h != null ? num(a.h) : null; } catch (x) { /* no line */ }
          if (/^(maç sonucu|match result|1x2|full time result|result)$/.test(name) && oc.length === 3) {
            if (fb.market(ev, '1x2', { 1: by(/^(1|ms 1)$/) || oc[0].O, X: by(/^(x|0|ms x)$/) || oc[1].O, 2: by(/^(2|ms 2)$/) || oc[2].O })) added++;
          } else if (/^(maç sonucu|match winner|winner|kazanan|12)$/.test(name) && oc.length === 2) {
            if (fb.market(ev, 'moneyline', { 1: oc[0].O, 2: oc[1].O })) added++;
          } else if (/^(toplam gol|alt\/üst|total|total goals|over\/under)$/.test(name) && line != null) {
            if (fb.market(ev, 'totals', { over: by(/üst|over/), under: by(/alt|under/) }, line)) added++;
          } else if (/^(karşılıklı gol|both teams to score)$/.test(name)) {
            if (fb.market(ev, 'btts', { yes: by(/^(var|yes)$/), no: by(/^(yok|no)$/) })) added++;
          }
        }
      } catch (err) { fb.error(); }
    }
    return added;
  }

  // ── 1xBet platform (LineFeed): games carry O1/O2 (teams), S (start, unix s), SI/SN (sport) and
  //    odds as { T: outcome type, C: decimal odds, P: line, G: group } in E, AE[].ME or GE[].E[][] ──
  const XBET_SPORTS = { 1: 'soccer', 2: 'ice-hockey', 3: 'basketball', 4: 'tennis', 56: 'mma' };
  function xbetOdds(g) {
    const out = [];
    const push = (o, grp) => { if (o && o.T != null && o.C != null) out.push({ T: Number(o.T), C: o.C, P: o.P, G: Number(o.G != null ? o.G : grp) }); };
    for (const o of g.E || []) Array.isArray(o) ? o.forEach((x) => push(x)) : push(o);
    for (const a of g.AE || []) for (const o of a.ME || []) push(o, a.G);
    for (const ge of g.GE || []) for (const row of ge.E || []) (Array.isArray(row) ? row : [row]).forEach((x) => push(x, ge.G));
    return out;
  }
  function xbetGames(json) {
    const out = [];
    const walk = (o, d) => {
      if (!o || typeof o !== 'object' || d > 6) return;
      if (Array.isArray(o)) { o.forEach((x) => walk(x, d + 1)); return; }
      if (typeof o.O1 === 'string' && typeof o.O2 === 'string') { out.push(o); return; }
      for (const k of ['Value', 'value', 'Data', 'data', 'items', 'games', 'G']) if (o[k] && typeof o[k] === 'object') walk(o[k], d + 1);
    };
    walk(json, 0);
    return out;
  }
  function parseXbet(json, fb, now = Date.now()) {
    let added = 0;
    for (const g of xbetGames(json)) {
      try {
        const st = toUnix(g.S);
        if (!st || st * 1000 <= now) continue; // pre-match only
        const sport = XBET_SPORTS[g.SI] || clean(g.SN || g.SE || '').toLowerCase().replace(/\s+/g, '-');
        const ev = fb.event(sport, g.O1E || g.O1, g.O2E || g.O2, st);
        if (!ev) continue;
        const odds = xbetOdds(g);
        const t = (type, line) => { const o = odds.find((x) => x.T === type && (line == null || Number(x.P) === line)); return o ? o.C : undefined; };
        if (fb.market(ev, '1x2', { 1: t(1), X: t(2), 2: t(3) })) added++;
        if (fb.market(ev, 'moneyline', { 1: t(401), 2: t(402) })) added++;
        if (fb.market(ev, 'btts', { yes: t(180), no: t(181) })) added++;
        const lines = new Set(odds.filter((x) => x.T === 9 && x.P != null).map((x) => Number(x.P)));
        for (const l of lines) if (fb.market(ev, 'totals', { over: t(9, l), under: t(10, l) }, l)) added++;
      } catch (err) { fb.error(); }
    }
    return added;
  }
  /** Game ids in a LineFeed list (for GetGameZip per match). */
  const xbetIds = (json) => xbetGames(json).map((g) => g.I || g.CI).filter((x) => x != null);

  // ── Betsson OBG (Bets10): widget replies hold data.events, data.markets and data.marketSelections ──
  function obgCollect(json, acc) {
    acc = acc || { events: new Map(), markets: new Map(), selections: [] };
    const walk = (o, d) => {
      if (!o || typeof o !== 'object' || d > 8) return;
      if (Array.isArray(o)) { o.forEach((x) => walk(x, d + 1)); return; }
      if (Array.isArray(o.events)) for (const e of o.events) if (e && e.id != null) acc.events.set(String(e.id), Object.assign(acc.events.get(String(e.id)) || {}, e));
      if (Array.isArray(o.markets)) for (const m of o.markets) if (m && m.id != null) acc.markets.set(String(m.id), m);
      if (Array.isArray(o.marketSelections)) acc.selections.push(...o.marketSelections.filter(Boolean));
      if (Array.isArray(o.selections)) acc.selections.push(...o.selections.filter((x) => x && x.marketId != null));
      for (const [k, v] of Object.entries(o)) if (v && typeof v === 'object' && !['events', 'markets', 'marketSelections', 'selections'].includes(k)) walk(v, d + 1);
    };
    walk(json, 0);
    return acc;
  }
  const OBG_SPORTS = { football: 'soccer', soccer: 'soccer', futbol: 'soccer', basketball: 'basketball', basketbol: 'basketball', tennis: 'tennis', tenis: 'tennis', 'ice-hockey': 'ice-hockey', 'ice hockey': 'ice-hockey', 'buz hokeyi': 'ice-hockey' };
  function obgTeams(e) {
    const ps = e.participants || e.competitors || [];
    if (ps.length >= 2) {
      const side = (p, s) => p.side === s || p.side === String(s) || p.isHome === (s === 1);
      const h = ps.find((p) => side(p, 1)) || ps[0];
      const a = ps.find((p) => side(p, 2)) || ps[1];
      return [h.label || h.name, a.label || a.name];
    }
    const lab = clean(e.label || e.name || e.eventName || '');
    const m = lab.split(/\s+(?:-|–|vs\.?|v)\s+/i);
    return m.length === 2 ? m : [null, null];
  }
  function parseObg(acc, fb, now = Date.now(), sportHint = '') {
    let added = 0;
    const byMarket = new Map();
    for (const s of acc.selections) {
      const k = String(s.marketId);
      if (!byMarket.has(k)) byMarket.set(k, new Map());
      byMarket.get(k).set(String(s.id != null ? s.id : (s.label || '') + '|' + byMarket.get(k).size), s);
    }
    for (const [mid, m] of acc.markets) {
      try {
        const e = acc.events.get(String(m.eventId));
        if (!e) continue;
        if (e.phase && !/pre/i.test(String(e.phase))) continue;
        if (e.isLive === true || e.live === true) continue;
        const st = toUnix(e.startDate || e.startTime || e.start);
        if (st && st * 1000 <= now) continue;
        const [home, away] = obgTeams(e);
        if (!home || !away) continue;
        const sport = OBG_SPORTS[clean(e.categoryName || e.sportName || e.category || '').toLowerCase()] || sportHint;
        const ev = fb.event(sport, home, away, st);
        if (!ev) continue;
        const sels = [...(byMarket.get(mid) || new Map()).values()].filter((s) => s.odds != null && s.status !== 'Suspended')
          .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
        const name = clean(m.marketFriendlyName || m.label || m.name || '').toLowerCase();
        const lab = (s) => clean(s.label || s.alternateLabel || s.name || '').toLowerCase();
        const find = (re) => { const s = sels.find((x) => re.test(lab(x))); return s ? s.odds : undefined; };
        if (/(half|yarı|team|takım|corner|korner|card|kart|period|quarter|set|handicap|asian|throw|offside|minute|dakika|method|exact|correct|double|çifte)/.test(name.replace(/both teams|iki takım/g, ''))) continue;
        if (/^(match result|full ?time result|1x2|match odds|maç sonucu|3 ?way)/.test(name) && sels.length === 3) {
          const h = home.toLowerCase(), a = away.toLowerCase();
          const draw = find(/^(x|draw|beraberlik|berabere)$/);
          const hm = find(new RegExp('^(1|' + h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')$')) || sels[0].odds;
          const aw = find(new RegExp('^(2|' + a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')$')) || sels[2].odds;
          if (fb.market(ev, '1x2', { 1: hm, X: draw != null ? draw : sels[1].odds, 2: aw })) added++;
        } else if (/^(match winner|winner|money ?line|kazanan|maç kazananı|match result)/.test(name) && sels.length === 2) {
          if (fb.market(ev, 'moneyline', { 1: sels[0].odds, 2: sels[1].odds })) added++;
        } else if (/^(total goals|goals over\/under|over\/under|total points|total games|toplam gol|alt\/üst|total)/.test(name)) {
          const lines = new Map();
          for (const s of sels) {
            const mm = lab(s).match(/^(over|under|üst|alt)\s*([\d.,]+)/);
            const line = mm ? num(mm[2]) : num(m.lineValue != null ? m.lineValue : m.line);
            const side = mm ? mm[1] : (/over|üst/.test(lab(s)) ? 'over' : /under|alt/.test(lab(s)) ? 'under' : null);
            if (!side || !Number.isFinite(line)) continue;
            const o = lines.get(line) || {};
            o[/over|üst/.test(side) ? 'over' : 'under'] = s.odds;
            lines.set(line, o);
          }
          for (const [l, p] of lines) if (fb.market(ev, 'totals', p, l)) added++;
        } else if (/^(both teams to score|karşılıklı gol|iki takım da gol atar)/.test(name)) {
          if (fb.market(ev, 'btts', { yes: find(/^(yes|evet|var)$/), no: find(/^(no|hayır|yok)$/) })) added++;
        }
      } catch (err) { fb.error(); }
    }
    return added;
  }
  /** Event ids from an OBG reply, and which of them have no markets yet. */
  function obgMissing(acc) {
    const has = new Set([...acc.markets.values()].map((m) => String(m.eventId)));
    return [...acc.events.keys()].filter((id) => !has.has(id));
  }

  /** The server's origin from whatever was typed: adds https://, drops paths and spaces. '' when unusable. */
  function serverOrigin(input) {
    let t = String(input || '').trim().replace(/\s+/g, '');
    if (!t) return '';
    if (!/^https?:\/\//i.test(t)) t = 'https://' + t;
    try {
      const u = new URL(t);
      if (!/\./.test(u.hostname) && u.hostname !== 'localhost') return '';
      return u.origin;
    } catch (e) { return ''; }
  }

  /** A plain-words reason for a failed upload or connection test. */
  function uploadErrorText(err, origin) {
    const m = String((err && err.message) || err || '');
    const host = (() => { try { return new URL(origin).host; } catch (e) { return origin || 'the server'; } })();
    const status = Number((m.match(/^HTTP (\d{3})/) || [])[1]);
    if (status === 401) return 'Wrong upload key. Copy it again from Settings in the app, then tap Cloud setup.';
    if (status === 413) return 'Too much data for one upload. Tap Stop, then Scan this page on fewer pages.';
    if (status === 404) return `${host} answered but is not the Arb Finder. Check the address in Cloud setup.`;
    if (status === 503) return 'The server has no APP_PASSWORD set. Add it in the Render environment.';
    if (status >= 500) return `The server failed (HTTP ${status}). Open the app's Sources screen and try again.`;
    if (status) return `The server refused the upload (HTTP ${status}).`;
    if (/timeout/i.test(m)) return `${host} did not answer in time. A sleeping Render server takes about a minute to wake: open the app, wait for it to load, then try again.`;
    return `Could not reach ${host}. Check the address in Cloud setup. On iPhone, also allow Userscripts on all websites (Settings → Apps → Safari → Extensions → Userscripts).`;
  }

  const PURE = { serverOrigin, uploadErrorText, brandFor, platformHostFor, toUnix, FeedBuilder, parseStakeRows, decodeDigitain, parseDigitain, digitainIds, parseBetby, parseSwarm, parseLsports, parseBetSolutions, parseXbet, xbetIds, obgCollect, parseObg, obgMissing };
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    if (typeof module !== 'undefined') module.exports = PURE;
    return;
  }

  // ───────────────────────── where are we? ─────────────────────────
  // The local tool (local-tool/run.py) sets window.__SOUP_SITE__ = { brand, platform } before loading this
  // script, so a mirror whose name isn't in BRANDS still works, and the panel is not drawn.
  const HEADLESS = (typeof window.__SOUP_SITE__ === 'object' && window.__SOUP_SITE__) || null;
  let here = HEADLESS ? { brand: String(HEADLESS.brand), platform: String(HEADLESS.platform), iframe: window.top !== window.self } : brandFor(location.hostname);
  if (!here) {
    const plat = platformHostFor(location.hostname);
    if (!plat) return; // not a supported site: do nothing at all
    let parent = null;
    try { parent = brandFor(new URL(document.referrer).hostname); } catch (e) { /* no referrer */ }
    here = { brand: parent ? parent.brand : plat, platform: plat, iframe: true };
  }
  // In a brand page whose sportsbook lives in an iframe, the iframe's own copy does the work.
  const IFRAME_PLATFORMS = { digitain: true, betsolutions: true };
  if (!here.iframe && IFRAME_PLATFORMS[here.platform] && document.querySelector('iframe[src*="dtnhc"],iframe[src*="cnsprt"],iframe[src*="sports.dumanbet"]')) {
    // keep the button on the parent too, but tell the user where the odds are read
    here.parentOnly = true;
  }
  if (window.top !== window.self && !here.iframe) return; // ads and other frames on a brand page

  const ID = 'soup-' + here.platform;
  if (!HEADLESS && document.getElementById(ID + '-btn')) return;

  // Bets10 (OBG): its odds API needs the x-sb-* headers the page sends. Remember them from the
  // page's own requests from now on (the local tool hands them over in __SOUP_OBG_HEADERS__).
  const obgHeaders = Object.assign({}, (typeof window.__SOUP_OBG_HEADERS__ === 'object' && window.__SOUP_OBG_HEADERS__) || {});
  if (here.platform === 'obg' && !window.__soupObgHooked) {
    window.__soupObgHooked = true;
    const keep = (k, v) => { if (/^(x-sb-|brandid|marketcode|x-obg-|accept-language)/i.test(k)) obgHeaders[k.toLowerCase()] = v; };
    try {
      const xo = XMLHttpRequest.prototype.open;
      const xs = XMLHttpRequest.prototype.setRequestHeader;
      XMLHttpRequest.prototype.open = function (m, u) { this.__soupSb = /\/api\/sb\//.test(String(u)); return xo.apply(this, arguments); };
      XMLHttpRequest.prototype.setRequestHeader = function (k, v) { if (this.__soupSb) keep(k, v); return xs.apply(this, arguments); };
      const f0 = window.fetch;
      window.fetch = function (input, init) {
        try {
          const u = typeof input === 'string' ? input : (input && input.url) || '';
          if (/\/api\/sb\//.test(u)) {
            const h = (init && init.headers) || (input && input.headers);
            if (h && typeof h.forEach === 'function') h.forEach((v, k) => keep(k, v));
            else if (h) for (const [k, v] of Object.entries(h)) keep(k, v);
          }
        } catch (e) { /* ignore */ }
        return f0.apply(this, arguments);
      };
    } catch (e) { /* page blocks patching */ }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rnd = (a, b) => a + Math.random() * (b - a);
  const txt = (el) => (el ? clean(el.textContent) : '');

  // ───────────────────────── settings (shared by all sites) ─────────────────────────
  const CFG_KEY = 'soup_cfg_v1';
  const FEED_KEY = 'soup_feed_' + here.brand;
  const CRAWL_KEY = 'soup_crawl_v1';
  const CFG_DEFAULT = { url: '', key: '', auto: false, intervalMin: 15 };
  const gmGet = (typeof GM !== 'undefined' && GM && GM.getValue) ? (k) => GM.getValue(k, '')
    : (typeof GM_getValue === 'function') ? (k) => Promise.resolve(GM_getValue(k, '')) : null;
  const gmSet = (typeof GM !== 'undefined' && GM && GM.setValue) ? (k, v) => GM.setValue(k, v)
    : (typeof GM_setValue === 'function') ? (k, v) => Promise.resolve(GM_setValue(k, v)) : null;
  async function getJson(k, dflt) {
    try {
      const raw = gmGet ? await gmGet(k) : localStorage.getItem(k);
      return raw ? JSON.parse(raw) : dflt;
    } catch (e) { return dflt; }
  }
  async function setJson(k, v) {
    const s = JSON.stringify(v);
    if (gmSet) return gmSet(k, s);
    try { localStorage.setItem(k, s); } catch (e) { /* full */ }
  }
  const loadCfg = async () => Object.assign({}, CFG_DEFAULT, await getJson(CFG_KEY, {}));
  // per brand: { events: { key: event with seenAt }, status: { at, events, markets, errors, msg } }
  const loadFeed = async () => Object.assign({ events: {}, status: null, lastScan: 0 }, await getJson(FEED_KEY, {}));
  const crawl = {
    load() { try { return JSON.parse(localStorage.getItem(CRAWL_KEY)) || null; } catch (e) { return null; } },
    save(c) { try { if (c) localStorage.setItem(CRAWL_KEY, JSON.stringify(c)); else localStorage.removeItem(CRAWL_KEY); } catch (e) { /* ignore */ } },
  };

  // ───────────────────────── network helpers ─────────────────────────
  const gmx = (typeof GM_xmlhttpRequest === 'function') ? GM_xmlhttpRequest
    : (typeof GM !== 'undefined' && GM && GM.xmlHttpRequest) ? GM.xmlHttpRequest : null;
  function request(method, url, { body, headers, binary, timeout = 20000, viaPage = false } = {}) {
    if (gmx && !viaPage) {
      return new Promise((resolve, reject) => {
        const opts = {
          method, url, headers: headers || {}, timeout,
          onload: (r) => (r.status >= 200 && r.status < 300 ? resolve(binary ? new Uint8Array(r.response) : r.responseText) : reject(new Error('HTTP ' + r.status))),
          onerror: () => reject(new Error('network error')),
          ontimeout: () => reject(new Error('timeout')),
        };
        if (body !== undefined) opts.data = body;
        if (binary) opts.responseType = 'arraybuffer';
        gmx(opts);
      });
    }
    // Page fetch: same-origin site APIs send cookies; the Arb Finder upload routes allow CORS without them.
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), timeout) : null;
    return fetch(url, { method, body, headers, credentials: viaPage ? 'omit' : 'include', mode: 'cors', signal: ctl ? ctl.signal : undefined })
      .then(async (r) => {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return binary ? new Uint8Array(await r.arrayBuffer()) : r.text();
      })
      .catch((e) => { throw (e && e.name === 'AbortError') ? new Error('timeout') : (/^HTTP /.test(e.message) ? e : new Error('network error')); })
      .finally(() => { if (timer) clearTimeout(timer); });
  }

  /** Calls the Arb Finder. Tries the userscript manager first, then a plain page request,
   *  because Safari's Userscripts app can only reach hosts the extension is allowed on. */
  async function arbRequest(method, origin, path, key, body) {
    const opts = { body, headers: Object.assign({ 'X-Upload-Key': key }, body ? { 'Content-Type': 'application/json' } : {}), timeout: 90000 };
    try {
      return await request(method, origin + path, opts);
    } catch (e) {
      if (!gmx || e.message !== 'network error') throw e;
      return request(method, origin + path, Object.assign({}, opts, { viaPage: true }));
    }
  }
  const getJsonUrl = async (url) => JSON.parse(await request('GET', url));
  /** URLs this page (or iframe) already requested, newest last. */
  const seenUrls = (re) => {
    try { return performance.getEntriesByType('resource').map((e) => e.name).filter((u) => re.test(u)); } catch (e) { return []; }
  };

  // ───────────────────────── readers ─────────────────────────
  async function scrollPage(collect) {
    let still = 0;
    window.scrollTo(0, 0);
    await sleep(300);
    for (let i = 0; i < 30; i++) {
      collect();
      const before = window.scrollY;
      window.scrollBy(0, Math.round(window.innerHeight * 0.8));
      await sleep(500);
      if (Math.abs(window.scrollY - before) < 4) { if (++still >= 2) break; } else still = 0;
    }
    collect();
    window.scrollTo(0, 0);
  }

  // Stake: fixture rows in the DOM.
  function stakeRows() {
    const rows = [];
    const seen = new Set();
    const links = [...document.querySelectorAll('a[href*="/sports/"]')].filter((a) => /\/\d{13}-[^/]+\/?$/.test(a.getAttribute('href') || ''));
    for (const a of links) {
      const href = a.getAttribute('href').replace(/\/$/, '');
      if (seen.has(href)) continue;
      // climb to the smallest box holding this fixture's outcome buttons and no other fixture
      let box = a.parentElement;
      let outcomes = [];
      for (let i = 0; i < 8 && box; i++, box = box.parentElement) {
        const others = [...box.querySelectorAll('a[href*="/sports/"]')].map((x) => (x.getAttribute('href') || '').replace(/\/$/, '')).filter((h) => /\/\d{13}-/.test(h) && !h.endsWith('/sgm'));
        if (others.some((h) => h !== href)) break;
        const tagged = box.querySelectorAll('[data-testid="fixture-outcome"]');
        const btns = tagged.length ? tagged : box.querySelectorAll('button');
        outcomes = [...btns].filter((b) => /\d/.test(txt(b)) && !/live|stats|stream|multi/i.test(b.getAttribute('aria-label') || ''));
        if (outcomes.length >= 2) break;
      }
      if (!box || outcomes.length < 2) continue;
      seen.add(href);
      const teams = [...box.querySelectorAll('a[href]')].filter((x) => (x.getAttribute('href') || '').replace(/\/$/, '') === href).map(txt).filter((t) => t && !t.includes(' - '));
      const title = [...box.querySelectorAll('a[href]')].map(txt).find((t) => t.includes(' - ')) || '';
      // market label: a short text block that is not inside a button and not a team name
      let label = '';
      box.querySelectorAll('div, span').forEach((el) => {
        if (label || el.closest('button') || el.children.length) return;
        const t = txt(el);
        if (/^(1x2|winner.*|total.*|asian total|both teams to score|match result)$/i.test(t)) label = t;
      });
      const outs = outcomes.map((b) => {
        const orig = b.querySelector('[data-testid="multi-bet-original-odds"]'); // boosted button: keep the normal odds
        const nameEl = b.querySelector('[data-testid="outcome-button-name"]');
        const parts = [...b.querySelectorAll('span, div')].filter((x) => !x.children.length).map(txt).filter(Boolean);
        const oddsText = orig ? txt(orig) : [...parts].reverse().find((t) => /^\d+([.,]\d+)?$/.test(t)) || '';
        return { name: nameEl ? txt(nameEl) : (b.getAttribute('aria-label') || parts[0] || ''), odds: oddsText };
      });
      rows.push({ href, teams: teams.length >= 2 ? [...new Set(teams)].slice(0, 2) : null, title, label, outcomes: outs });
    }
    return rows;
  }

  async function stakeSetMarket(name) {
    // the "Market" dropdown next to "Display"; returns true when the option was clicked
    const openers = [...document.querySelectorAll('button')].filter((b) => /open dropdown/i.test(b.getAttribute('aria-label') || b.title || txt(b)) || /^(winner|total|both teams to score|handicap|1up\/2up)$/i.test(txt(b)));
    const opener = openers.find((b) => /^(winner|total|both teams to score|handicap|1up\/2up)$/i.test(txt(b)));
    if (!opener) return false;
    if (txt(opener).toLowerCase() === name.toLowerCase()) return true;
    opener.click();
    await sleep(500);
    const opt = [...document.querySelectorAll('button, [role="option"], li')].find((b) => txt(b).toLowerCase() === name.toLowerCase() && b !== opener);
    if (!opt) { opener.click(); return false; }
    opt.click();
    await sleep(1800);
    return true;
  }

  const READERS = {
    async stake(fb, log) {
      const collect = () => parseStakeRows(stakeRows(), fb);
      await scrollPage(collect);
      const sport = (location.pathname.match(/\/sports\/([a-z0-9-]+)/) || [])[1] || '';
      const extra = sport === 'soccer' ? ['Total', 'Both Teams to Score'] : ['Total'];
      for (const m of extra) {
        if (await stakeSetMarket(m)) { await scrollPage(collect); log(m + ' read'); }
      }
      await stakeSetMarket('Winner');
    },

    async digitain(fb, log) {
      const urls = seenUrls(/\/(common|prematch|sportsbook)\/[^?]*(getevent|eventslist|events)/i);
      if (!urls.length) { log('No Digitain odds requests seen yet. Open a league or match list first.'); return; }
      const ids = new Set();
      const tmpl = urls.find((u) => /getevent\?/i.test(u));
      for (const u of [...new Set(urls)].slice(-25)) {
        try {
          const j = decodeDigitain(await request('GET', u, { binary: true }));
          if (!j) { fb.error(); continue; }
          parseDigitain(j, fb);
          digitainIds(j).forEach((id) => ids.add(id));
        } catch (e) { fb.error(); }
      }
      // fetch every listed match the same way the page does (pre-match only, capped)
      const base = tmpl || urls[0].replace(/\/(common|prematch)\/.*$/, '/$1/getevent?eventId=0&isLive=false&langId=2');
      let n = 0;
      for (const id of [...ids].slice(0, 150)) {
        const u = base.replace(/eventId=\d+/, 'eventId=' + id).replace(/isLive=true/, 'isLive=false');
        try {
          const j = decodeDigitain(await request('GET', u, { binary: true }));
          if (j) { parseDigitain(j, fb); n++; } else fb.error();
        } catch (e) { fb.error(); }
        await sleep(rnd(150, 350));
      }
      log(`Digitain: ${urls.length} list requests, ${n} matches fetched`);
    },

    async betby(fb, log) {
      const urls = [...new Set(seenUrls(/sptpub\.com\/api\/v\d+\/prematch\//i))].filter((u) => !/\/descriptions?\//.test(u));
      if (!urls.length) { log('No Betby prematch requests seen yet. Open a sport page first.'); return; }
      for (const u of urls.slice(-30)) {
        try { parseBetby(await getJsonUrl(u), fb); } catch (e) { fb.error(); }
      }
      log(`Betby: ${urls.length} feed requests read`);
    },

    async pronet(fb, log) {
      const urls = [...new Set(seenUrls(/\/\/sb\.[^/]+\/v1\//i))].filter((u) => !/live/i.test(u));
      if (!urls.length) { log('No Pronet sb.<domain>/v1 requests seen yet. Open a league first.'); return; }
      for (const u of urls.slice(-30)) {
        try { parseLsports(await getJsonUrl(u), fb); } catch (e) { fb.error(); }
      }
      log(`Pronet: ${urls.length} requests read`);
    },

    async betconstruct(fb, log) {
      // The site's config names its swarm server and site id. Look in the page's requests and scripts.
      let swarm = null;
      let site = null;
      const scan = (s) => {
        if (!swarm) { const m = s.match(/wss:\/\/[a-z0-9.-]*swarm[a-z0-9.-]*\/?[a-z0-9/_-]*/i); if (m) swarm = m[0]; }
        if (!site) { const m = s.match(/"?(site_?id|siteId|partner_?id)"?\s*[:=]\s*"?(\d{1,8})/i); if (m) site = Number(m[2]); }
      };
      for (const u of seenUrls(/conf(ig)?[^/]*\.json|\/config\b/i).slice(0, 6)) {
        try { scan(await request('GET', u)); } catch (e) { /* next */ }
      }
      document.querySelectorAll('script:not([src])').forEach((s) => scan(s.textContent || ''));
      if (!swarm || !site) { log('BetConstruct: swarm address or site id not found. Use Debug and send the result.'); fb.error(); return; }
      const ws = new WebSocket(swarm);
      const pending = new Map();
      let rid = 0;
      const send = (command, params) => new Promise((resolve, reject) => {
        const id = 'r' + (++rid);
        pending.set(id, resolve);
        ws.send(JSON.stringify({ command, params, rid: id }));
        setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error('swarm timeout')); } }, 20000);
      });
      ws.onmessage = (m) => {
        try { const j = JSON.parse(m.data); const r = pending.get(j.rid); if (r) { pending.delete(j.rid); r(j); } } catch (e) { /* not json */ }
      };
      await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('swarm connection failed')); });
      try {
        await send('request_session', { site_id: site, language: 'eng' });
        const res = await send('get', {
          source: 'betting',
          what: {
            sport: ['id', 'name', 'alias'], region: ['id'], competition: ['id', 'name'],
            game: ['id', 'team1_name', 'team2_name', 'start_ts', 'type'],
            market: ['id', 'type', 'market_type', 'base', 'name'],
            event: ['id', 'price', 'type', 'type_1', 'name', 'base'],
          },
          where: {
            sport: { alias: { '@in': ['Soccer', 'Basketball', 'Tennis', 'MMA', 'IceHockey'] } },
            game: { type: { '@in': [0, 2] }, start_ts: { '@lt': Math.round(Date.now() / 1000) + 3 * 86400 } },
            market: { market_type: { '@in': ['P1XP2', 'P1P2', 'OverUnder', 'BothTeamsToScore'] } },
          },
        });
        parseSwarm((res && res.data && res.data.data) || (res && res.data), fb);
        log('BetConstruct: swarm read');
      } finally { try { ws.close(); } catch (e) { /* closed */ } }
    },

    async betsolutions(fb, log) {
      const base = location.origin;
      const cd = encodeURIComponent(JSON.stringify([{ name: 'clienthub' }]));
      const neg = JSON.parse(await request('GET', `${base}/signalr/negotiate?clientProtocol=2.1&connectionData=${cd}`));
      const tok = encodeURIComponent(neg.ConnectionToken);
      const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/signalr/connect?transport=webSockets&clientProtocol=2.1&connectionToken=${tok}&connectionData=${cd}&tid=1`);
      const frames = [];
      ws.onmessage = (e) => frames.push(e.data);
      await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('hub connection failed')); });
      await request('GET', `${base}/signalr/start?clientProtocol=2.1&connectionToken=${tok}&connectionData=${cd}`);
      let i = 1;
      const call = (m, a) => ws.send(JSON.stringify({ H: 'clienthub', M: m, A: [JSON.stringify(a)], I: i++ }));
      const responses = () => frames.flatMap((f) => { try { return (JSON.parse(f).M || []).filter((x) => x.M === 'Response').map((x) => x.A && x.A[1]); } catch (e) { return []; } });
      try {
        call('ClientGetMarketNames', { LanguageId: '2' });
        call('getSports', { gamblerToken: '', languageId: 2 });
        await sleep(3500);
        const names = {};
        const leagues = [];
        for (const d of responses()) {
          if (d && !Array.isArray(d) && typeof d === 'object') for (const [k, v] of Object.entries(d)) if (typeof v === 'string') names[k] = v;
          if (Array.isArray(d)) for (const x of d) if (x && x.Id != null && typeof x.Name === 'string' && !x.Regions && x.HomeTeamName == null) names[x.Id] = x.Name;
          if (Array.isArray(d)) for (const sp of d) if (sp && sp.Regions && [1, 2, 3].includes(sp.Id)) for (const rg of sp.Regions) for (const lg of rg.Leagues || []) leagues.push(lg.Id);
        }
        for (const id of leagues.slice(0, 80)) { call('getEvents', { leagueId: id, languageId: 2 }); await sleep(rnd(200, 400)); }
        await sleep(3000);
        const events = new Map();
        for (const d of responses()) for (const e of (Array.isArray(d) ? d : [d])) if (e && e.HomeTeamName != null && e.Id) events.set(e.Id, e);
        const missing = [...events.values()].filter((e) => !(e.EventMarkets || []).length).slice(0, 200);
        for (const e of missing) { call('GetEventMarkets', { eventId: e.Id, leagueId: e.LeagueId, languageId: 2 }); await sleep(rnd(150, 300)); }
        if (missing.length) await sleep(4000);
        for (const d of responses()) for (const e of (Array.isArray(d) ? d : [d])) if (e && e.HomeTeamName != null && e.Id && (e.EventMarkets || []).length) events.set(e.Id, e);
        parseBetSolutions([...events.values()], fb, names);
        log(`BetSolutions: ${leagues.length} leagues, ${events.size} matches`);
      } finally { try { ws.close(); } catch (e) { /* closed */ } }
    },

    async obg(fb, log) {
      const urls = [...new Set(seenUrls(/\/api\/sb\/v\d+\/widgets\//i))].filter((u) => !/live|scoreboard|banner|promotion/i.test(u));
      if (!urls.length) { log('No Bets10 odds requests seen yet. Open a league page first.'); return; }
      if (!Object.keys(obgHeaders).length) log('Bets10: no x-sb headers seen yet, trying without them');
      const get = async (u) => {
        const r = await fetch(u, { headers: Object.assign({ accept: 'application/json' }, obgHeaders), credentials: 'include' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      };
      const acc = obgCollect({});
      let bad = 0;
      for (const u of urls.slice(-40)) {
        try { obgCollect(await get(u), acc); } catch (e) { bad++; fb.error(); }
        await sleep(rnd(120, 300));
      }
      // events listed without odds: ask for their main markets the way the match page does
      const origin = location.origin;
      let n = 0;
      for (const id of obgMissing(acc).slice(0, 80)) {
        try {
          const schema = await get(`${origin}/api/sb/v1/widgets/event/v2?eventId=${encodeURIComponent(id)}&subTabs=133`);
          const sums = (schema && schema.data && schema.data.accordionSummaries) || {};
          const ids = [];
          for (const [tmpl, sm] of Object.entries(sums)) {
            const lab = String(sm.label || tmpl).toLowerCase();
            if (/(half|yarı|corner|korner|card|kart|team total|takım|player|oyuncu|minute|dakika|handicap)/.test(lab.replace(/both teams|iki takım/g, ''))) continue;
            if (/(match result|maç sonucu|1x2|winner|kazanan|total|toplam|alt\/üst|over\/under|both teams|karşılıklı)/.test(lab)) ids.push(...(sm.marketIds || []));
          }
          obgCollect(schema, acc);
          for (let i = 0; i < ids.length; i += 40) {
            obgCollect(await get(`${origin}/api/sb/v1/widgets/event-market/v1?includescoreboards=false&marketids=${ids.slice(i, i + 40).join(',')}`), acc);
          }
          n++;
        } catch (e) { fb.error(); }
        await sleep(rnd(150, 350));
      }
      const hint = OBG_SPORTS[(location.pathname.match(/sportsbook\/([a-z-]+)/) || [])[1] || ''] || '';
      const added = parseObg(acc, fb, Date.now(), hint);
      log(`Bets10: ${urls.length} requests (${bad} refused), ${acc.events.size} events, ${n} matches opened, ${added} markets`);
    },

    async xbet(fb, log) {
      const seen = [...new Set(seenUrls(/(LineFeed|line-feed|main-line-feed)\//i))].filter((u) => !/live/i.test(u));
      const pick = (k) => { for (const u of seen) { try { const v = new URL(u).searchParams.get(k); if (v) return v; } catch (e) { /* bad */ } } return null; };
      const partner = pick('partner'), country = pick('country'), gr = pick('gr');
      const prefix = (() => { const u = seen.find((x) => /\/LineFeed\//.test(x)); return u ? u.slice(0, u.indexOf('/LineFeed/') + 10) : location.origin + '/service-api/LineFeed/'; })();
      const extra = (partner ? '&partner=' + partner : '') + (country ? '&country=' + country : '') + (gr ? '&gr=' + gr : '');
      const ids = new Set();
      let read = 0, bad = 0;
      const take = async (u) => { try { const j = await getJsonUrl(u); parseXbet(j, fb); xbetIds(j).forEach((i) => ids.add(i)); read++; } catch (e) { bad++; fb.error(); } };
      for (const sp of [1, 3, 4, 2]) {
        await take(`${prefix}Get1x2_VZip?sports=${sp}&count=1000&lng=en&mode=4&getEmpty=true${extra}`);
        await sleep(rnd(300, 600));
      }
      for (const u of seen.slice(-20)) { await take(u); await sleep(rnd(150, 300)); }
      // per match for totals and BTTS (the lists usually carry 1X2 only)
      let n = 0;
      for (const id of [...ids].slice(0, 120)) {
        await take(`${prefix}GetGameZip?id=${id}&lng=en&isSubGames=true&GroupEvents=true&countevents=250&grMode=4&marketType=1${extra}`);
        n++;
        await sleep(rnd(150, 350));
      }
      log(`1xBet platform: ${read} replies (${bad} failed), ${n} matches opened` + (partner ? '' : ', no partner id seen'));
    },

    async eris(fb, log) {
      log('Eris Gaming: no reader yet. Tap Debug on a league page and send the copied text.');
      fb.error();
    },
  };

  // Sport/league pages to walk for "Scan all sports" (DOM readers only need them; API readers
  // fetch every league themselves, so one page is enough there).
  function crawlTargets() {
    const urls = new Set();
    const add = (h) => { try { const u = new URL(h, location.href); if (u.origin === location.origin) urls.add(u.href.replace(/#.*$/, '')); } catch (e) { /* bad */ } };
    if (here.platform === 'stake') {
      const base = location.origin + (location.pathname.match(/^(.*?\/sports)(\/|$)/) || [, '/sports'])[1];
      ['soccer', 'basketball', 'tennis', 'mma', 'ice-hockey'].forEach((s) => add(base + '/' + s));
      document.querySelectorAll('a[href]').forEach((a) => {
        const h = a.getAttribute('href') || '';
        if (/\/sports\/(soccer|basketball|tennis|mma|ice-hockey)\/[a-z0-9-]+\/?$/.test(h) && !/outrights|live|all$/.test(h)) add(h);
      });
    } else if (here.platform === 'betby') {
      document.querySelectorAll('a[href]').forEach((a) => { const h = a.getAttribute('href') || ''; if (/\/(soccer-1|basketball-2|tennis-5|mma-117|ice-hockey-4)(\/|$)/.test(h)) add(h); });
    } else if (here.platform === 'obg') {
      const base = location.origin + ((location.pathname.match(/^(\/[a-z]{2})?\/sportsbook/) || ['/en/sportsbook'])[0]);
      ['football', 'basketball', 'tennis', 'ice-hockey'].forEach((s) => add(base + '/' + s));
      document.querySelectorAll('a[href]').forEach((a) => { const h = a.getAttribute('href') || ''; if (/\/sportsbook\/(football|basketball|tennis|ice-hockey)\/[a-z0-9-]+(\/[a-z0-9-]+)?\/?(\?|$)/.test(h) && !/live/i.test(h)) add(h.replace(/\?.*$/, '')); });
    } else if (here.platform === 'digitain' || here.platform === 'pronet') {
      document.querySelectorAll('a[href]').forEach((a) => { const h = a.getAttribute('href') || ''; if (/(sport=\d+|\/sport\/|\/prematch\/)/i.test(h) && !/live/i.test(h)) add(h); });
    }
    urls.add(location.href.replace(/#.*$/, ''));
    return [...urls].slice(0, 60);
  }
  const NEEDS_WALK = { stake: true, betby: true, digitain: true, pronet: true, obg: true };

  // ───────────────────────── scan, store, upload ─────────────────────────
  let busy = false;
  const logLines = [];
  const log = (s) => { logLines.push(new Date().toLocaleTimeString() + ' ' + s); if (logLines.length > 30) logLines.shift(); if (!HEADLESS) renderStatus(); };

  async function scanHere() {
    const fb = FeedBuilder();
    const t0 = Date.now();
    try { await READERS[here.platform](fb, log); } catch (e) { fb.error(); log('Error: ' + e.message); }
    const found = fb.list();
    const feed = await loadFeed();
    const now = Date.now();
    for (const ev of found) {
      const k = [ev.sport, ev.home.toLowerCase(), ev.away.toLowerCase(), ev.startTime || ''].join('|');
      const old = feed.events[k];
      const markets = {};
      for (const m of (old ? old.markets : [])) markets[m.type + '|' + (m.line ?? '')] = m;
      for (const m of ev.markets) markets[m.type + '|' + (m.line ?? '')] = m;
      feed.events[k] = Object.assign({}, ev, { markets: Object.values(markets), seenAt: now });
    }
    // keep upcoming events seen in the last 45 minutes
    for (const [k, ev] of Object.entries(feed.events)) {
      if (now - ev.seenAt > 45 * 60000 || (ev.startTime && ev.startTime * 1000 < now)) delete feed.events[k];
    }
    feed.lastScan = now;
    feed.lastErrors = fb.errors;
    await setJson(FEED_KEY, feed);
    log(`Read ${found.length} events (${found.reduce((s, e) => s + e.markets.length, 0)} markets) in ${Math.round((Date.now() - t0) / 1000)} s` + (fb.errors ? `, ${fb.errors} parse errors` : ''));
    return found.length;
  }

  async function upload() {
    const cfg = await loadCfg();
    const feed = await loadFeed();
    const origin = serverOrigin(cfg.url);
    if (!origin || !cfg.key) { log('Cloud not set up: tap Cloud setup'); return; }
    const events = Object.values(feed.events).map(({ seenAt, ...e }) => e);
    if (!events.length) { log('Nothing to upload yet'); return; }
    const body = JSON.stringify({ book: here.brand, scrapedAt: feed.lastScan || Date.now(), events });
    try {
      const res = JSON.parse(await arbRequest('POST', origin, '/api/feed/upload', cfg.key, body));
      feed.status = { at: Date.now(), events: res.events, markets: res.markets, errors: feed.lastErrors || 0, msg: 'Uploaded' };
      log(`Uploaded ${res.events} events, ${res.markets} markets as "${here.brand}"`);
    } catch (e) {
      const why = uploadErrorText(e, origin);
      feed.status = { at: Date.now(), events: 0, markets: 0, errors: feed.lastErrors || 0, msg: 'Upload failed: ' + why };
      log('Upload failed: ' + why);
    }
    await setJson(FEED_KEY, feed);
    renderStatus();
  }

  async function scanAndUpload() {
    if (busy) return;
    busy = true;
    try { await scanHere(); await upload(); } finally { busy = false; renderStatus(); }
  }

  async function startCrawl() {
    if (!NEEDS_WALK[here.platform]) { await scanAndUpload(); return; }
    const queue = crawlTargets();
    crawl.save({ active: true, startedAt: Date.now(), queue, total: queue.length });
    crawlStep();
  }
  async function crawlStep() {
    const c = crawl.load();
    if (!c || !c.active) return;
    if (Date.now() - c.startedAt > 30 * 60000) { crawl.save(null); return; } // stuck
    const next = c.queue[0];
    if (next && next.replace(/\/$/, '') !== location.href.replace(/#.*$/, '').replace(/\/$/, '')) { location.href = next; return; }
    log(`Scanning page ${c.total - c.queue.length + 1} of ${c.total}`);
    await sleep(rnd(1500, 3000));
    busy = true;
    try { await scanHere(); } finally { busy = false; }
    const c2 = crawl.load();
    if (!c2 || !c2.active) return;
    c2.queue.shift();
    // on a Stake sport page, add its country pages to the walk
    const sp = here.platform === 'stake' && location.pathname.match(/\/sports\/(soccer|basketball|tennis|mma|ice-hockey)\/?$/);
    if (sp) {
      document.querySelectorAll('a[href]').forEach((a) => {
        const h = a.getAttribute('href') || '';
        if (c2.queue.length + (c2.total - c2.queue.length) >= 60) return;
        if (new RegExp('^/sports/' + sp[1] + '/[a-z0-9-]+/?$').test(h) && !/\/(outrights|live-upcoming|all)\/?$/.test(h)) {
          const u = location.origin + h.replace(/\/$/, '');
          if (!c2.queue.includes(u)) { c2.queue.push(u); c2.total++; }
        }
      });
    }
    if (c2.queue.length) {
      crawl.save(c2);
      await sleep(rnd(1500, 3000));
      location.href = c2.queue[0];
    } else {
      crawl.save(null);
      await upload();
      const cfg = await loadCfg();
      cfg.nextRun = Date.now() + (cfg.intervalMin || 15) * 60000;
      await setJson(CFG_KEY, cfg);
    }
  }

  async function autoTick() {
    const cfg = await loadCfg();
    if (!cfg.auto || !cfg.url || !cfg.key || busy) return;
    if (crawl.load()) return;
    if (Date.now() >= (cfg.nextRun || 0)) {
      cfg.nextRun = Date.now() + (cfg.intervalMin || 15) * 60000;
      await setJson(CFG_KEY, cfg);
      startCrawl();
    }
  }

  // ───────────────────────── local tool hook ─────────────────────────
  if (HEADLESS) {
    window.__soup = {
      brand: here.brand,
      platform: here.platform,
      needsWalk: !!NEEDS_WALK[here.platform],
      targets: () => crawlTargets(),
      log: logLines,
      obgHeaders: () => Object.assign({}, obgHeaders),
      async scan() {
        const fb = FeedBuilder();
        try { await READERS[here.platform](fb, log); } catch (e) { fb.error(); log('Error: ' + e.message); }
        return { events: fb.list(), errors: fb.errors, log: logLines.slice() };
      },
      requests: () => { try { return performance.getEntriesByType('resource').map((e) => e.name).filter((u) => !/\.(png|jpe?g|svg|webp|gif|woff2?|css|js)(\?|$)/i.test(u)).slice(-80); } catch (e) { return []; } },
    };
    return;
  }

  // ───────────────────────── panel ─────────────────────────
  const fab = document.createElement('button');
  fab.id = ID + '-btn';
  fab.textContent = 'Odds';
  Object.assign(fab.style, {
    position: 'fixed', right: '12px', bottom: '170px', zIndex: 2147483647, minWidth: '56px', height: '44px',
    border: '1px solid #c9c5bd', background: '#1634a8', color: '#fff', font: '500 15px -apple-system, sans-serif',
    borderRadius: '0', padding: '0 14px',
  });
  document.body.appendChild(fab);

  let panel = null;
  let statusEl = null;
  function mkBtn(label, fn) {
    const b = document.createElement('button');
    b.textContent = label;
    Object.assign(b.style, { minHeight: '44px', padding: '0 14px', margin: '0 6px 6px 0', border: '1px solid #c9c5bd', background: '#fff', color: '#0f1220', borderRadius: '0', font: '500 15px -apple-system, sans-serif' });
    b.onclick = fn;
    return b;
  }
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
    return fallbackCopy(text);
  }
  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) { /* ignore */ }
    ta.remove();
  }
  const ago = (ts) => { if (!ts) return 'never'; const m = Math.round((Date.now() - ts) / 60000); return m < 1 ? 'just now' : m + ' min ago'; };

  async function renderStatus() {
    if (!statusEl) return;
    const cfg = await loadCfg();
    const feed = await loadFeed();
    const st = feed.status;
    const lines = [
      `Site: ${here.brand} (${here.platform})` + (here.parentOnly ? ' · odds are read inside the sportsbook frame' : ''),
      'Cloud: ' + (cfg.url ? cfg.url : 'not set up'),
      st ? `Last upload ${ago(st.at)}: ${st.msg}, ${st.events} events, ${st.markets} markets, ${st.errors} parse errors` : 'No upload yet',
      `Stored: ${Object.keys(feed.events).length} upcoming events` + (cfg.auto ? ` · auto every ${cfg.intervalMin} min` : ''),
      ...logLines.slice(-8),
    ];
    statusEl.textContent = lines.join('\n');
  }

  async function setupCloud() {
    const cfg = await loadCfg();
    const url = prompt('Arb Finder address (for example https://arb-finder.onrender.com):', cfg.url || '');
    if (url === null) return;
    const key = prompt('Upload key (Settings → Userscript setup in the app):', cfg.key || '');
    if (key === null) return;
    cfg.url = serverOrigin(url) || url.trim();
    cfg.key = key.trim();
    await setJson(CFG_KEY, cfg);
    await testCloud();
  }

  /** Checks the address and key without uploading anything. */
  async function testCloud() {
    const cfg = await loadCfg();
    const origin = serverOrigin(cfg.url);
    if (!origin) { log('That address does not look right. Use the one the app shows, like https://arb-finder.onrender.com'); return; }
    if (!cfg.key) { log('The upload key is empty. Copy it from Settings in the app.'); return; }
    log(`Checking ${new URL(origin).host}…`);
    try {
      await arbRequest('GET', origin, '/api/upload-check', cfg.key);
      log('Connected. Address and upload key are right.');
    } catch (e) {
      log('Connection test failed: ' + uploadErrorText(e, origin));
    }
  }

  async function debugDump() {
    const parts = [`site ${here.brand} platform ${here.platform} url ${location.href}`];
    let res = [];
    try { res = performance.getEntriesByType('resource').map((e) => e.name).filter((u) => !/\.(png|jpe?g|svg|webp|gif|woff2?|css|js)(\?|$)/i.test(u)); } catch (e) { /* none */ }
    parts.push('requests:\n' + res.slice(-60).join('\n'));
    if (here.platform === 'stake') parts.push('rows:\n' + JSON.stringify(stakeRows().slice(0, 5), null, 1));
    const el = document.querySelector('[data-testid="fixture-outcome"]') || document.querySelector('button');
    let c = el;
    for (let i = 0; c && i < 5 && c.parentElement; i++) c = c.parentElement;
    if (c) parts.push('html:\n' + c.outerHTML.replace(/<svg[\s\S]*?<\/svg>/g, '<svg/>').slice(0, 5000));
    await copyText(parts.join('\n\n').slice(0, 20000));
    log('Debug info copied. Paste it to Claude.');
  }

  async function render() {
    if (panel) { panel.remove(); panel = null; return; }
    panel = document.createElement('div');
    Object.assign(panel.style, {
      position: 'fixed', left: '8px', right: '8px', bottom: '8px', maxHeight: '75vh', overflow: 'auto', zIndex: 2147483647,
      background: '#f6f5f2', color: '#0f1220', border: '1px solid #c9c5bd', padding: '12px', font: '15px -apple-system, sans-serif',
    });
    const cfg = await loadCfg();
    panel.appendChild(mkBtn('Scan this page', scanAndUpload));
    panel.appendChild(mkBtn('Scan all sports', () => { panel.remove(); panel = null; startCrawl(); }));
    panel.appendChild(mkBtn('Cloud setup', async () => { await setupCloud(); renderStatus(); }));
    panel.appendChild(mkBtn('Test connection', async () => { await testCloud(); renderStatus(); }));
    panel.appendChild(mkBtn(cfg.auto ? 'Auto: on' : 'Auto: off', async () => {
      const c = await loadCfg();
      if (!c.auto) {
        if (!c.url || !c.key) await setupCloud();
        const m = prompt('Scan every how many minutes?', String(c.intervalMin || 15));
        if (m === null) return;
        c.intervalMin = Math.max(5, Math.min(240, Number(m) || 15));
      }
      const c2 = Object.assign(await loadCfg(), { auto: !c.auto, intervalMin: c.intervalMin, nextRun: 0 });
      await setJson(CFG_KEY, c2);
      panel.remove(); panel = null; render();
    }));
    panel.appendChild(mkBtn('Debug', debugDump));
    panel.appendChild(mkBtn('Stop', () => { crawl.save(null); log('Stopped'); }));
    panel.appendChild(mkBtn('Close', () => { panel.remove(); panel = null; }));
    statusEl = document.createElement('pre');
    statusEl.style.cssText = 'white-space:pre-wrap;font:13px/1.45 -apple-system, sans-serif;color:#3d4252;margin:6px 0 0';
    panel.appendChild(statusEl);
    document.body.appendChild(panel);
    renderStatus();
  }
  fab.onclick = render;

  // resume a walk after the page changed, and run auto mode
  if (crawl.load()) setTimeout(crawlStep, 2500);
  setInterval(autoTick, 30000);
  setTimeout(autoTick, 8000);
})();
