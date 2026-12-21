/* Edge Finder — UI, API client, storage and ledger glue.
 * All betting maths lives in engine.js (window.EdgeEngine).
 */
(function () {
  "use strict";

  const E = window.EdgeEngine;
  const STORAGE_KEY = "edge-finder-v1";
  const API_BASE = "https://api.the-odds-api.com/v4";
  const TIMEOUT_MS = 20000;
  const STALE_MS = 10 * 60 * 1000;

  const $ = (id) => document.getElementById(id);

  /* ------------------------------------------------------------ state */

  function defaultSettings() {
    return { openingBank: 500, minEv: 3, kellyPct: 25, maxStakePct: 3 };
  }

  function defaultQuota() {
    return { remaining: null, used: null, last: null, updatedAt: null };
  }

  function defaultState() {
    return {
      version: 1,
      apiKey: "",
      keyVerifiedAt: null,
      keyError: null,
      sports: [],
      sportsAt: null,
      selectedLeagues: [],
      leaguesInitialised: false,
      quota: defaultQuota(),
      lastBatchCost: null,
      lastBatchLeagues: null,
      events: [],
      eventsAt: null,
      leagueKeysFetched: [],
      boardErrors: [],
      manualPrices: {},
      bets: [],
      settings: defaultSettings(),
    };
  }

  function isObj(x) {
    return !!x && typeof x === "object" && !Array.isArray(x);
  }

  function loadState() {
    const base = defaultState();
    let raw = null;
    try {
      raw = localStorage.getItem(STORAGE_KEY);
    } catch (err) {
      return base;
    }
    if (!raw) return base;
    try {
      const p = JSON.parse(raw);
      if (!isObj(p)) return base;
      const s = Object.assign(base, p);
      s.settings = Object.assign(defaultSettings(), isObj(p.settings) ? p.settings : {});
      s.quota = Object.assign(defaultQuota(), isObj(p.quota) ? p.quota : {});
      s.apiKey = typeof p.apiKey === "string" ? p.apiKey : "";
      s.keyVerifiedAt = Number.isFinite(p.keyVerifiedAt) ? p.keyVerifiedAt : null;
      s.keyError = typeof p.keyError === "string" ? p.keyError : null;
      s.sports = Array.isArray(p.sports) ? p.sports.filter((x) => isObj(x) && typeof x.key === "string") : [];
      s.selectedLeagues = Array.isArray(p.selectedLeagues) ? p.selectedLeagues.filter((x) => typeof x === "string") : [];
      s.leaguesInitialised = !!p.leaguesInitialised;
      s.lastBatchCost = Number.isFinite(p.lastBatchCost) ? p.lastBatchCost : null;
      s.lastBatchLeagues = Number.isFinite(p.lastBatchLeagues) ? p.lastBatchLeagues : null;
      s.events = Array.isArray(p.events) ? p.events.filter(isObj) : [];
      s.eventsAt = Number.isFinite(p.eventsAt) ? p.eventsAt : null;
      s.leagueKeysFetched = Array.isArray(p.leagueKeysFetched) ? p.leagueKeysFetched.filter((x) => typeof x === "string") : [];
      s.boardErrors = Array.isArray(p.boardErrors) ? p.boardErrors.filter(isObj) : [];
      s.manualPrices = isObj(p.manualPrices) ? p.manualPrices : {};
      s.bets = Array.isArray(p.bets) ? p.bets.filter((b) => isObj(b) && b.id) : [];
      /* Guard against hand-edited settings. */
      const st = s.settings;
      st.openingBank = Number.isFinite(Number(st.openingBank)) ? Math.max(0, E.round2(Number(st.openingBank))) : 500;
      st.minEv = Number.isFinite(Number(st.minEv)) && Number(st.minEv) >= 0 ? Number(st.minEv) : 3;
      st.kellyPct = Number.isFinite(Number(st.kellyPct)) && Number(st.kellyPct) > 0 ? Number(st.kellyPct) : 25;
      st.maxStakePct = Number.isFinite(Number(st.maxStakePct)) && Number(st.maxStakePct) > 0 ? Number(st.maxStakePct) : 3;
      return s;
    } catch (err) {
      return base;
    }
  }

  let S = loadState();

  let ui = {
    tab: "value",
    mode: "value",
    leagueFilter: "all",
    betFilter: "all",
    showAllLeagues: false,
    editingKey: false,
    keyFormError: null,
    connecting: false,
    refreshing: false,
    refreshProgress: null,
    fxId: null,
    log: null,
    settle: null,
    deferredInstall: null,
  };

  let demo = { active: false, tick: 0, events: [], at: 0 };
  let toastTimer = null;

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(S));
      return true;
    } catch (err) {
      showToast("Couldn't save to this browser's storage — changes may not persist.");
      return false;
    }
  }

  /* ------------------------------------------------------------- helpers */

  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function signed(num, digits, suffix) {
    if (num == null || !Number.isFinite(Number(num))) return "—";
    const d = digits == null ? 1 : digits;
    const rounded = Number(Number(num).toFixed(d));
    const mag = Math.abs(rounded).toFixed(d);
    if (rounded > 0) return "+" + mag + (suffix || "");
    if (rounded < 0) return "−" + mag + (suffix || "");
    return mag + (suffix || "");
  }

  function fmtOdds(x, digits) {
    if (x == null || !Number.isFinite(Number(x))) return "—";
    return Number(x).toFixed(digits == null ? 2 : digits);
  }

  function gbp(v) {
    const n = Number(v) || 0;
    const abs = Math.abs(n).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (n < 0 ? "−£" : "£") + abs;
  }

  function gbpSigned(v) {
    if (v == null || !Number.isFinite(Number(v))) return "—";
    const r = E.round2(Number(v));
    if (r > 0) return "+" + gbp(r);
    return gbp(r);
  }

  function fmtInt(n) {
    return Number(n).toLocaleString("en-GB");
  }

  function pad2(n) {
    return (n < 10 ? "0" : "") + n;
  }

  function fmtTime(ms) {
    const d = new Date(ms);
    return pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }

  function sameDay(a, b) {
    const da = new Date(a), db = new Date(b);
    return da.getFullYear() === db.getFullYear() && da.getMonth() === db.getMonth() && da.getDate() === db.getDate();
  }

  function startOfDay(ms) {
    const d = new Date(ms);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  function fmtDayMonth(ms) {
    const d = new Date(ms);
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return d.getDate() + " " + months[d.getMonth()];
  }

  function fmtDateTime(ms) {
    return fmtDayMonth(ms) + ", " + fmtTime(ms);
  }

  function fmtKickoff(ms, now) {
    const today = startOfDay(now);
    const day = startOfDay(ms);
    const diffDays = Math.round((day - today) / 86400000);
    const time = fmtTime(ms);
    if (diffDays === 0) return "Today " + time;
    if (diffDays === 1) return "Tomorrow " + time;
    if (diffDays > 1 && diffDays < 7) {
      return new Date(ms).toLocaleDateString("en-GB", { weekday: "short" }) + " " + time;
    }
    return fmtDayMonth(ms) + " " + time;
  }

  function timeUntil(ms, now) {
    const diff = ms - now;
    if (diff <= 0) return "kick-off passed";
    const mins = Math.round(diff / 60000);
    if (mins < 60) return "in " + Math.max(1, mins) + " min";
    if (mins < 48 * 60) {
      const h = Math.floor(mins / 60), m = mins % 60;
      return "in " + h + "h" + (m ? " " + m + "m" : "");
    }
    return "in " + Math.round(mins / 1440) + " days";
  }

  function relTime(ms, now) {
    if (!ms) return "never";
    const diff = Math.max(0, (now || Date.now()) - ms);
    if (diff < 45000) return "just now";
    const mins = Math.floor(diff / 60000);
    if (mins < 60) return mins + " min ago";
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return hrs + " hr" + (hrs === 1 ? "" : "s") + " ago";
    const days = Math.floor(hrs / 24);
    return days + " day" + (days === 1 ? "" : "s") + " ago";
  }

  function kellyLabel(pct) {
    if (pct === 25) return "¼ Kelly";
    if (pct === 50) return "½ Kelly";
    if (pct === 10) return "¹⁄₁₀ Kelly";
    return pct + "% Kelly";
  }

  function plural(n, one, many) {
    return n === 1 ? one : (many || one + "s");
  }

  function maskKey(key) {
    const k = String(key || "");
    return k.length > 4 ? "••••" + k.slice(-4) : "••••";
  }

  function showToast(msg) {
    const el = $("toast");
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
  }

  function icon(name) {
    const icons = {
      refresh: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 6.3"/><path d="M20 4v7h-7"/></svg>',
      search: '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
      check: '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.7 2.7L16.5 9"/></svg>',
      flag: '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 21V4"/><path d="M6 5h11l-2.2 4L17 13H6"/></svg>',
    };
    return icons[name] || "";
  }

  /* ---------------------------------------------------------- config & data */

  function config() {
    const stats = E.ledgerStats(S.bets, S.settings.openingBank);
    return {
      bankroll: Math.max(0, stats.availableBank),
      kellyPct: S.settings.kellyPct,
      maxStakePct: S.settings.maxStakePct,
      minEv: S.settings.minEv,
    };
  }

  function boardEvents() {
    return demo.active ? demo.events : S.events;
  }

  function boardAt() {
    return demo.active ? demo.at : S.eventsAt;
  }

  function upcomingEvents(now) {
    return boardEvents().filter((ev) => ev && ev.commenceMs > now);
  }

  function evalEvents(events, cfg) {
    const c = cfg || config();
    return events.map((ev) => ({ ev, an: E.analyzeEvent(ev, S.manualPrices[ev.id], c) }));
  }

  function findBoardEvent(id) {
    return boardEvents().find((e) => e.id === id) || null;
  }

  function findActiveBet(eventId, idx) {
    return S.bets.find((b) => b && b.status === "active" && b.eventId === eventId && b.selection && b.selection.idx === idx) || null;
  }

  function leagueName(key, fallback) {
    return E.leagueLabel(key, fallback);
  }

  function isActiveSport(s) {
    return s && s.active !== false;
  }

  function orderedSports(sports) {
    const byKey = {};
    (sports || []).forEach((s) => { byKey[s.key] = s; });
    const out = [];
    const used = {};
    for (const k of E.POPULAR_LEAGUES) {
      if (byKey[k] && !used[k]) { out.push(byKey[k]); used[k] = true; }
    }
    const rest = (sports || []).filter((s) => !used[s.key]).sort((a, b) => {
      const la = leagueName(a.key, a.title), lb = leagueName(b.key, b.title);
      return la.localeCompare(lb);
    });
    return out.concat(rest);
  }

  function defaultLeagueSelection(sports) {
    const ordered = orderedSports(sports);
    const picks = [];
    for (const s of ordered) {
      if (E.POPULAR_LEAGUES.indexOf(s.key) >= 0 && isActiveSport(s)) {
        picks.push(s.key);
        if (picks.length >= 5) break;
      }
    }
    if (!picks.length) {
      for (const s of ordered) {
        if (isActiveSport(s)) {
          picks.push(s.key);
          if (picks.length >= 5) break;
        }
      }
    }
    return picks;
  }

  function selectionDirty() {
    if (!S.eventsAt) return false;
    const a = (S.leagueKeysFetched || []).slice().sort().join(",");
    const b = (S.selectedLeagues || []).slice().sort().join(",");
    return a !== b;
  }

  function upcomingBetEvents() {
    return upcomingEvents(Date.now());
  }

  /* ------------------------------------------------------------- API client */

  function quotaFromHeaders(res) {
    const read = (name) => {
      let v = null;
      try { v = res.headers.get(name); } catch (err) { v = null; }
      if (v == null || v === "") return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };
    return { remaining: read("x-requests-remaining"), used: read("x-requests-used"), last: read("x-requests-last") };
  }

  function mergeQuota(q) {
    if (!q) return;
    let touched = false;
    for (const k of ["remaining", "used", "last"]) {
      if (q[k] != null && Number.isFinite(Number(q[k]))) {
        S.quota[k] = Number(q[k]);
        touched = true;
      }
    }
    if (touched) S.quota.updatedAt = Date.now();
  }

  async function apiGet(path) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    let res;
    try {
      res = await fetch(API_BASE + path, {
        method: "GET",
        cache: "no-store",
        signal: ctrl.signal,
        headers: { Accept: "application/json" },
      });
    } catch (err) {
      const e = new Error(err && err.name === "AbortError" ? "timeout" : "network");
      e.kind = err && err.name === "AbortError" ? "timeout" : "network";
      throw e;
    } finally {
      clearTimeout(timer);
    }
    const quota = quotaFromHeaders(res);
    if (!res.ok) {
      let kind = "http";
      if (res.status === 401) kind = "auth";
      else if (res.status === 429) kind = "quota";
      else if (res.status === 422) kind = "unavailable";
      const e = new Error("http_" + res.status);
      e.kind = kind;
      e.status = res.status;
      e.quota = quota;
      throw e;
    }
    let data;
    try {
      data = await res.json();
    } catch (err) {
      const e = new Error("badjson");
      e.kind = "badjson";
      e.quota = quota;
      throw e;
    }
    return { data, quota };
  }

  function friendlyError(err, context) {
    const kind = err && err.kind;
    if (context === "connect") {
      if (kind === "auth") return "That key was rejected by The Odds API (401). Check you pasted the whole key and try again.";
      if (kind === "quota") return "That key has reached its monthly credit limit (429). A fresh free key gets 500 credits a month.";
      if (kind === "timeout") return "The Odds API took too long to respond. Check your connection and try again.";
      if (kind === "network") return "Couldn't reach The Odds API. Check your connection and try again.";
      if (kind === "badjson") return "The Odds API returned an unexpected response. Try again.";
      return "Couldn't verify the key (HTTP " + ((err && err.status) || "?") + "). Try again shortly.";
    }
    if (kind === "auth") return "API key rejected (401). Check or replace your key in Setup.";
    if (kind === "quota") return "Monthly credit limit reached (429). No further leagues were requested.";
    if (kind === "unavailable") return "League unavailable right now (422) — it may be out of season.";
    if (kind === "timeout") return "Request timed out. Try again.";
    if (kind === "network") return "Couldn't reach The Odds API. Check your connection.";
    if (kind === "badjson") return "Unexpected response from The Odds API.";
    return "The Odds API returned an error (HTTP " + ((err && err.status) || "?") + ").";
  }

  function sportsPath(apiKey) {
    return "/sports/?apiKey=" + encodeURIComponent(apiKey);
  }

  function oddsPath(leagueKey, apiKey) {
    return "/sports/" + encodeURIComponent(leagueKey) + "/odds/?apiKey=" + encodeURIComponent(apiKey) +
      "&bookmakers=" + E.BOOKMAKERS_PARAM + "&markets=h2h&oddsFormat=decimal&dateFormat=iso";
  }

  function parseSports(data) {
    const list = Array.isArray(data) ? data : [];
    const out = [];
    const seen = {};
    for (const s of list) {
      if (!s || typeof s.key !== "string" || !s.key || seen[s.key]) continue;
      if (s.group !== "Soccer" && !/^soccer_/.test(s.key)) continue;
      if (s.has_outrights === true) continue;
      seen[s.key] = true;
      out.push({
        key: s.key,
        title: String(s.title || s.description || s.key),
        description: String(s.description || ""),
        active: s.active !== false,
      });
    }
    return out;
  }

  /* ------------------------------------------------------- key & leagues */

  async function connectKey(key) {
    if (ui.connecting) return;
    const clean = String(key || "").trim();
    if (!clean) {
      ui.keyFormError = "Paste your The Odds API key first.";
      setKeyFormError(ui.keyFormError);
      return;
    }
    ui.keyFormError = null;
    setKeyFormError("");
    ui.connecting = true;
    const btn = $("keyConnectBtn");
    if (btn) { btn.disabled = true; btn.textContent = "Verifying key…"; }
    try {
      const res = await apiGet(sportsPath(clean));
      const sports = parseSports(res.data);
      S.apiKey = clean;
      S.keyVerifiedAt = Date.now();
      S.keyError = null;
      S.sports = sports;
      S.sportsAt = Date.now();
      S.quota = defaultQuota();
      mergeQuota(res.quota);
      S.selectedLeagues = defaultLeagueSelection(sports);
      S.leaguesInitialised = true;
      S.events = [];
      S.eventsAt = null;
      S.leagueKeysFetched = [];
      S.boardErrors = [];
      S.lastBatchCost = null;
      S.lastBatchLeagues = null;
      S.manualPrices = {};
      saveState();
      ui.connecting = false;
      ui.editingKey = false;
      ui.leagueFilter = "all";
      renderAll();
      const n = sports.length;
      showToast("Key verified — " + n + " " + plural(n, "soccer league") + " loaded. Pick leagues, then refresh.");
    } catch (err) {
      ui.connecting = false;
      ui.keyFormError = friendlyError(err, "connect");
      setKeyFormError(ui.keyFormError);
      const b = $("keyConnectBtn");
      if (b) { b.disabled = false; b.textContent = "Verify key & load leagues"; }
    }
  }

  function setKeyFormError(msg) {
    const el = $("keyFormError");
    if (!el) return;
    if (msg) { el.textContent = msg; el.hidden = false; } else { el.textContent = ""; el.hidden = true; }
  }

  async function reloadSports() {
    if (ui.connecting) return;
    if (!S.apiKey) { setTab("setup"); showToast("Add your API key first."); return; }
    ui.connecting = true;
    renderAll();
    try {
      const res = await apiGet(sportsPath(S.apiKey));
      const sports = parseSports(res.data);
      S.sports = sports;
      S.sportsAt = Date.now();
      S.keyVerifiedAt = Date.now();
      S.keyError = null;
      mergeQuota(res.quota);
      const valid = {};
      sports.forEach((s) => { if (isActiveSport(s)) valid[s.key] = true; });
      S.selectedLeagues = S.selectedLeagues.filter((k) => valid[k] !== undefined);
      if (!S.leaguesInitialised) {
        S.selectedLeagues = defaultLeagueSelection(sports);
        S.leaguesInitialised = true;
      }
      saveState();
      ui.connecting = false;
      renderAll();
      showToast("Key verified — " + sports.length + " soccer leagues loaded (free).");
    } catch (err) {
      ui.connecting = false;
      if (err && (err.kind === "auth" || err.kind === "quota")) {
        S.keyError = friendlyError(err, "refresh");
        if (err.kind === "auth") S.keyVerifiedAt = null;
      }
      if (err && err.quota) mergeQuota(err.quota);
      saveState();
      renderAll();
      showToast(friendlyError(err, "refresh"));
    }
  }

  function startDemo() {
    const now = Date.now();
    demo = { active: true, tick: 0, events: E.demoEvents(now, 0), at: now };
    ui.mode = "value";
    ui.leagueFilter = "all";
    closeAllSheets();
    setTab("value");
    renderAll();
    showToast("Demo mode — fictional fixtures and made-up prices. Logging is off.");
  }

  function exitDemo() {
    demo = { active: false, tick: 0, events: [], at: 0 };
    Object.keys(S.manualPrices).forEach((id) => { if (id.indexOf("demo-") === 0) delete S.manualPrices[id]; });
    saveState();
    ui.leagueFilter = "all";
    closeAllSheets();
    setTab("value");
    renderAll();
    showToast("Demo exited" + (S.eventsAt ? " — back to your cached live board." : "."));
  }

  function refreshDemo(goValue) {
    const now = Date.now();
    demo.tick += 1;
    demo.events = E.demoEvents(now, demo.tick);
    demo.at = now;
    renderAll();
    if (goValue) setTab("value");
    showToast("Demo prices re-rolled — no API credits used.");
  }

  /* --------------------------------------------------------------- refresh */

  function updateLastSeenFromFetched(fetchedByLeague, successful, now) {
    const fresh = {};
    for (const lk of successful) {
      for (const ev of (fetchedByLeague[lk] || [])) fresh[ev.id] = ev;
    }
    for (const b of S.bets) {
      if (!b || b.status !== "active") continue;
      const ev = fresh[b.eventId];
      if (!ev || !ev.hasSharp || !Array.isArray(ev.fairOdds)) continue;
      if (!(ev.commenceMs > now)) continue; // pre-kick-off only
      const idx = b.selection && b.selection.idx;
      const fo = ev.fairOdds[idx];
      if (!E.validOdds(fo)) continue;
      b.lastSeen = { fairOdds: fo, fairProb: ev.fairProbs[idx], at: now };
    }
  }

  function syncFixtureSelection() {
    const now = Date.now();
    const events = upcomingEvents(now);
    const keys = {};
    events.forEach((ev) => { keys[ev.sportKey] = true; });
    if (ui.leagueFilter !== "all" && !keys[ui.leagueFilter]) ui.leagueFilter = "all";
  }

  async function refreshOdds(opts) {
    opts = opts || {};
    if (ui.refreshing || ui.connecting) return;
    if (demo.active) { refreshDemo(!!opts.goValue); return; }
    if (!S.apiKey) {
      setTab("setup");
      showToast("Add your The Odds API key first.");
      return;
    }
    const leagues = S.selectedLeagues.slice();
    if (!leagues.length) {
      setTab("setup");
      showToast("Pick at least one league in Setup first.");
      return;
    }

    ui.refreshing = true;
    ui.refreshProgress = { done: 0, total: leagues.length };
    renderAll();

    const prevByEvent = {};
    (S.events || []).forEach((ev) => { prevByEvent[ev.id] = ev; });
    const fetchedByLeague = {};
    const successful = [];
    const errors = [];
    let okCalls = 0;
    let fatal = null;

    for (let i = 0; i < leagues.length; i++) {
      const lk = leagues[i];
      ui.refreshProgress = { done: i, total: leagues.length, current: leagueName(lk) };
      updateRefreshProgressUI();
      try {
        const res = await apiGet(oddsPath(lk, S.apiKey));
        mergeQuota(res.quota);
        const rawList = Array.isArray(res.data) ? res.data : [];
        const patched = rawList.map((r) => Object.assign({}, r, { sport_key: (r && r.sport_key) || lk }));
        fetchedByLeague[lk] = E.normalizeEvents(patched, { prevByEvent });
        successful.push(lk);
        okCalls++;
      } catch (err) {
        if (err && err.quota) mergeQuota(err.quota);
        errors.push({
          leagueKey: lk,
          label: leagueName(lk),
          message: friendlyError(err, "refresh"),
          kind: (err && err.kind) || "http",
        });
        if (err && err.kind === "auth") {
          S.keyError = "API key rejected by The Odds API (401). Check or replace your key below.";
          S.keyVerifiedAt = null;
          fatal = "auth";
          break;
        }
        if (err && (err.kind === "quota" || err.kind === "network" || err.kind === "timeout")) {
          fatal = err.kind;
          break;
        }
      }
    }

    const now = Date.now();
    const selectedSet = {};
    leagues.forEach((k) => { selectedSet[k] = true; });
    const successSet = {};
    successful.forEach((k) => { successSet[k] = true; });

    const merged = {};
    for (const ev of (S.events || [])) {
      if (!selectedSet[ev.sportKey]) continue;     // league deselected -> drop
      if (successSet[ev.sportKey]) continue;       // replaced by fresh snapshot
      if (ev.commenceMs > now) merged[ev.id] = ev; // keep stale cache for failed/unattempted league
    }
    for (const lk of successful) {
      for (const ev of (fetchedByLeague[lk] || [])) {
        if (ev.commenceMs > now) merged[ev.id] = ev;
      }
    }
    const mergedEvents = Object.keys(merged).map((k) => merged[k]).sort((a, b) =>
      a.commenceMs - b.commenceMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    );

    if (okCalls > 0) {
      S.events = mergedEvents;
      S.eventsAt = now;
      S.leagueKeysFetched = leagues.slice();
      S.lastBatchCost = okCalls;
      S.lastBatchLeagues = okCalls + errors.length;
      if (fatal !== "auth") S.keyError = null;
    }
    S.boardErrors = errors;
    updateLastSeenFromFetched(fetchedByLeague, successful, now);
    saveState();

    ui.refreshing = false;
    ui.refreshProgress = null;
    syncFixtureSelection();
    renderAll();
    if (opts.goValue) setTab("value");

    if (fatal === "auth") {
      showToast("API key rejected (401) — refresh stopped. Check or replace your key in Setup.");
    } else if (okCalls > 0) {
      const nowEvs = upcomingEvents(Date.now());
      const cfg = config();
      let valueCount = 0;
      evalEvents(nowEvs, cfg).forEach((x) => { valueCount += x.an.valueCount; });
      let msg = nowEvs.length
        ? "Odds updated — " + nowEvs.length + " " + plural(nowEvs.length, "fixture") + ", " + valueCount + " value " + plural(valueCount, "bet")
        : "No upcoming fixtures returned for the selected leagues";
      if (errors.length) msg += " · " + errors.length + " " + plural(errors.length, "league") + " failed";
      showToast(msg);
    } else if (errors.length) {
      showToast(errors[0].message);
    } else {
      showToast("No fixtures were returned for the selected leagues.");
    }
  }

  function updateRefreshProgressUI() {
    const p = ui.refreshProgress;
    const label = p ? "Refreshing " + Math.min(p.done + 1, p.total) + "/" + p.total + "…" : "Refresh odds";
    const el = $("refreshLabel");
    if (el) el.textContent = label;
    const btn = $("refreshBtn");
    if (btn) btn.disabled = ui.refreshing || ui.connecting;
    renderValue();
    renderSetup();
  }

  /* ---------------------------------------------------------- value board */

  function renderHeaderBadges() {
    const now = Date.now();
    const events = upcomingEvents(now);
    const cfg = config();
    let valueCount = 0;
    for (const ev of events) valueCount += E.analyzeEvent(ev, S.manualPrices[ev.id], cfg).valueCount;
    const activeBets = S.bets.filter((b) => b && b.status === "active").length;
    const vb = $("valueBadge");
    vb.textContent = valueCount > 99 ? "99+" : String(valueCount);
    vb.hidden = valueCount === 0;
    const bb = $("betsBadge");
    bb.textContent = activeBets > 99 ? "99+" : String(activeBets);
    bb.hidden = activeBets === 0;
  }

  function quotaLineText() {
    const n = S.selectedLeagues.length;
    const parts = [];
    if (S.quota.remaining != null) {
      parts.push("Quota: " + fmtInt(S.quota.remaining) + " " + plural(S.quota.remaining, "credit") + " left");
    } else {
      parts.push("Quota: loads with the next API call");
    }
    if (n > 0) parts.push("next refresh: " + n + " " + plural(n, "credit") + " (" + n + " " + plural(n, "league") + ")");
    if (selectionDirty()) parts.push("leagues changed — refresh to apply");
    if (S.quota.remaining != null && n > 0 && S.quota.remaining < n) parts.push("not enough credits for all selected leagues");
    return parts.join(" · ");
  }

  function emptyCardHtml(opts) {
    return '<span class="eicon">' + icon(opts.icon || "search") + "</span>" +
      "<h3>" + esc(opts.title) + "</h3>" +
      "<p>" + opts.body + "</p>" +
      (opts.buttons || "");
  }

  function outcomeCellHtml(o) {
    let pcls = "none", pill = "No price";
    if (o.evPct != null) {
      if (o.qualifies) { pcls = "hot"; pill = signed(o.evPct, 1, "%") + " EV"; }
      else if (o.evPct > 0) { pcls = "pos"; pill = signed(o.evPct, 1, "%") + " EV"; }
      else { pcls = "neg"; pill = signed(o.evPct, 1, "%") + " EV"; }
    }
    let sub;
    if (o.source === "yours") sub = "YOURS · fair " + fmtOdds(o.fairOdds);
    else if (o.price == null) sub = "Fair " + fmtOdds(o.fairOdds);
    else sub = "Fair " + fmtOdds(o.fairOdds);
    return '<div class="fxo' + (o.qualifies ? " val" : "") + '">' +
      '<span class="fxol">' + esc(o.sideName) + "<b>" + esc(o.pick) + "</b></span>" +
      '<span class="fxop">' + (o.price != null ? fmtOdds(o.price) : "—") + "</span>" +
      '<span class="fxof">' + esc(sub) + "</span>" +
      '<span class="fxoev ' + pcls + '">' + esc(pill) + "</span>" +
      "</div>";
  }

  function fxCardHtml(ev, an, now) {
    const soon = ev.commenceMs - now <= 3 * 3600 * 1000;
    const anyManual = an.outcomes.some((o) => o.source === "yours");
    let body;
    if (ev.hasSharp) {
      body = '<div class="fxodds">' + an.outcomes.map(outcomeCellHtml).join("") + "</div>";
    } else {
      body = '<div class="fxnosrd"><b>No sharp line.</b> Pinnacle, Betfair Exchange and Smarkets haven\'t priced this match in this snapshot, so there\'s no fair line to compare against. Pass, or check back after a refresh.</div>';
    }
    const srcParts = [];
    if (ev.hasSharp) {
      const names = ev.sharp.map((s) => (s.label === "Betfair Exchange" ? "Betfair Ex" : s.label)).join(" · ");
      srcParts.push("Sharp " + ev.sharp.length + "/3: " + names);
    }
    if (ev.ladbrokes && ev.ladbrokes.present) srcParts.push("Ladbrokes");
    else if (ev.hasSharp) srcParts.push("no Ladbrokes price");
    if (anyManual) srcParts.push("your price");

    let badgeText, badgeClass;
    if (!ev.hasSharp) { badgeText = "No sharp line"; badgeClass = "fxvbadge amber"; }
    else if (an.valueCount > 0) { badgeText = an.valueCount + " value " + plural(an.valueCount, "bet"); badgeClass = "fxvbadge"; }
    else if (!ev.ladbrokes.present && !anyManual) { badgeText = "Add Ladbrokes price"; badgeClass = "fxvbadge amber"; }
    else if (an.bestEvPct != null && an.bestEvPct > 0) { badgeText = "Below threshold"; badgeClass = "fxvbadge muted"; }
    else { badgeText = "No edge — pass"; badgeClass = "fxvbadge muted"; }

    return '<article class="fx" data-act="open-fx" data-id="' + esc(ev.id) + '" role="button" tabindex="0" aria-label="Open ' +
      esc(ev.homeTeam) + " versus " + esc(ev.awayTeam) + '">' +
      '<div class="fxhead"><span class="fxleague">' + esc(ev.league) + '</span><span class="fxwhen' + (soon ? " soon" : "") + '">' + esc(fmtKickoff(ev.commenceMs, now)) + "</span></div>" +
      '<div class="fxteams"><span class="tn">' + esc(ev.homeTeam) + '</span><span class="vs">v</span><span class="tn">' + esc(ev.awayTeam) + "</span></div>" +
      body +
      '<div class="fxfoot"><span class="fxsrc">' + esc(srcParts.join(" · ")) + '</span><span class="' + badgeClass + '">' + esc(badgeText) + "</span></div>" +
      "</article>";
  }

  function renderValue() {
    const now = Date.now();
    const activeDemo = demo.active;
    const hasKey = !!S.apiKey;

    $("demoBanner").hidden = !activeDemo;
    if (activeDemo) {
      $("demoBannerText").textContent = "Sample fixtures and made-up prices — not live odds. Logging is disabled and no API credits are used.";
    }

    const welcome = $("welcomeCard");
    welcome.hidden = activeDemo || hasKey;

    const showBoard = activeDemo || hasKey;
    const statusCard = $("statusCard");
    const summary = $("boardSummary");
    const filters = $("boardFilters");
    const listEl = $("fixtureList");
    const emptyEl = $("boardEmpty");
    const valueFine = $("valueFine");
    const boardNote = $("boardNote");

    if (!showBoard) {
      statusCard.hidden = true;
      summary.hidden = true;
      filters.hidden = true;
      listEl.innerHTML = "";
      emptyEl.hidden = true;
      valueFine.hidden = true;
      boardNote.hidden = true;
      $("quotaLine").textContent = "";
      return;
    }

    statusCard.hidden = false;
    const events = upcomingEvents(now);
    const cfg = config();
    const evaluated = evalEvents(events, cfg);
    const at = boardAt();
    let valueTotal = 0, bestEdge = null;
    evaluated.forEach((x) => {
      valueTotal += x.an.valueCount;
      if (x.an.bestEvPct != null && (bestEdge == null || x.an.bestEvPct > bestEdge)) bestEdge = x.an.bestEvPct;
    });

    $("freshEyebrow").textContent = activeDemo ? "Demo board" : "Odds board";
    $("freshness").textContent = activeDemo
      ? "Made-up prices · re-rolled " + relTime(demo.at, now)
      : at ? "Updated " + relTime(at, now) : "No odds loaded yet";
    $("staleNote").hidden = activeDemo || !at || (now - at) <= STALE_MS;

    const refreshLabel = $("refreshLabel");
    const refreshBtn = $("refreshBtn");
    const rp = ui.refreshProgress;
    refreshLabel.textContent = (ui.refreshing && rp && !activeDemo)
      ? "Refreshing " + Math.min(rp.done + 1, rp.total) + "/" + rp.total + "…"
      : activeDemo ? "Re-roll demo" : "Refresh odds";
    refreshBtn.disabled = ui.refreshing || ui.connecting;

    $("quotaLine").textContent = activeDemo
      ? "Demo mode — fictional fixtures, no API calls, credits untouched."
      : quotaLineText();

    renderBoardNote(boardNote, evaluated.length > 0, activeDemo);

    if (!evaluated.length) {
      summary.hidden = true;
      filters.hidden = true;
      listEl.innerHTML = "";
      valueFine.hidden = true;
      emptyEl.hidden = false;
      if (!at) {
        const n = S.selectedLeagues.length;
        const costTxt = n > 0 ? n + " " + plural(n, "credit") + " (" + n + " " + plural(n, "league") + ")" : "one credit per league";
        let btns = "";
        if (n > 0) {
          btns += '<button class="primary sm" data-act="refresh"' + (ui.refreshing ? " disabled" : "") + ">Refresh odds · " + esc(costTxt) + "</button>";
        }
        btns += '<div class="btnrow"><button class="btn ghost sm" data-act="go-setup">' + (n > 0 ? "Change leagues" : "Pick leagues") + "</button></div>";
        emptyEl.innerHTML = emptyCardHtml({
          icon: "search",
          title: n > 0 ? "No odds loaded yet" : "Pick your leagues first",
          body: n > 0
            ? "Tap refresh to pull live 1X2 prices from The Odds API and build the sharp fair line. Each selected league costs 1 credit."
            : "Your key is connected. Pick at least one active league in Setup, then refresh the board.",
          buttons: btns,
        });
      } else if (S.eventsAt && !activeDemo) {
        emptyEl.innerHTML = emptyCardHtml({
          icon: "flag",
          title: "No upcoming fixtures",
          body: "Every cached fixture has kicked off, or the selected leagues have no matches on The Odds API right now. Refresh, or add more leagues in Setup.",
          buttons: '<button class="primary sm" data-act="refresh"' + (ui.refreshing ? " disabled" : "") + ">Refresh odds</button>" +
            '<div class="btnrow"><button class="btn ghost sm" data-act="go-setup">Open Setup</button></div>',
        });
      } else {
        emptyEl.innerHTML = emptyCardHtml({
          icon: "flag",
          title: "No upcoming fixtures",
          body: "Nothing is scheduled in the demo fixtures right now. Re-roll the demo or exit back to live odds.",
          buttons: '<button class="primary sm" data-act="refresh">Re-roll demo</button>',
        });
      }
      renderHeaderBadges();
      return;
    }

    summary.hidden = false;
    filters.hidden = false;
    emptyEl.hidden = true;
    valueFine.hidden = false;

    $("bsValue").textContent = String(valueTotal);
    $("bsThreshold").textContent = "at +" + S.settings.minEv + "% EV or more";
    const bestEl = $("bsBest");
    bestEl.textContent = bestEdge != null ? signed(bestEdge, 1, "%") : "—";
    bestEl.className = bestEdge == null ? "" : bestEdge > 0 ? "pos" : bestEdge < 0 ? "neg" : "";
    $("bsFixtures").textContent = String(evaluated.length);
    const leagueCount = Object.keys(evaluated.reduce((acc, x) => { acc[x.ev.sportKey] = true; return acc; }, {})).length;
    $("bsLeagues").textContent = leagueCount + " " + plural(leagueCount, "league");

    /* mode chips */
    const chips = $("modeChips").querySelectorAll("button[data-mode]");
    chips.forEach((b) => {
      const on = b.getAttribute("data-mode") === ui.mode;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });

    /* league filter chips */
    const leagueMap = {};
    evaluated.forEach((x) => {
      if (!leagueMap[x.ev.sportKey]) leagueMap[x.ev.sportKey] = x.ev.league || x.ev.sportTitle || x.ev.sportKey;
    });
    const leagueKeys = Object.keys(leagueMap).sort((a, b) => String(leagueMap[a]).localeCompare(String(leagueMap[b])));
    if (ui.leagueFilter !== "all" && leagueKeys.indexOf(ui.leagueFilter) < 0) ui.leagueFilter = "all";
    const lf = $("leagueFilter");
    let lfHtml = '<button class="lchip' + (ui.leagueFilter === "all" ? " on" : "") + '" data-act="league-filter" data-key="all">All leagues</button>';
    lfHtml += leagueKeys.map((k) =>
      '<button class="lchip' + (ui.leagueFilter === k ? " on" : "") + '" data-act="league-filter" data-key="' + esc(k) + '">' + esc(leagueMap[k]) + "</button>"
    ).join("");
    lf.innerHTML = lfHtml;

    /* apply filters */
    let list = evaluated.filter((x) => ui.leagueFilter === "all" || x.ev.sportKey === ui.leagueFilter);
    if (ui.mode === "value") {
      list = list.filter((x) => x.an.valueCount > 0);
    } else if (ui.mode === "today") {
      const dayStart = startOfDay(now), dayEnd = dayStart + 86400000;
      list = list.filter((x) => x.ev.commenceMs >= dayStart && x.ev.commenceMs < dayEnd);
    }

    if (!list.length) {
      listEl.innerHTML = "";
      emptyEl.hidden = false;
      const lname = ui.leagueFilter === "all" ? "" : leagueMap[ui.leagueFilter];
      let e;
      if (ui.mode === "value") {
        const inLeague = ui.leagueFilter !== "all";
        e = {
          icon: "check",
          title: inLeague ? "No value bets in " + lname : "No qualifying value bets",
          body: inLeague
            ? "Nothing in this league clears your +" + S.settings.minEv + "% EV threshold right now. Passing is a position — prices move."
            : "Nothing on this board clears your +" + S.settings.minEv + "% EV threshold right now. Passing is a position — prices move, so refresh or check back later.",
          buttons: '<div class="btnrow">' +
            (inLeague ? '<button class="btn ghost sm" data-act="league-filter" data-key="all">All leagues</button>' : "") +
            '<button class="btn ghost sm" data-act="mode" data-mode="all">Show all fixtures</button></div>' +
            '<div class="btnrow"><button class="btn ghost sm" data-act="go-setup">Review threshold</button></div>',
        };
      } else if (ui.mode === "today") {
        e = {
          icon: "flag",
          title: "No fixtures left today",
          body: "Nothing else kicks off in the remainder of today for this filter. Switch to All fixtures to see the rest of the board.",
          buttons: '<div class="btnrow"><button class="btn ghost sm" data-act="mode" data-mode="all">Show all fixtures</button>' +
            (ui.leagueFilter !== "all" ? '<button class="btn ghost sm" data-act="league-filter" data-key="all">All leagues</button>' : "") + "</div>",
        };
      } else {
        e = {
          icon: "search",
          title: "No fixtures match",
          body: "Try another league or mode — or refresh to pull the latest snapshot.",
          buttons: '<div class="btnrow"><button class="btn ghost sm" data-act="league-filter" data-key="all">All leagues</button><button class="btn ghost sm" data-act="mode" data-mode="value">Value only</button></div>',
        };
      }
      emptyEl.innerHTML = emptyCardHtml(e);
    } else {
      listEl.innerHTML = list.map((x) => fxCardHtml(x.ev, x.an, now)).join("");
    }

    renderHeaderBadges();
  }

  function renderBoardNote(el, hasEvents, activeDemo) {
    if (activeDemo) { el.hidden = true; el.innerHTML = ""; return; }
    const errs = S.boardErrors || [];
    if (!errs.length) { el.hidden = true; el.innerHTML = ""; return; }
    let html = "<b>" + (errs.length === 1 ? "Refresh problem:" : "Refresh problems:") + "</b><ul>" +
      errs.map((e) => "<li><b>" + esc(e.label || leagueName(e.leagueKey)) + "</b> — " + esc(e.message) + "</li>").join("") + "</ul>";
    if (hasEvents) html += '<div style="margin-top:4px">Cached prices are kept for leagues that failed — treat them as stale.</div>';
    el.innerHTML = html;
    el.hidden = false;
  }

  /* ---------------------------------------------------------- fixture sheet */

  function updateModalOpen() {
    const any = ["fixtureOverlay", "logOverlay", "settleOverlay"].some((id) => !$(id).hidden);
    document.body.classList.toggle("modal-open", any);
  }

  function closeAllSheets() {
    ui.fxId = null;
    ui.log = null;
    ui.settle = null;
    ["fixtureOverlay", "logOverlay", "settleOverlay"].forEach((id) => { const el = $(id); if (el) el.hidden = true; });
    updateModalOpen();
  }

  function openFixture(id) {
    ui.fxId = id;
    renderFixtureSheet(false);
  }

  function closeFixture() {
    if (ui.log) closeLog();
    ui.fxId = null;
    $("fixtureOverlay").hidden = true;
    updateModalOpen();
  }

  function logBlockReason(ev, o, avail) {
    if (demo.active) return "Demo mode — logging is disabled.";
    if (findActiveBet(ev.id, o.idx)) return "Already logged as an active bet.";
    if (!o.qualifies) return "Only qualifying +EV bets can be logged.";
    if (!E.validOdds(o.price)) return "No valid price.";
    if (!(o.kelly && o.kelly.stake > 0)) return "Suggested stake is £0.00 — not enough available bankroll.";
    if (o.kelly.stake > avail + 1e-9) return "Stake is more than your available bankroll.";
    return "";
  }

  function outcomeBlockHtml(ev, an, o, avail) {
    let pillCls = "none", pillTxt = "No price";
    if (o.evPct != null) {
      pillTxt = signed(o.evPct, 1, "%") + " EV";
      pillCls = o.qualifies ? "hot" : o.evPct > 0 ? "pos" : "neg";
    }
    const evCls = o.evPct == null ? "" : o.qualifies ? "pos" : o.evPct > 0 ? "amber" : "neg";
    let lm = "";
    if (o.lineMovePts != null) {
      const pts = o.lineMovePts;
      const cls = pts > 0.05 ? "up" : pts < -0.05 ? "down" : "flat";
      const sym = cls === "up" ? "▲" : cls === "down" ? "▼" : "•";
      lm = '<div class="olm ' + cls + '">' + sym + " sharp prob " + signed(pts, 1, " pts") + " since last refresh</div>";
    }
    const extra = [];
    if (o.source === "yours") {
      extra.push(o.listedPrice != null
        ? "API Ladbrokes price was <b>" + fmtOdds(o.listedPrice) + "</b>"
        : "Ladbrokes had no price in the snapshot");
    }
    if (o.otherBest) extra.push("Best other book: <b>" + esc(o.otherBest.title) + " " + fmtOdds(o.otherBest.price) + "</b>");
    const otherHtml = extra.length ? '<div class="oother">' + extra.join(" · ") + "</div>" : "";

    let foot;
    const existing = findActiveBet(ev.id, o.idx);
    if (existing) {
      foot = '<div class="ofoot"><span class="okelly">Logged as an active bet · <b>' + gbp(existing.stake) + " @ " + fmtOdds(existing.oddsTaken) + '</b></span><span class="loggedtag">✓ Logged</span></div>';
    } else if (o.qualifies) {
      const k = o.kelly;
      const pctTxt = avail > 0 ? (k.stake / avail * 100).toFixed(2) + "% of bank" : "";
      const ktxt = "Suggested <b>" + gbp(k.stake) + "</b> · " + kellyLabel(S.settings.kellyPct) + (pctTxt ? " · " + pctTxt : "") +
        (k.capped ? " · capped at " + S.settings.maxStakePct + "%" : "");
      let act;
      if (demo.active) {
        act = '<button class="logbtn" disabled title="Bet logging is disabled in demo mode">Logging off in demo</button>';
      } else if (logBlockReason(ev, o, avail)) {
        act = '<span class="opass">' + esc(logBlockReason(ev, o, avail)) + "</span>";
      } else {
        act = '<button class="logbtn" data-act="open-log" data-id="' + esc(ev.id) + '" data-idx="' + o.idx + '">Log bet</button>';
      }
      foot = '<div class="ofoot"><span class="okelly">' + ktxt + "</span>" + act + "</div>";
    } else {
      let why;
      if (o.price == null) why = "Pass · no price to take";
      else if (o.evPct != null && o.evPct > 0) why = "Pass · " + signed(o.evPct, 1, "%") + " is below your +" + S.settings.minEv + "% threshold";
      else why = "Pass · no edge at " + fmtOdds(o.price);
      foot = '<div class="ofoot"><span class="opass">' + esc(why) + "</span></div>";
    }

    return '<div class="obox' + (o.qualifies ? " isval" : "") + '">' +
      '<div class="otop"><div class="opick"><span class="opickbadge">' + esc(o.pick) + "</span><div><b>" + esc(o.name) + "</b><small>" + esc(o.sideName) + "</small></div></div>" +
      '<span class="evpill ' + pillCls + '">' + esc(pillTxt) + "</span></div>" +
      '<div class="onums">' +
        "<div><span>Fair odds</span><b>" + fmtOdds(o.fairOdds) + "</b><small>fair prob " + (o.fairProb * 100).toFixed(1) + "%</small></div>" +
        "<div><span>" + (o.source === "yours" ? "Your price" : "Ladbrokes") + "</span><b>" + (o.price != null ? fmtOdds(o.price) : "—") + "</b><small>" +
          (o.impliedProb != null ? "implied " + (o.impliedProb * 100).toFixed(1) + "%" : "no price yet") + "</small></div>" +
        '<div><span>EV</span><b class="' + evCls + '">' + (o.evPct != null ? signed(o.evPct, 1, "%") : "—") + "</b><small>edge vs fair</small></div>" +
      "</div>" + lm + otherHtml + foot +
      "</div>";
  }

  function sharpTableHtml(ev) {
    const rows = ev.sharp.map((s) =>
      "<tr><td><b>" + esc(s.label) + '</b><span class="wt">' + Math.round(s.share * 100) + "%</span></td>" +
      "<td>" + fmtOdds(s.prices[0]) + "</td><td>" + fmtOdds(s.prices[1]) + "</td><td>" + fmtOdds(s.prices[2]) + "</td>" +
      "<td>" + signed(s.overround * 100, 1, "%") + "</td></tr>"
    ).join("");
    const cons = '<tr class="consensus"><td><b>Fair line</b><span class="wt">no vig</span></td>' +
      "<td>" + fmtOdds(ev.fairOdds[0]) + "</td><td>" + fmtOdds(ev.fairOdds[1]) + "</td><td>" + fmtOdds(ev.fairOdds[2]) + "</td><td>—</td></tr>";
    return '<div class="block"><div class="blocktitle"><span>Sharp books · fair line</span><span class="tag mint">' + ev.sharp.length + " of 3 · weighted</span></div>" +
      '<table class="btable"><thead><tr><th>Book</th><th>1</th><th>X</th><th>2</th><th>Margin</th></tr></thead><tbody>' + rows + cons + "</tbody></table>" +
      '<p class="fine left" style="margin-top:8px">Each sharp book\'s overround (margin) is removed proportionally. The weights shown are each book\'s share of the fair line after renormalising over the books that priced this match.</p></div>';
  }

  function bookRowsHtml(rows) {
    return rows.map((r) =>
      "<tr><td><b>" + esc(r.label) + "</b></td>" +
      "<td>" + fmtOdds(r.prices[0]) + "</td><td>" + fmtOdds(r.prices[1]) + "</td><td>" + fmtOdds(r.prices[2]) + "</td>" +
      "<td>" + (r.overround != null ? signed(r.overround * 100, 1, "%") : "—") + "</td></tr>"
    ).join("");
  }

  function otherBooksHtml(ev) {
    if (!ev.others || !ev.others.length) return "";
    const rows = ev.others.map((b) => ({ label: b.title, prices: b.prices, overround: b.overround }));
    return '<div class="block"><div class="blocktitle"><span>Other books · context only</span><span class="tag">not in fair line</span></div>' +
      '<table class="btable"><thead><tr><th>Book</th><th>1</th><th>X</th><th>2</th><th>Margin</th></tr></thead><tbody>' + bookRowsHtml(rows) + "</tbody></table>" +
      '<p class="fine left" style="margin-top:8px">Soft bookmakers never enter the fair line. They are shown so you can see the wider market — and spot a best alternative price.</p></div>';
  }

  function pricesSeenHtml(ev) {
    const rows = [];
    if (ev.ladbrokes && ev.ladbrokes.present) rows.push({ label: "Ladbrokes", prices: ev.ladbrokes.prices, overround: ev.ladbrokes.overround });
    (ev.others || []).forEach((b) => rows.push({ label: b.title, prices: b.prices, overround: b.overround }));
    if (!rows.length) return "";
    return '<div class="block"><div class="blocktitle"><span>Prices seen in this snapshot</span><span class="tag">no fair line</span></div>' +
      '<table class="btable"><thead><tr><th>Book</th><th>1</th><th>X</th><th>2</th><th>Margin</th></tr></thead><tbody>' + bookRowsHtml(rows) + "</tbody></table></div>";
  }

  function manualBlockHtml(ev) {
    const m = S.manualPrices[ev.id] || {};
    const vals = [m.h, m.d, m.a];
    const listed = ev.ladbrokes && ev.ladbrokes.present ? ev.ladbrokes.prices : [null, null, null];
    const fields = [0, 1, 2].map((i) => {
      const raw = vals[i] != null ? vals[i] : "";
      return '<label class="mpfield"><span>' + esc(E.PICK_LABELS[i]) + "</span>" +
        '<input type="text" inputmode="decimal" autocomplete="off" spellcheck="false" data-mp="' + E.OUT_KEYS[i] + '" data-eid="' + esc(ev.id) + '" ' +
        'value="' + esc(raw) + '" placeholder="' + (listed[i] != null ? fmtOdds(listed[i]) : "—") + '" aria-label="' + esc(E.PICK_LABELS[i]) + ' price override"></label>';
    }).join("");
    const any = vals.some((v) => v != null);
    return '<div class="block" id="manualBlock"><div class="blocktitle"><span>Ladbrokes price · type yours</span><span class="tag' + (any ? " mint" : "") + '">' + (any ? "override in use" : "optional override") + "</span></div>" +
      '<p class="fine left" style="margin:0 0 2px">Seen a different Ladbrokes price — or one the API hasn\'t got? Type decimal odds and press Enter. Leave blank to use the API price.' +
      (any ? " Your override drives the EV and suggested stake." : "") + "</p>" +
      '<div class="mprow">' + fields + "</div>" +
      (any ? '<button class="btn ghost sm" style="width:100%;margin-top:7px" data-act="clear-manual" data-id="' + esc(ev.id) + '">Clear override — back to API prices</button>' : "") +
      "</div>";
  }

  function renderFixtureSheet(preserveScroll) {
    const ev = findBoardEvent(ui.fxId);
    if (!ev) { closeFixture(); return; }
    const overlay = $("fixtureOverlay");
    overlay.hidden = false;
    updateModalOpen();
    const now = Date.now();
    const an = E.analyzeEvent(ev, S.manualPrices[ev.id], config());
    const avail = E.ledgerStats(S.bets, S.settings.openingBank).availableBank;
    const body = $("fxBody");
    const prevScroll = preserveScroll ? body.scrollTop : 0;

    $("fxLeague").textContent = (demo.active ? "DEMO · " : "") + (ev.league || ev.sportTitle || "Football");
    $("fxTitle").textContent = ev.homeTeam + " v " + ev.awayTeam;
    $("fxKick").textContent = "Kick-off " + fmtKickoff(ev.commenceMs, now) + " (" + timeUntil(ev.commenceMs, now) + ") · " +
      (demo.active ? "fictional demo fixture" : "odds snapshot " + relTime(boardAt(), now));

    let html = "";
    if (demo.active) {
      html += '<div class="note warn"><b>Demo mode.</b> Fictional fixture and made-up prices. Bet logging is disabled so your real ledger stays clean — manual price overrides work so you can try the flow.</div>';
    }

    if (!ev.hasSharp) {
      html += '<div class="note warn"><b>No sharp line.</b> None of Pinnacle, Betfair Exchange or Smarkets priced this match in the snapshot, so there is no fair line and no EV to calculate. The right call is to pass.</div>';
      html += pricesSeenHtml(ev);
      html += '<p class="sheetfoot">No sharp price means no edge can be measured here. Never guess a fair line from soft bookmakers alone.</p>';
      body.innerHTML = html;
      body.scrollTop = 0;
      return;
    }

    const anyManual = an.outcomes.some((o) => o.source === "yours");
    if (!ev.ladbrokes.present && !anyManual) {
      html += '<div class="note info"><b>No Ladbrokes price in this snapshot.</b> Type the price you can get at Ladbrokes below and Edge Finder will work out the EV against the same sharp fair line.</div>';
    } else if (anyManual) {
      html += '<div class="note info"><b>YOURS.</b> A price you typed in replaces the API price for that outcome — the EV, Kelly stake and any logged bet use your figure.</div>';
    }

    html += '<div class="oblock">' + an.outcomes.map((o) => outcomeBlockHtml(ev, an, o, avail)).join("") + "</div>";
    html += manualBlockHtml(ev);
    html += sharpTableHtml(ev);
    html += otherBooksHtml(ev);
    html += '<p class="sheetfoot">A positive EV is an estimate against a sharp consensus, not a prediction. Prices move in seconds — check the price at Ladbrokes before staking. 18+.</p>';

    body.innerHTML = html;
    body.scrollTop = prevScroll;
  }

  function setManualPrice(evId, key, rawValue) {
    const raw = String(rawValue == null ? "" : rawValue).trim();
    const cur = S.manualPrices[evId] ? Object.assign({}, S.manualPrices[evId]) : {};
    if (raw === "") {
      delete cur[key];
      delete cur.at;
      if (cur.h == null && cur.d == null && cur.a == null) delete S.manualPrices[evId];
      else { cur.at = Date.now(); S.manualPrices[evId] = cur; }
      saveState();
      renderAll();
      if (ui.fxId === evId) renderFixtureSheet(true);
      return;
    }
    const n = Number(raw);
    if (!E.validOdds(n)) {
      showToast("Enter decimal odds above 1.01 — for example 2.30.");
      renderAll();
      if (ui.fxId === evId) renderFixtureSheet(true);
      return;
    }
    cur[key] = n;
    cur.at = Date.now();
    S.manualPrices[evId] = cur;
    saveState();
    renderAll();
    if (ui.fxId === evId) renderFixtureSheet(true);
    showToast("Price saved — EV recalculated.");
  }

  function clearManualPrices(evId) {
    if (!S.manualPrices[evId]) return;
    delete S.manualPrices[evId];
    saveState();
    renderAll();
    if (ui.fxId === evId) renderFixtureSheet(true);
    showToast("Override cleared — API prices restored.");
  }

  /* -------------------------------------------------------------- log sheet */

  function openLog(eventId, idx) {
    if (ui.connecting || ui.refreshing) return;
    const ev = findBoardEvent(eventId);
    if (!ev) return;
    const an = E.analyzeEvent(ev, S.manualPrices[ev.id], config());
    const o = an.outcomes[idx];
    if (!o) return;
    const avail = E.ledgerStats(S.bets, S.settings.openingBank).availableBank;
    const why = logBlockReason(ev, o, avail);
    if (why) { showToast(why); return; }

    ui.log = { eventId, idx };
    const overlay = $("logOverlay");
    overlay.hidden = false;
    updateModalOpen();
    $("logTitle").textContent = o.pick + " · " + o.name;
    $("logSub").textContent = ev.homeTeam + " v " + ev.awayTeam + " · " + ev.league;

    const body = $("logBody");
    body.innerHTML =
      '<div class="levent"><span class="opickbadge">' + esc(o.pick) + "</span><div><b>" + esc(o.name) + "</b><small>" +
        esc(ev.homeTeam) + " v " + esc(ev.awayTeam) + " · fair " + fmtOdds(o.fairOdds) + " (" + (o.fairProb * 100).toFixed(1) + "%) · " +
        (o.source === "yours" ? "your price" : "Ladbrokes price") + "</small></div></div>" +
      '<div class="field2">' +
        '<label class="field"><span>Stake <small>max ' + gbp(avail) + '</small></span><div class="inputwrap"><span>£</span>' +
          '<input id="logStake" type="number" inputmode="decimal" step="0.01" min="0.01" max="' + avail.toFixed(2) + '" value="' + o.kelly.stake.toFixed(2) + '"></div></label>' +
        '<label class="field"><span>Odds taken</span>' +
          '<input id="logOdds" type="number" inputmode="decimal" step="0.01" min="1.02" value="' + fmtOdds(o.price) + '"></label>' +
      "</div>" +
      '<div class="calcbox" id="logCalc"></div>' +
      '<button class="primary" id="logConfirm" data-act="log-confirm">Log bet</button>' +
      '<p class="fine">This records the bet in this browser only — place it yourself at Ladbrokes. Only +EV singles at or above your +' + S.settings.minEv + '% threshold can be logged.</p>';

    const stakeEl = $("logStake"), oddsEl = $("logOdds");
    if (stakeEl) stakeEl.addEventListener("input", updateLogCalc);
    if (oddsEl) oddsEl.addEventListener("input", updateLogCalc);
    updateLogCalc();
    if (stakeEl) { stakeEl.focus(); stakeEl.select(); }
  }

  function closeLog() {
    ui.log = null;
    $("logOverlay").hidden = true;
    updateModalOpen();
  }

  function readLogValues() {
    const oddsEl = $("logOdds"), stakeEl = $("logStake");
    const oddsRaw = oddsEl ? parseFloat(oddsEl.value) : NaN;
    const stakeRaw = stakeEl ? parseFloat(stakeEl.value) : NaN;
    const odds = Number.isFinite(oddsRaw) ? E.round2(oddsRaw) : NaN;
    const stake = Number.isFinite(stakeRaw) ? Math.floor(stakeRaw * 100 + 1e-9) / 100 : NaN;
    return { odds, stake };
  }

  function updateLogCalc() {
    if (!ui.log) return;
    const ev = findBoardEvent(ui.log.eventId);
    const calc = $("logCalc"), btn = $("logConfirm");
    if (!ev || !calc || !btn) return;
    const avail = E.ledgerStats(S.bets, S.settings.openingBank).availableBank;
    const an = E.analyzeEvent(ev, S.manualPrices[ev.id], config());
    const o = an.outcomes[ui.log.idx];
    if (!o) return;
    const { odds, stake } = readLogValues();
    const p = o.fairProb;
    const evVal = E.validOdds(odds) ? p * odds - 1 : null;
    const evPct = evVal != null ? evVal * 100 : null;
    const evOk = evPct != null && evPct > 0 && evPct >= S.settings.minEv;
    const stakeOk = Number.isFinite(stake) && stake > 0 && stake <= avail + 1e-9;
    const baseWhy = logBlockReason(ev, o, avail);
    const warns = [];

    if (!E.validOdds(odds)) {
      warns.push("Enter decimal odds above 1.01.");
    } else if (!evOk) {
      if (evPct > 0) warns.push("At " + fmtOdds(odds) + " the edge is " + signed(evPct, 1, "%") + " — below your +" + S.settings.minEv + "% threshold. Raise the odds or pass.");
      else warns.push("At " + fmtOdds(odds) + " there is no edge (" + signed(evPct, 1, "%") + " EV). This isn't a value bet.");
    }
    if (!Number.isFinite(stake) || stake <= 0) warns.push("Enter a stake above £0.00.");
    else if (stake > avail + 1e-9) warns.push("That's more than your available bankroll of " + gbp(avail) + " — enter a smaller stake.");
    if (baseWhy && !warns.length) warns.push(baseWhy);
    else if (baseWhy === "Already logged as an active bet.") warns.push(baseWhy);

    let html = "";
    if (E.validOdds(odds)) {
      const sug = E.kelly(Math.max(0, avail), p, odds, S.settings.kellyPct, S.settings.maxStakePct);
      const evCls = evOk ? "pos" : evPct != null && evPct > 0 ? "amber" : "neg";
      html += '<div class="calcrow"><span>Sharp fair odds</span><b>' + fmtOdds(o.fairOdds) + " <span class=\"dim\">(" + (p * 100).toFixed(1) + "%)</span></b></div>";
      html += '<div class="calcrow"><span>EV at this price</span><b class="' + evCls + '">' + signed(evPct, 1, "%") + "</b></div>";
      html += '<div class="calcrow"><span>Kelly suggestion</span><b>' + gbp(sug.stake) + (sug.capped ? ' <span class="dim">(capped ' + S.settings.maxStakePct + '%)</span>' : "") + "</b></div>";
      if (Number.isFinite(stake) && stake > 0) {
        const pct = avail > 0 ? (stake / avail * 100).toFixed(2) + "% of " + gbp(avail) : "—";
        html += '<div class="calcrow"><span>Stake vs available bank</span><b>' + pct + "</b></div>";
        html += '<div class="calcrow"><span>Profit if won</span><b class="pos">+' + gbp(E.round2(stake * (odds - 1))) + "</b></div>";
        html += '<div class="calcrow"><span>If lost</span><b class="neg">−' + gbp(stake) + "</b></div>";
      }
    }
    if (warns.length) html += warns.map((w) => '<div class="warnline">' + esc(w) + "</div>").join("");
    calc.innerHTML = html;
    btn.disabled = !(evOk && stakeOk && !baseWhy);
  }

  function confirmLog() {
    if (!ui.log) return;
    const ev = findBoardEvent(ui.log.eventId);
    if (!ev) { closeLog(); return; }
    const availCfg = config();
    const avail = availCfg.bankroll;
    const an = E.analyzeEvent(ev, S.manualPrices[ev.id], availCfg);
    const o = an.outcomes[ui.log.idx];
    if (!o) { closeLog(); return; }
    const { odds, stake } = readLogValues();
    if (!E.validOdds(odds)) { showToast("Enter decimal odds above 1.01."); updateLogCalc(); return; }
    const evVal = o.fairProb * odds - 1;
    if (!(evVal > 0 && evVal * 100 >= S.settings.minEv)) {
      showToast("At those odds the edge is below your threshold — this can't be logged.");
      updateLogCalc();
      return;
    }
    const baseWhy = logBlockReason(ev, o, avail);
    if (baseWhy) { showToast(baseWhy); return; }
    if (!Number.isFinite(stake) || stake <= 0) { showToast("Enter a stake above £0.00."); updateLogCalc(); return; }
    if (stake > avail + 1e-9) { showToast("Stake is more than your available bankroll."); updateLogCalc(); return; }
    if (findActiveBet(ev.id, o.idx)) { showToast("You already have an active bet on this selection."); return; }

    const now = Date.now();
    const bet = {
      id: "b" + now.toString(36) + Math.random().toString(36).slice(2, 6),
      eventId: ev.id,
      sportKey: ev.sportKey,
      league: ev.league,
      homeTeam: ev.homeTeam,
      awayTeam: ev.awayTeam,
      commenceMs: ev.commenceMs,
      commence: ev.commence,
      selection: { idx: o.idx, key: o.key, pick: o.pick, name: o.name },
      sideName: o.sideName,
      oddsTaken: odds,
      stake: stake,
      fairProbAtBet: o.fairProb,
      sharpFairOddsAtBet: o.fairOdds,
      evAtBet: evVal,
      priceSource: o.source,
      createdAt: now,
      status: "active",
      result: null,
      closingFairOdds: null,
      closingSource: null,
      clv: null,
      settledAt: null,
      lastSeen: { fairOdds: o.fairOdds, fairProb: o.fairProb, at: now },
    };
    S.bets.push(bet);
    saveState();
    $("logOverlay").hidden = true;
    ui.log = null;
    updateModalOpen();
    renderAll();
    if (ui.fxId) renderFixtureSheet(true);
    showToast("Bet logged — " + gbp(stake) + " on " + o.name + " at " + fmtOdds(odds) + ".");
  }

  /* ----------------------------------------------------------- settle sheet */

  function proxyStringFor(bet) {
    if (!bet || !bet.lastSeen || !E.validOdds(bet.lastSeen.fairOdds)) return "";
    return Number(bet.lastSeen.fairOdds).toFixed(3);
  }

  function openSettle(betId) {
    const bet = S.bets.find((b) => b && b.id === betId);
    if (!bet || bet.status !== "active") return;
    if (ui.log) closeLog();
    ui.settle = { id: betId, result: "won" };
    const overlay = $("settleOverlay");
    overlay.hidden = false;
    updateModalOpen();
    $("settleTitle").textContent = bet.selection.pick + " · " + bet.selection.name;
    $("settleSub").textContent = bet.homeTeam + " v " + bet.awayTeam + " · " + gbp(bet.stake) + " @ " + fmtOdds(bet.oddsTaken);

    const proxy = proxyStringFor(bet);
    const help = proxy
      ? "Last sharp fair line seen <b>" + fmtDateTime(bet.lastSeen.at) + "</b> was <b>" + fmtOdds(bet.lastSeen.fairOdds, 3) + "</b> — pre-filled as a closing proxy. Edit it to your true closing no-vig fair odds, or clear the field to skip CLV."
      : "No sharp closing fair odds were captured before kick-off. Enter decimal closing fair odds if you have them, or leave the field blank to settle without CLV.";

    $("settleBody").innerHTML =
      '<div class="levent"><span class="opickbadge">' + esc(bet.selection.pick) + "</span><div><b>" + esc(bet.selection.name) + "</b><small>" +
        esc(bet.homeTeam) + " v " + esc(bet.awayTeam) + " · " + esc(bet.league) + " · EV at bet " + signed((bet.evAtBet || 0) * 100, 1, "%") + "</small></div></div>" +
      '<div class="seg" id="settleSeg">' +
        '<button class="segbtn on" data-act="settle-result" data-result="won">Won</button>' +
        '<button class="segbtn" data-act="settle-result" data-result="lost">Lost</button>' +
        '<button class="segbtn" data-act="settle-result" data-result="void">Void</button>' +
      "</div>" +
      '<label class="field"><span>Closing sharp fair odds <small>optional</small></span>' +
        '<input id="settleClosing" type="number" inputmode="decimal" step="0.001" min="1.02" placeholder="e.g. 2.150" value="' + esc(proxy) + '"></label>' +
      '<p class="lgmeta">' + help + "</p>" +
      '<div class="calcbox" id="settleCalc"></div>' +
      '<button class="primary" id="settleConfirm" data-act="settle-confirm">Settle bet</button>' +
      '<p class="fine">Settling only updates your local ledger. CLV = odds taken ÷ closing fair odds − 1. A void returns the stake and is excluded from ROI.</p>';

    const input = $("settleClosing");
    if (input) input.addEventListener("input", updateSettleCalc);
    updateSettleCalc();
  }

  function closeSettle() {
    ui.settle = null;
    $("settleOverlay").hidden = true;
    updateModalOpen();
  }

  function updateSettleCalc() {
    if (!ui.settle) return;
    const bet = S.bets.find((b) => b && b.id === ui.settle.id);
    const calc = $("settleCalc"), btn = $("settleConfirm"), seg = $("settleSeg");
    if (!bet || !calc || !btn) return;
    const result = ui.settle.result;
    if (seg) seg.querySelectorAll("button[data-result]").forEach((b) => b.classList.toggle("on", b.getAttribute("data-result") === result));

    const profit = E.profitFor(result, bet.stake, bet.oddsTaken);
    const raw = ($("settleClosing") ? $("settleClosing").value : "").trim();
    let closing = null, closingOk = true, err = "";
    if (raw !== "") {
      closing = Number(raw);
      if (!E.validOdds(closing)) {
        closingOk = false;
        err = "Closing fair odds must be decimal odds above 1.01 — fix the figure or clear the field to skip CLV.";
      }
    }

    let html = "";
    if (result === "won") {
      html += '<div class="calcrow"><span>Result</span><b class="pos">Won</b></div>';
      html += '<div class="calcrow"><span>Profit</span><b class="pos">+' + gbp(profit) + "</b></div>";
      html += '<div class="calcrow"><span>Total returned</span><b>' + gbp(E.round2(bet.stake + profit)) + "</b></div>";
    } else if (result === "lost") {
      html += '<div class="calcrow"><span>Result</span><b class="neg">Lost</b></div>';
      html += '<div class="calcrow"><span>Profit</span><b class="neg">−' + gbp(bet.stake) + "</b></div>";
    } else {
      html += '<div class="calcrow"><span>Result</span><b>Void</b></div>';
      html += '<div class="calcrow"><span>Profit</span><b>£0.00</b></div>';
      html += '<div class="calcrow"><span>Stake returned</span><b>' + gbp(bet.stake) + "</b></div>";
    }

    if (err) {
      html += '<div class="warnline">' + esc(err) + "</div>";
    } else if (closing != null) {
      const c = E.clvFor(bet.oddsTaken, closing);
      const clv = c ? c.clv : null;
      const proxy = proxyStringFor(bet);
      const auto = proxy !== "" && Math.abs(closing - Number(proxy)) < 1e-9;
      const clvCls = clv == null ? "" : clv > 0 ? "pos" : clv < 0 ? "neg" : "";
      html += '<div class="calcrow"><span>Closing fair odds</span><b>' + fmtOdds(closing, 3) + "</b></div>";
      html += '<div class="calcrow"><span>Closing fair probability</span><b>' + (100 / closing).toFixed(1) + "%</b></div>";
      html += '<div class="calcrow"><span>Closing-line value</span><b class="' + clvCls + '">' + (clv != null ? signed(clv * 100, 1, "%") : "—") + "</b></div>";
      if (clv != null) {
        const verdict = clv > 0 ? "You beat the closing fair line." : clv < 0 ? "You took a shorter price than the closing fair line." : "You matched the closing fair line.";
        html += '<div class="' + clvCls + '" style="margin-top:4px">' + verdict + ' <span class="dim">Source: ' + (auto ? "auto proxy (last sharp line seen)" : "your closing figure") + ".</span></div>";
      }
    } else if (closingOk) {
      html += '<div class="dim" style="margin-top:4px">No closing fair odds — CLV will not be recorded for this bet.</div>';
    }
    calc.innerHTML = html;
    btn.disabled = !closingOk;
  }

  function confirmSettle() {
    if (!ui.settle) return;
    const bet = S.bets.find((b) => b && b.id === ui.settle.id);
    if (!bet || bet.status !== "active") { closeSettle(); return; }
    const raw = ($("settleClosing") ? $("settleClosing").value : "").trim();
    let closing = null;
    if (raw !== "") {
      closing = Number(raw);
      if (!E.validOdds(closing)) { updateSettleCalc(); return; }
    }
    const result = ui.settle.result;
    if (["won", "lost", "void"].indexOf(result) < 0) return;
    const proxy = proxyStringFor(bet);
    const auto = closing != null && proxy !== "" && Math.abs(closing - Number(proxy)) < 1e-9;
    const c = closing != null ? E.clvFor(bet.oddsTaken, closing) : null;
    bet.status = "settled";
    bet.result = result;
    bet.settledAt = Date.now();
    bet.closingFairOdds = closing;
    bet.closingSource = closing == null ? null : auto ? "auto" : "manual";
    bet.clv = c ? c.clv : null;
    saveState();
    closeSettle();
    renderAll();
    const profit = E.profitFor(result, bet.stake, bet.oddsTaken);
    let msg = result === "won" ? "Settled: won +" + gbp(profit)
      : result === "lost" ? "Settled: lost −" + gbp(bet.stake)
      : "Settled: void — stake returned";
    if (bet.clv != null) msg += " · CLV " + signed(bet.clv * 100, 1, "%");
    showToast(msg);
  }

  function reopenBet(betId) {
    const bet = S.bets.find((b) => b && b.id === betId);
    if (!bet || bet.status !== "settled") return;
    bet.status = "active";
    bet.result = null;
    bet.settledAt = null;
    bet.closingFairOdds = null;
    bet.closingSource = null;
    bet.clv = null;
    if (ui.betFilter === "settled") ui.betFilter = "active";
    saveState();
    renderAll();
    showToast("Bet reopened as active.");
  }

  function deleteBet(betId) {
    const bet = S.bets.find((b) => b && b.id === betId);
    if (!bet) return;
    if (!window.confirm("Delete this bet? This cannot be undone.")) return;
    S.bets = S.bets.filter((b) => b.id !== betId);
    saveState();
    renderAll();
    showToast("Bet deleted.");
  }

  /* ---------------------------------------------------------------- bets tab */

  function statTile(label, value, small, cls) {
    return '<div class="stat"><span>' + esc(label) + '</span><b class="' + (cls || "") + '">' + esc(value) + "</b><small>" + esc(small) + "</small></div>";
  }

  function sortedBets(filter) {
    const active = S.bets.filter((b) => b && b.status === "active").sort((a, b) => (a.commenceMs || 0) - (b.commenceMs || 0) || (a.createdAt || 0) - (b.createdAt || 0));
    const settled = S.bets.filter((b) => b && b.status === "settled").sort((a, b) => (b.settledAt || 0) - (a.settledAt || 0));
    if (filter === "active") return active;
    if (filter === "settled") return settled;
    return active.concat(settled);
  }

  function betCardHtml(b, now) {
    const settled = b.status === "settled";
    const sel = b.selection || { pick: "?", name: "Selection" };
    const oddsTaken = Number(b.oddsTaken) || 0;
    const stake = Number(b.stake) || 0;
    const evAtBet = b.evAtBet;
    const result = b.result;
    const badgeText = settled ? String(result || "settled").toUpperCase() : "ACTIVE";
    const badgeCls = settled ? (result || "") : "active";
    const profit = settled ? E.profitFor(result, stake, oddsTaken) : null;

    let midLabel, midVal, midCls = "";
    if (settled) {
      midLabel = "Profit";
      midVal = gbpSigned(profit);
      midCls = profit > 0 ? "pos" : profit < 0 ? "neg" : "";
    } else {
      midLabel = "To return";
      midVal = gbp(E.round2(stake * oddsTaken));
    }

    let note = "";
    if (!settled) {
      const kickTxt = fmtKickoff(b.commenceMs, now);
      const passed = b.commenceMs <= now;
      if (b.lastSeen && E.validOdds(b.lastSeen.fairOdds)) {
        const c = E.clvFor(oddsTaken, b.lastSeen.fairOdds);
        const clv = c ? c.clv : null;
        const cls = clv == null ? "" : clv > 0 ? "pos" : clv < 0 ? "neg" : "amber";
        note = (passed ? "Kick-off passed (" + esc(kickTxt) + ") — settle the result. " : "Kick-off " + esc(kickTxt) + " · ") +
          "Provisional CLV <b class=\"" + cls + "\">" + (clv != null ? signed(clv * 100, 1, "%") : "—") + "</b> vs last sharp fair line <b>" +
          fmtOdds(b.lastSeen.fairOdds, 2) + "</b> <span class=\"dim\">(seen " + esc(relTime(b.lastSeen.at, now)) + ")</span>.";
      } else {
        note = (passed ? "Kick-off passed (" + esc(kickTxt) + ") — settle the result. " : "Kick-off " + esc(kickTxt) + ". ") +
          "No sharp closing line captured yet — refresh while the match is still pre-kick-off to track it.";
      }
    } else {
      const settledTxt = b.settledAt ? fmtDateTime(b.settledAt) : "—";
      const voidTxt = result === "void" ? "Void — stake returned, excluded from ROI. " : "";
      if (b.clv != null && E.validOdds(b.closingFairOdds)) {
        const cls = b.clv > 0 ? "pos" : b.clv < 0 ? "neg" : "";
        const srcTxt = b.closingSource === "auto" ? "auto proxy — last sharp line seen" : "your closing figure";
        note = voidTxt + "CLV <b class=\"" + cls + "\">" + signed(b.clv * 100, 1, "%") + "</b> · closing fair <b>" + fmtOdds(b.closingFairOdds, 3) +
          '</b> <span class="dim">(' + srcTxt + ")</span> · settled " + esc(settledTxt) + ".";
      } else {
        note = voidTxt + "No closing fair odds recorded — CLV not tracked for this bet. Settled " + esc(settledTxt) + ".";
      }
    }

    const srcTag = b.priceSource === "yours" ? ' <span class="tag mint">your price</span>' : "";
    let foot;
    if (settled) {
      foot = '<div class="betfoot"><button class="btn ghost" data-act="reopen-bet" data-id="' + esc(b.id) + '">Reopen</button>' +
        '<button class="btn danger" data-act="delete-bet" data-id="' + esc(b.id) + '">Delete</button></div>';
    } else {
      foot = '<div class="betfoot"><button class="btn ghost" data-act="open-settle" data-id="' + esc(b.id) + '">Settle bet</button>' +
        '<button class="btn danger" data-act="delete-bet" data-id="' + esc(b.id) + '">Delete</button></div>';
    }

    return '<article class="bet' + (settled ? " settled" : "") + '" data-bet-id="' + esc(b.id) + '">' +
      '<div class="bethead"><span class="betleague">' + esc(b.league || "Football") + '</span><span class="rbadge ' + esc(badgeCls) + '">' + esc(badgeText) + "</span></div>" +
      '<div class="betteams">' + esc(b.homeTeam) + " v " + esc(b.awayTeam) + "</div>" +
      '<div class="betpickrow"><span class="opickbadge">' + esc(sel.pick) + '</span><span class="sel">' + esc(sel.name) + srcTag + '</span><span class="odds">' + fmtOdds(oddsTaken) + "</span></div>" +
      '<div class="betgrid">' +
        '<div><span>Stake</span><b>' + gbp(stake) + "</b></div>" +
        "<div><span>" + midLabel + '</span><b class="' + midCls + '">' + midVal + "</b></div>" +
        '<div><span>EV at bet</span><b class="' + (evAtBet != null && evAtBet > 0 ? "pos" : "") + '">' + (evAtBet != null ? signed(evAtBet * 100, 1, "%") : "—") + "</b></div>" +
      "</div>" +
      '<div class="betnote">' + note + "</div>" +
      foot +
      "</article>";
  }

  function renderBets() {
    const now = Date.now();
    const stats = E.ledgerStats(S.bets, S.settings.openingBank);

    /* bankroll hero */
    const pnlCls = stats.settledProfit > 0 ? "pos" : stats.settledProfit < 0 ? "neg" : "";
    const pendingLine = stats.pendingStakes > 0
      ? gbp(stats.pendingStakes) + " pending in " + stats.active + " active " + plural(stats.active, "bet")
      : "no pending stakes";
    $("bankHero").innerHTML =
      '<div class="cardhead"><span class="eyebrow">Available bankroll</span>' +
        '<button class="btn ghost sm" data-act="export-csv"' + (S.bets.length === 0 ? " disabled" : "") + ">Export CSV</button></div>" +
      '<div class="bankbig' + (stats.availableBank < 0 ? " neg" : "") + '">' + gbp(stats.availableBank) + "</div>" +
      '<div class="bankline">Opening <b>' + gbp(stats.openingBank) + "</b> · realised <b class=\"" + pnlCls + "\">" + gbp(stats.realizedBank) + "</b> · " + esc(pendingLine) + "</div>" +
      '<div class="bankchips">' +
        '<span class="bankchip">' + stats.active + " active</span>" +
        '<span class="bankchip">' + stats.settled + " settled</span>" +
        '<span class="bankchip">Threshold +' + esc(S.settings.minEv) + "% EV</span>" +
        '<span class="bankchip">' + esc(kellyLabel(S.settings.kellyPct)) + " · cap " + esc(S.settings.maxStakePct) + "%</span>" +
      "</div>";

    /* six stat tiles */
    const recSmall = stats.settled > 0
      ? stats.settled + " settled" + (stats.winRate != null ? " · " + (stats.winRate * 100).toFixed(1) + "% win" : "")
      : "no settled bets yet";
    const plSmall = stats.settled > 0 ? "on settled bets" : "nothing settled yet";
    const roiSmall = stats.turnover > 0 ? "turnover " + gbp(stats.turnover) : "no decided turnover";
    const evSmall = stats.settled > 0 ? "decided settled bets" : "no decided bets yet";
    const clvSmall = stats.clvCount > 0 ? stats.clvCount + " with closing odds" : "no closing odds yet";
    const beatSmall = stats.clvCount > 0 ? stats.beatClose + " of " + stats.clvCount + " beat close" : "no closing odds yet";
    $("betStats").innerHTML =
      statTile("Record W–L–V", stats.won + "–" + stats.lost + "–" + stats.void, recSmall, "") +
      statTile("Settled P/L", stats.settled > 0 ? gbpSigned(stats.settledProfit) : "—", plSmall, stats.settled > 0 ? pnlCls : "") +
      statTile("ROI", stats.roi != null ? signed(stats.roi * 100, 1, "%") : "—", roiSmall, stats.roi != null ? (stats.roi > 0 ? "pos" : stats.roi < 0 ? "neg" : "") : "") +
      statTile("Avg EV at bet", stats.avgEv != null ? signed(stats.avgEv * 100, 1, "%") : "—", evSmall, stats.avgEv != null ? (stats.avgEv > 0 ? "pos" : stats.avgEv < 0 ? "neg" : "") : "") +
      statTile("Avg CLV", stats.avgClv != null ? signed(stats.avgClv * 100, 1, "%") : "—", clvSmall, stats.avgClv != null ? (stats.avgClv > 0 ? "pos" : stats.avgClv < 0 ? "neg" : "") : "") +
      statTile("Beat close", stats.beatClosePct != null ? (stats.beatClosePct * 100).toFixed(1) + "%" : "—", beatSmall, stats.beatClosePct != null ? (stats.beatClosePct >= 0.5 ? "pos" : "") : "");

    /* filters */
    const filters = [
      { key: "active", label: "Active", n: stats.active },
      { key: "settled", label: "Settled", n: stats.settled },
      { key: "all", label: "All", n: S.bets.length },
    ];
    if (["active", "settled", "all"].indexOf(ui.betFilter) < 0) ui.betFilter = "all";
    $("betFilters").innerHTML = filters.map((f) =>
      '<button class="fchip' + (ui.betFilter === f.key ? " on" : "") + '" data-act="bet-filter" data-filter="' + f.key + '">' +
      f.label + " (" + f.n + ")</button>"
    ).join("");

    /* list */
    const listEl = $("betList");
    if (!S.bets.length) {
      listEl.innerHTML = '<div class="card emptycard">' +
        '<span class="eicon">' + icon("flag") + "</span>" +
        "<h3>No bets logged yet</h3>" +
        "<p>When a price clears your +" + esc(S.settings.minEv) + "% EV threshold, open the fixture, check the maths and log the bet. Only flagged +EV singles can be logged — never accas or loss-chasing.</p>" +
        '<button class="primary sm" data-act="go-value">Open Value board</button>' +
        "</div>";
      return;
    }
    const list = sortedBets(ui.betFilter);
    if (!list.length) {
      let e;
      if (ui.betFilter === "active") {
        e = {
          icon: "flag",
          title: "No active bets",
          body: "Everything you've logged is settled. Check the Value board for fresh prices, or review your settled record.",
          buttons: '<div class="btnrow"><button class="btn ghost sm" data-act="bet-filter" data-filter="settled">Show settled</button><button class="btn ghost sm" data-act="go-value">Value board</button></div>',
        };
      } else {
        e = {
          icon: "flag",
          title: "No settled bets yet",
          body: "Active bets land here once you settle them. Beating the closing line over a large sample is the evidence that matters.",
          buttons: '<div class="btnrow"><button class="btn ghost sm" data-act="bet-filter" data-filter="active">Show active</button><button class="btn ghost sm" data-act="go-value">Value board</button></div>',
        };
      }
      listEl.innerHTML = '<div class="card emptycard">' + emptyCardHtml(e) + "</div>";
      return;
    }
    listEl.innerHTML = list.map((b) => betCardHtml(b, now)).join("");
  }

  function exportCsv() {
    if (!S.bets.length) { showToast("No bets to export yet."); return; }
    const csv = E.betsToCsv(S.bets);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const d = new Date();
    const a = document.createElement("a");
    a.href = url;
    a.download = "edge-finder-bets-" + d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + ".csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    showToast("CSV exported — " + S.bets.length + " " + plural(S.bets.length, "bet") + ".");
  }

  /* --------------------------------------------------------------- setup tab */

  function renderKeyCard() {
    const el = $("keyCard");
    const hasKey = !!S.apiKey;
    if (!hasKey || ui.editingKey) {
      const busy = ui.connecting;
      const err = ui.keyFormError || "";
      el.innerHTML =
        '<div class="cardhead"><span class="eyebrow">The Odds API key</span><span class="badge' + (hasKey ? "" : " amber") + '">' + (hasKey ? "change key" : "needed for live odds") + "</span></div>" +
        '<h3 class="cardtitle">' + (hasKey ? "Enter a new key" : "Connect your key") + "</h3>" +
        '<p class="lgmeta" style="margin-top:0">The Odds API gives you <b>500 free credits a month</b> — no card needed. Getting a key takes about a minute.</p>' +
        '<label class="fieldlabel" for="keyInput">API key</label>' +
        '<input id="keyInput" class="keyinput" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Paste your The Odds API key">' +
        '<div id="keyFormError" class="formerr"' + (err ? "" : " hidden") + ">" + esc(err) + "</div>" +
        '<button class="primary" id="keyConnectBtn" data-act="connect-key"' + (busy ? " disabled" : "") + ">" + (busy ? "Verifying key…" : "Verify key & load leagues") + "</button>" +
        (hasKey ? '<button class="btn ghost" style="width:100%;margin-top:8px" data-act="key-cancel"' + (busy ? " disabled" : "") + ">Cancel</button>" : "") +
        '<p class="fine left">Free key: <a class="link" href="https://the-odds-api.com/#get-access" target="_blank" rel="noopener">the-odds-api.com → get access ↗</a>. Your key is stored only in this browser and sent only to <b>api.the-odds-api.com</b>. Changing key clears the cached board.</p>';
      return;
    }
    el.innerHTML =
      '<div class="cardhead"><span class="eyebrow">The Odds API key</span><span class="badge">stored locally</span></div>' +
      '<h3 class="cardtitle">Key connected</h3>' +
      '<div class="formok"><span class="dot"></span>' + (S.keyVerifiedAt ? "Verified " + esc(relTime(S.keyVerifiedAt)) : "Not verified yet") + "</div>" +
      '<p class="lgmeta">Key <b>' + esc(maskKey(S.apiKey)) + "</b> · saved only in this browser and sent only to api.the-odds-api.com.</p>" +
      (S.keyError ? '<div class="formerr">' + esc(S.keyError) + "</div>" : "") +
      '<div class="keyrow">' +
        '<button class="btn ghost" data-act="key-verify"' + (ui.connecting || ui.refreshing ? " disabled" : "") + ">" + (ui.connecting ? "Verifying…" : "Verify key") + "</button>" +
        '<button class="btn ghost" data-act="key-edit"' + (ui.connecting || ui.refreshing ? " disabled" : "") + ">Change key</button>" +
      "</div>" +
      '<button class="btn danger" style="width:100%;margin-top:7px" data-act="key-remove"' + (ui.connecting || ui.refreshing ? " disabled" : "") + ">Remove key</button>";
  }

  function renderQuotaCard() {
    const el = $("quotaCard");
    if (!S.apiKey) {
      el.innerHTML =
        '<div class="cardhead"><span class="eyebrow">API quota</span><span class="badge">0 credits to browse</span></div>' +
        '<h3 class="cardtitle">Credits</h3>' +
        '<p class="lgmeta" style="margin-top:0">Connect your key to load your credit balance. The league list is <b>free</b>; each selected league costs <b>1 credit</b> every time you refresh odds.</p>';
      return;
    }
    const q = S.quota;
    const rem = q.remaining;
    const n = S.selectedLeagues.length;
    const low = rem != null && (rem <= 20 || (n > 0 && rem < n));
    const badge = low ? (rem <= 0 ? "no credits left" : "running low") : "free tier: 500 / month";
    const bigCls = rem != null && rem <= 0 ? "neg" : low ? "amber" : "";
    const lastBatch = S.lastBatchCost != null
      ? S.lastBatchCost + " " + plural(S.lastBatchCost, "credit") + (S.lastBatchLeagues && S.lastBatchLeagues !== S.lastBatchCost ? " · " + S.lastBatchLeagues + " leagues attempted" : "")
      : "—";
    el.innerHTML =
      '<div class="cardhead"><span class="eyebrow">API quota</span><span class="badge' + (low ? " amber" : "") + '">' + esc(badge) + "</span></div>" +
      '<div class="quota-big"><b class="' + bigCls + '">' + (rem != null ? fmtInt(rem) : "—") + "</b><span>credits remaining this month</span></div>" +
      '<div class="kv"><span>Credits used</span><b>' + (q.used != null ? fmtInt(q.used) : "—") + "</b></div>" +
      '<div class="kv"><span>Credits per full refresh</span><b>' + (n > 0 ? n + " " + plural(n, "credit") + " (" + n + " " + plural(n, "league") + ")" : "—") + "</b></div>" +
      '<div class="kv"><span>Last refresh used</span><b>' + esc(lastBatch) + "</b></div>" +
      '<div class="kv"><span>Quota updated</span><b>' + (q.updatedAt ? fmtDateTime(q.updatedAt) : "—") + "</b></div>" +
      (rem == null
        ? '<p class="lgmeta">Quota headers haven\'t been reported yet. Tap refresh odds once and the balance will load here.</p>'
        : rem <= 0
          ? '<p class="lgmeta neg">No credits left this month. The free quota resets at the start of your next billing month — until then, live refresh is paused.</p>'
          : n > 0 && rem < n
            ? '<p class="lgmeta amber">Only ' + fmtInt(rem) + " " + plural(rem, "credit") + " left — not enough for all " + n + " selected leagues. Reduce leagues in the card below.</p>"
            : low ? '<p class="lgmeta amber">Running low on credits. Fewer leagues per refresh stretches the quota further.</p>' : "");
  }

  function renderLeagueCard() {
    const el = $("leagueCard");
    const sports = S.sports || [];
    const sel = S.selectedLeagues || [];
    const cost = sel.length;
    if (!S.apiKey) {
      el.innerHTML =
        '<div class="cardhead"><span class="eyebrow">Leagues to scan</span><span class="badge">0 credits to browse</span></div>' +
        '<h3 class="cardtitle">Pick leagues after connecting</h3>' +
        '<p class="lgmeta" style="margin-top:0">Your API key unlocks the soccer league list from The Odds API. The league list itself is <b>free</b> — credits are only spent when you refresh odds.</p>';
      return;
    }
    if (!sports.length) {
      el.innerHTML =
        '<div class="cardhead"><span class="eyebrow">Leagues to scan</span><span class="badge amber">not loaded</span></div>' +
        '<h3 class="cardtitle">Load soccer leagues</h3>' +
        '<p class="lgmeta" style="margin-top:0">No league list is loaded yet. Fetch it from The Odds API — this call costs <b>0 credits</b>.</p>' +
        '<button class="primary" data-act="reload-sports"' + (ui.connecting ? " disabled" : "") + ">" + (ui.connecting ? "Loading leagues…" : "Load soccer leagues (free)") + "</button>";
      return;
    }
    const ordered = orderedSports(sports);
    const selectedSet = {}, popularSet = {};
    sel.forEach((k) => { selectedSet[k] = true; });
    E.POPULAR_LEAGUES.forEach((k) => { popularSet[k] = true; });
    const defaultVisible = ordered.filter((s) => popularSet[s.key] || selectedSet[s.key]);
    const hiddenCount = ordered.length - defaultVisible.length;
    const visible = ui.showAllLeagues ? ordered : defaultVisible;
    const activeSports = ordered.filter(isActiveSport).length;
    const inactiveCount = ordered.length - activeSports;

    const chips = visible.map((s) => {
      const active = isActiveSport(s);
      const on = !!selectedSet[s.key] && active;
      const small = !active ? "off-season" : on ? "selected · 1 credit" : "1 credit";
      return '<button class="lgchip' + (on ? " on" : "") + (active ? "" : " off") + '" data-act="toggle-league" data-key="' + esc(s.key) + '"' +
        (active ? "" : " disabled") + ' aria-pressed="' + (on ? "true" : "false") + '" title="' + esc(s.description || s.title) + '">' +
        esc(leagueName(s.key, s.title)) + "<small>" + small + "</small></button>";
    }).join("");

    const showToggle = hiddenCount > 0 || ui.showAllLeagues;
    const toggle = showToggle
      ? '<button class="btn ghost sm" style="margin-top:8px" data-act="toggle-showall">' + (ui.showAllLeagues ? "Show popular only" : "Show all " + ordered.length + " soccer leagues") + "</button>"
      : "";

    let meta;
    if (cost === 0) {
      meta = '<span class="amber">Select at least one active league to refresh.</span>';
    } else {
      const perMonth = Math.floor(500 / cost);
      meta = "<b>" + cost + " selected</b> · up to <b>" + cost + " " + plural(cost, "credit") + "</b> per refresh · 500 free credits ≈ <b>" + perMonth + "</b> " + plural(perMonth, "refresh", "refreshes") + " a month.";
      if (cost > 10) meta += " That's a lot of credits — 5–8 leagues is usually plenty.";
    }

    const dirty = selectionDirty();
    const refreshLabel = ui.refreshing ? "Refreshing…" : demo.active ? "Re-roll demo (no credits)" : "Refresh odds now · " + cost + " " + plural(cost, "credit");
    const refreshDisabled = ui.refreshing || ui.connecting || cost === 0;

    el.innerHTML =
      '<div class="cardhead"><span class="eyebrow">Leagues to scan</span><span class="badge' + (cost === 0 ? " amber" : "") + '">' + cost + " selected · " + cost + " " + plural(cost, "credit") + "/refresh</span></div>" +
      '<h3 class="cardtitle">Choose your leagues</h3>' +
      '<div class="lgchips">' + chips + "</div>" +
      toggle +
      '<p class="lgmeta">' + meta + "</p>" +
      (inactiveCount > 0
        ? '<p class="lgmeta">' + activeSports + " active " + plural(activeSports, "league") + " · " + inactiveCount + " off-season " + plural(inactiveCount, "league") + " shown for reference and can't be selected.</p>"
        : "") +
      (dirty ? '<p class="lgmeta amber">League selection changed since the last refresh — refresh to update the board.</p>' : "") +
      '<button class="primary" data-act="refresh-setup"' + (refreshDisabled ? " disabled" : "") + ">" + esc(refreshLabel) + "</button>" +
      '<button class="btn ghost" style="width:100%;margin-top:8px" data-act="reload-sports"' + (ui.connecting || ui.refreshing ? " disabled" : "") + ">" +
        (ui.connecting ? "Reloading league list…" : "Reload league list (free)") + "</button>";
  }

  function selectOptions(list, current) {
    const items = list.slice();
    if (items.indexOf(current) < 0 && current != null) items.push(current);
    return items.map((it) => '<option value="' + esc(it.value) + '"' + (String(it.value) === String(current) ? " selected" : "") + ">" + esc(it.label) + "</option>").join("");
  }

  function stakePreviewHtml() {
    const stats = E.ledgerStats(S.bets, S.settings.openingBank);
    const avail = Math.max(0, stats.availableBank);
    const exEdge = Math.max(5, S.settings.minEv + 1);
    const odds = 2.30;
    const p = (1 + exEdge / 100) / odds;
    if (!(avail > 0)) {
      return "No available bankroll right now (opening " + gbp(S.settings.openingBank) + ", settled " + gbpSigned(stats.settledProfit) +
        ", pending " + gbp(stats.pendingStakes) + "). Stakes stay £0.00 until the bankroll is positive.";
    }
    const k = E.kelly(avail, p, odds, S.settings.kellyPct, S.settings.maxStakePct);
    if (!(k.stake > 0)) {
      return "With <b>" + gbp(avail) + "</b> available, a +" + exEdge + "% edge at 2.30 would round down to a £0.00 stake at this fraction.";
    }
    return "With <b>" + gbp(avail) + "</b> available, a +" + exEdge + "% edge at 2.30 would suggest <b>" + gbp(k.stake) + "</b> (" +
      esc(kellyLabel(S.settings.kellyPct)) + (k.capped ? ", capped at " + esc(S.settings.maxStakePct) + "% of bank" : "") +
      "; " + (k.stake / avail * 100).toFixed(2) + "% of bank).";
  }

  function renderStakeCard() {
    const st = S.settings;
    const minOpts = [
      { value: 2, label: "2% — looser" }, { value: 3, label: "3% — default" },
      { value: 5, label: "5% — selective" }, { value: 8, label: "8% — strict" },
    ];
    const kellyOpts = [
      { value: 10, label: "10% — tenth" }, { value: 25, label: "25% — quarter" },
      { value: 50, label: "50% — half" },
    ];
    const capOpts = [0.5, 1, 2, 3, 5, 10].map((v) => ({ value: v, label: v + "% of bank" }));
    $("stakeCard").innerHTML =
      '<div class="cardhead"><span class="eyebrow">Staking &amp; thresholds</span><span class="badge">singles only</span></div>' +
      '<h3 class="cardtitle">Your rules</h3>' +
      '<div class="setgrid">' +
        '<label class="field"><span>Opening bankroll</span><div class="inputwrap"><span>£</span>' +
          '<input id="setBank" type="number" inputmode="decimal" step="10" min="0" value="' + esc(String(st.openingBank)) + '"></div></label>' +
        '<label class="field"><span>Min EV threshold</span><select id="setMinEv">' + selectOptions(minOpts, st.minEv) + "</select></label>" +
        '<label class="field"><span>Kelly fraction</span><select id="setKelly">' + selectOptions(kellyOpts, st.kellyPct) + "</select></label>" +
        '<label class="field"><span>Max stake per bet</span><select id="setCap">' + selectOptions(capOpts, st.maxStakePct) + "</select></label>" +
      "</div>" +
      '<div class="exbox" id="stakePreview">' + stakePreviewHtml() + "</div>" +
      '<p class="fine left">Available bankroll = opening bank + settled profit − pending stakes. Changing the opening bankroll re-bases the ledger and settled stats; existing bets keep their recorded stake and odds.</p>';
  }

  function renderDataCard() {
    const stats = E.ledgerStats(S.bets, S.settings.openingBank);
    const overrides = Object.keys(S.manualPrices).length;
    $("dataCard").innerHTML =
      '<div class="cardhead"><span class="eyebrow">Data &amp; install</span><span class="badge">this browser only</span></div>' +
      '<h3 class="cardtitle">Your data</h3>' +
      '<div class="kv"><span>Bets logged</span><b>' + S.bets.length + "</b></div>" +
      '<div class="kv"><span>Active bets</span><b>' + stats.active + "</b></div>" +
      '<div class="kv"><span>Settled bets</span><b>' + stats.settled + "</b></div>" +
      '<div class="kv"><span>Manual price overrides</span><b>' + overrides + "</b></div>" +
      '<div class="kv"><span>Last odds refresh</span><b>' + (S.eventsAt ? esc(relTime(S.eventsAt)) : "Never") + "</b></div>" +
      '<ul class="helplist">' +
        "<li><b>Install as an app:</b> iPhone Safari → Share → Add to Home Screen; Android Chrome → menu → Install app (or the download icon in the header when offered).</li>" +
        "<li><b>Privacy:</b> no account and no server. Your key, cached odds and ledger live in this browser's local storage only — clearing site data wipes them.</li>" +
      "</ul>" +
      '<div class="keyrow">' +
        '<button class="btn danger" data-act="reset-ledger">Reset ledger</button>' +
        '<button class="btn danger" data-act="reset-all">Reset everything</button>' +
      "</div>";
  }

  function renderSetup() {
    renderKeyCard();
    renderQuotaCard();
    renderLeagueCard();
    renderStakeCard();
    renderDataCard();
  }

  /* -------------------------------------------------------------- actions */

  function setTab(tab) {
    if (["value", "bets", "setup"].indexOf(tab) < 0) tab = "value";
    ui.tab = tab;
    ["value", "bets", "setup"].forEach((t) => { $("tab-" + t).hidden = t !== tab; });
    document.querySelectorAll(".tabbtn[data-tab]").forEach((b) => {
      const on = b.getAttribute("data-tab") === tab;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    try { window.scrollTo(0, 0); } catch (err) { /* ignore */ }
  }

  function renderAll() {
    renderValue();
    renderBets();
    renderSetup();
    renderHeaderBadges();
  }

  function toggleLeague(key) {
    const sport = (S.sports || []).find((s) => s.key === key);
    if (!sport || !isActiveSport(sport)) return;
    const idx = S.selectedLeagues.indexOf(key);
    if (idx >= 0) S.selectedLeagues.splice(idx, 1);
    else S.selectedLeagues.push(key);
    saveState();
    renderAll();
  }

  function removeKey() {
    if (ui.refreshing || ui.connecting) { showToast("Wait for the current request to finish."); return; }
    if (!window.confirm("Remove your API key from this browser? Your bets and settings are kept.")) return;
    S.apiKey = "";
    S.keyVerifiedAt = null;
    S.keyError = null;
    S.sports = [];
    S.sportsAt = null;
    S.selectedLeagues = [];
    S.leaguesInitialised = false;
    S.quota = defaultQuota();
    S.lastBatchCost = null;
    S.lastBatchLeagues = null;
    S.events = [];
    S.eventsAt = null;
    S.leagueKeysFetched = [];
    S.boardErrors = [];
    S.manualPrices = {};
    saveState();
    ui.editingKey = false;
    ui.keyFormError = null;
    ui.showAllLeagues = false;
    ui.leagueFilter = "all";
    renderAll();
    showToast("API key removed. Bets and settings kept.");
  }

  function resetLedger() {
    if (ui.refreshing || ui.connecting) { showToast("Wait for the current request to finish."); return; }
    if (!S.bets.length) { showToast("No bets to reset."); return; }
    if (!window.confirm("Reset the ledger? This deletes all " + S.bets.length + " logged " + plural(S.bets.length, "bet") + " and cannot be undone. Your key, settings and cached odds stay.")) return;
    S.bets = [];
    saveState();
    renderAll();
    showToast("Ledger reset — bankroll back to " + gbp(S.settings.openingBank) + ".");
  }

  function resetAll() {
    if (ui.refreshing || ui.connecting) { showToast("Wait for the current request to finish."); return; }
    if (!window.confirm("Reset Edge Finder completely? This removes your API key, bets, settings and cached odds from this browser.")) return;
    try { localStorage.removeItem(STORAGE_KEY); } catch (err) { /* ignore */ }
    const inst = ui.deferredInstall;
    S = defaultState();
    demo = { active: false, tick: 0, events: [], at: 0 };
    ui = {
      tab: "value", mode: "value", leagueFilter: "all", betFilter: "all", showAllLeagues: false,
      editingKey: false, keyFormError: null, connecting: false, refreshing: false, refreshProgress: null,
      fxId: null, log: null, settle: null, deferredInstall: inst,
    };
    closeAllSheets();
    setTab("value");
    renderAll();
    showToast("Everything reset.");
  }

  const CLICK_ACTIONS = {
    "go-setup": () => { setTab("setup"); renderAll(); const ki = $("keyInput"); if (ki) ki.focus(); },
    "go-value": () => { setTab("value"); renderAll(); },
    "demo-start": startDemo,
    "demo-exit": exitDemo,
    "mode": (t) => { ui.mode = t.getAttribute("data-mode") || "value"; renderValue(); },
    "league-filter": (t) => { ui.leagueFilter = t.getAttribute("data-key") || "all"; renderValue(); },
    "open-fx": (t) => openFixture(t.getAttribute("data-id")),
    "open-log": (t) => openLog(t.getAttribute("data-id"), Number(t.getAttribute("data-idx"))),
    "log-confirm": confirmLog,
    "clear-manual": (t) => clearManualPrices(t.getAttribute("data-id")),
    "open-settle": (t) => openSettle(t.getAttribute("data-id")),
    "settle-result": (t) => { if (ui.settle) { ui.settle.result = t.getAttribute("data-result"); updateSettleCalc(); } },
    "settle-confirm": confirmSettle,
    "reopen-bet": (t) => reopenBet(t.getAttribute("data-id")),
    "delete-bet": (t) => deleteBet(t.getAttribute("data-id")),
    "bet-filter": (t) => { ui.betFilter = t.getAttribute("data-filter") || "all"; renderBets(); },
    "export-csv": exportCsv,
    "connect-key": () => { const inp = $("keyInput"); connectKey(inp ? inp.value : ""); },
    "key-edit": () => { ui.editingKey = true; ui.keyFormError = null; renderSetup(); const ki = $("keyInput"); if (ki) ki.focus(); },
    "key-cancel": () => { ui.editingKey = false; ui.keyFormError = null; renderSetup(); },
    "key-verify": () => reloadSports(),
    "reload-sports": () => reloadSports(),
    "key-remove": removeKey,
    "toggle-league": (t) => toggleLeague(t.getAttribute("data-key")),
    "toggle-showall": () => { ui.showAllLeagues = !ui.showAllLeagues; renderSetup(); },
    "refresh": () => refreshOdds(),
    "refresh-setup": () => refreshOdds({ goValue: true }),
    "reset-ledger": resetLedger,
    "reset-all": resetAll,
  };

  document.addEventListener("click", (ev) => {
    const target = ev.target && ev.target.closest ? ev.target.closest("[data-act]") : null;
    if (!target) return;
    if (target.disabled) return;
    const act = target.getAttribute("data-act");
    const fn = CLICK_ACTIONS[act];
    if (fn) { ev.preventDefault(); fn(target); }
  });

  document.addEventListener("change", (ev) => {
    const t = ev.target;
    if (!t) return;
    if (t.hasAttribute && t.hasAttribute("data-mp")) {
      setManualPrice(t.getAttribute("data-eid"), t.getAttribute("data-mp"), t.value);
      return;
    }
    if (t.id === "setBank") {
      const raw = String(t.value).trim();
      const n = Number(raw);
      if (raw === "" || !Number.isFinite(n) || n < 0) {
        showToast("Enter an opening bankroll of £0 or more.");
        renderAll();
        return;
      }
      S.settings.openingBank = E.round2(n);
      saveState();
      renderAll();
      showToast("Opening bankroll set to " + gbp(S.settings.openingBank) + ".");
      return;
    }
    if (t.id === "setMinEv") {
      const n = Number(t.value);
      if (!Number.isFinite(n) || n < 0) { renderAll(); return; }
      S.settings.minEv = n;
      saveState();
      renderAll();
      showToast("Minimum EV threshold set to +" + n + "%.");
      return;
    }
    if (t.id === "setKelly") {
      const n = Number(t.value);
      if (!(n > 0 && n <= 100)) { renderAll(); return; }
      S.settings.kellyPct = n;
      saveState();
      renderAll();
      return;
    }
    if (t.id === "setCap") {
      const n = Number(t.value);
      if (!(n > 0 && n <= 100)) { renderAll(); return; }
      S.settings.maxStakePct = n;
      saveState();
      renderAll();
      return;
    }
  });

  document.addEventListener("keydown", (ev) => {
    const key = ev.key;
    if (key === "Escape") {
      if (!$("settleOverlay").hidden) { closeSettle(); return; }
      if (!$("logOverlay").hidden) { closeLog(); return; }
      if (!$("fixtureOverlay").hidden) { closeFixture(); return; }
      return;
    }
    const t = ev.target;
    if (!t || !t.matches) return;
    if (key === "Enter" || key === " ") {
      if (t.matches('.fx[data-act="open-fx"]')) {
        ev.preventDefault();
        t.click();
        return;
      }
    }
    if (key !== "Enter") return;
    if (t.matches("input[data-mp]")) {
      ev.preventDefault();
      t.blur();
      return;
    }
    if (t.id === "keyInput") {
      ev.preventDefault();
      const b = $("keyConnectBtn");
      if (b && !b.disabled) b.click();
      return;
    }
    if (t.id === "logStake" || t.id === "logOdds") {
      ev.preventDefault();
      const b = $("logConfirm");
      if (b && !b.disabled) b.click();
      return;
    }
    if (t.id === "settleClosing") {
      ev.preventDefault();
      const b = $("settleConfirm");
      if (b && !b.disabled) b.click();
    }
  });

  /* --------------------------------------------------------------- init */

  function bindStatic() {
    $("fxClose").addEventListener("click", closeFixture);
    $("logClose").addEventListener("click", closeLog);
    $("settleClose").addEventListener("click", closeSettle);
    $("fixtureOverlay").addEventListener("click", (e) => { if (e.target === $("fixtureOverlay")) closeFixture(); });
    $("logOverlay").addEventListener("click", (e) => { if (e.target === $("logOverlay")) closeLog(); });
    $("settleOverlay").addEventListener("click", (e) => { if (e.target === $("settleOverlay")) closeSettle(); });

    document.querySelectorAll(".tabbtn[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        setTab(btn.getAttribute("data-tab"));
        renderAll();
        if (ui.tab === "value") renderValue();
      });
    });

    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      ui.deferredInstall = e;
      const b = $("installBtn");
      if (b) b.hidden = false;
    });
    const ib = $("installBtn");
    if (ib) {
      ib.addEventListener("click", async () => {
        const ev = ui.deferredInstall;
        if (!ev) return;
        try { ev.prompt(); await ev.userChoice; } catch (err) { /* ignore */ }
        ui.deferredInstall = null;
        ib.hidden = true;
      });
    }
    window.addEventListener("appinstalled", () => {
      ui.deferredInstall = null;
      const b = $("installBtn");
      if (b) b.hidden = true;
    });

    if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
      navigator.serviceWorker.register("sw.js").catch(() => {});
    }
  }

  function init() {
    /* Keep stored selections consistent with the cached league list. */
    if (S.apiKey && S.sports.length) {
      const keys = {};
      S.sports.forEach((s) => { keys[s.key] = true; });
      const pruned = S.selectedLeagues.filter((k) => keys[k]);
      if (pruned.length !== S.selectedLeagues.length) S.selectedLeagues = pruned;
      if (!S.leaguesInitialised) {
        S.selectedLeagues = defaultLeagueSelection(S.sports);
        S.leaguesInitialised = true;
      }
    }
    closeAllSheets();
    setTab(ui.tab);
    bindStatic();
    renderAll();

    /* Keep "updated X min ago" and the stale warning honest while the app sits open. */
    setInterval(() => {
      if (document.hidden) return;
      if (document.body.classList.contains("modal-open")) return;
      if (ui.refreshing || ui.connecting) return;
      renderValue();
      renderBets();
      renderSetup();
    }, 30000);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
