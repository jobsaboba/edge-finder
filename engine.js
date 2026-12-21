/* Edge Finder — pure calculation engine (browser + Node).
 * No DOM, no network, no storage. Everything that decides whether a price is
 * value, how much to stake, or how a bet is settling lives here so it can be
 * tested directly.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.EdgeEngine = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const OUT_KEYS = ["h", "d", "a"];
  const PICK_LABELS = ["1", "X", "2"];

  /* Seven bookmakers. The Odds API groups up to 10 bookmakers into one
   * "region" for credit purposes, so one league refresh costs 1 credit. */
  const BOOKMAKERS = [
    "ladbrokes_uk",
    "pinnacle",
    "betfair_ex_uk",
    "smarkets",
    "paddypower",
    "williamhill",
    "coral",
  ];
  const BOOKMAKERS_PARAM = BOOKMAKERS.join(",");

  /* Sharp books used for the fair line. Betfair UK is preferred over EU if
   * both happen to be present; Smarkets is the smallest weight. */
  const SHARP_BOOKS = [
    { key: "pinnacle", brand: "pinnacle", label: "Pinnacle", weight: 0.6 },
    { key: "betfair_ex_uk", brand: "betfair", label: "Betfair Exchange", weight: 0.25 },
    { key: "betfair_ex_eu", brand: "betfair", label: "Betfair Exchange", weight: 0.25 },
    { key: "smarkets", brand: "smarkets", label: "Smarkets", weight: 0.15 },
  ];

  const BOOK_LABELS = {
    ladbrokes_uk: "Ladbrokes",
    pinnacle: "Pinnacle",
    betfair_ex_uk: "Betfair Exchange",
    betfair_ex_eu: "Betfair Exchange",
    smarkets: "Smarkets",
    paddypower: "Paddy Power",
    williamhill: "William Hill",
    coral: "Coral",
    betfair_sb_uk: "Betfair Sportsbook",
    unibet_uk: "Unibet",
  };

  const LEAGUE_LABELS = {
    soccer_epl: "Premier League",
    soccer_efl_champ: "Championship",
    soccer_england_league1: "League One",
    soccer_england_league2: "League Two",
    soccer_england_efl_cup: "EFL Cup",
    soccer_england_efl_trophy: "EFL Trophy",
    soccer_fa_cup: "FA Cup",
    soccer_spain_la_liga: "La Liga",
    soccer_spain_segunda_division: "La Liga 2",
    soccer_spain_copa_del_rey: "Copa del Rey",
    soccer_italy_serie_a: "Serie A",
    soccer_italy_serie_b: "Serie B",
    soccer_italy_coppa_italia: "Coppa Italia",
    soccer_germany_bundesliga: "Bundesliga",
    soccer_germany_bundesliga2: "2. Bundesliga",
    soccer_germany_liga3: "3. Liga",
    soccer_germany_dfb_pokal: "DFB-Pokal",
    soccer_france_ligue_one: "Ligue 1",
    soccer_france_ligue_two: "Ligue 2",
    soccer_france_coupe_de_france: "Coupe de France",
    soccer_netherlands_eredivisie: "Eredivisie",
    soccer_portugal_primeira_liga: "Primeira Liga",
    soccer_turkey_super_league: "Süper Lig",
    soccer_spl: "Scottish Premiership",
    soccer_belgium_first_div: "Belgian Pro League",
    soccer_uefa_champs_league: "Champions League",
    soccer_uefa_europa_league: "Europa League",
    soccer_uefa_europa_conference_league: "Conference League",
    soccer_uefa_champs_league_qualification: "Champions League Qualifying",
    soccer_uefa_euro_qualification: "Euro Qualifying",
    soccer_uefa_nations_league: "Nations League",
    soccer_usa_mls: "MLS",
    soccer_mexico_ligamx: "Liga MX",
    soccer_brazil_campeonato: "Brasileirão Série A",
    soccer_brazil_serie_b: "Brasileirão Série B",
    soccer_argentina_primera_division: "Primera División (ARG)",
    soccer_chile_campeonato: "Primera División (CHI)",
    soccer_saudi_arabia_pro_league: "Saudi Pro League",
    soccer_australia_aleague: "A-League",
    soccer_japan_j_league: "J1 League",
    soccer_korea_kleague1: "K League 1",
    soccer_china_superleague: "Chinese Super League",
    soccer_switzerland_superleague: "Swiss Super League",
    soccer_austria_bundesliga: "Austrian Bundesliga",
    soccer_denmark_superliga: "Danish Superliga",
    soccer_norway_eliteserien: "Eliteserien",
    soccer_sweden_allsvenskan: "Allsvenskan",
    soccer_sweden_superettan: "Superettan",
    soccer_finland_veikkausliiga: "Veikkausliiga",
    soccer_poland_ekstraklasa: "Ekstraklasa",
    soccer_greece_super_league: "Super League Greece",
    soccer_league_of_ireland: "League of Ireland",
    soccer_fifa_world_cup: "World Cup",
    soccer_fifa_world_cup_qualifiers_europe: "World Cup Qualifying (UEFA)",
    soccer_fifa_world_cup_qualifiers_south_america: "World Cup Qualifying (CONMEBOL)",
    soccer_conmebol_copa_libertadores: "Copa Libertadores",
    soccer_conmebol_copa_sudamerica: "Copa Sudamericana",
    soccer_concacaf_leagues_cup: "Leagues Cup",
    soccer_africa_cup_of_nations: "Africa Cup of Nations",
    soccer_uefa_european_championship: "European Championship",
  };

  /* Curated order for the league picker and default selection. */
  const POPULAR_LEAGUES = [
    "soccer_epl",
    "soccer_spain_la_liga",
    "soccer_italy_serie_a",
    "soccer_germany_bundesliga",
    "soccer_france_ligue_one",
    "soccer_efl_champ",
    "soccer_uefa_champs_league",
    "soccer_uefa_europa_league",
    "soccer_netherlands_eredivisie",
    "soccer_portugal_primeira_liga",
    "soccer_spl",
    "soccer_belgium_first_div",
    "soccer_turkey_super_league",
    "soccer_usa_mls",
    "soccer_spain_copa_del_rey",
    "soccer_england_efl_cup",
    "soccer_fa_cup",
    "soccer_italy_coppa_italia",
    "soccer_germany_dfb_pokal",
    "soccer_france_coupe_de_france",
  ];

  /* ------------------------------------------------------------------ utils */

  function round2(x) {
    const n = Number(x);
    if (!isFinite(n)) return 0;
    return (n < 0 ? -1 : 1) * Math.round((Math.abs(n) + Number.EPSILON) * 100) / 100;
  }

  function validOdds(x) {
    return typeof x === "number" && isFinite(x) && x > 1.01 && x < 1000;
  }

  function normName(s) {
    return String(s == null ? "" : s).trim().toLowerCase().replace(/\s+/g, " ");
  }

  function leagueLabel(key, fallbackTitle) {
    return LEAGUE_LABELS[key] || fallbackTitle || key || "Football";
  }

  function sportLabel(sport) {
    if (!sport) return "";
    if (typeof sport === "string") return LEAGUE_LABELS[sport] || sport;
    return LEAGUE_LABELS[sport.key] || sport.description || sport.title || sport.key || "Football";
  }

  function bookTitle(bookmaker) {
    const key = bookmaker && bookmaker.key;
    return (key && BOOK_LABELS[key]) || (bookmaker && bookmaker.title) || key || "Bookmaker";
  }

  /* ----------------------------------------------------------- odds maths */

  /* Remove a bookmaker's overround proportionally: p_i = (1/odds_i) / sum(1/odds_j).
   * Returns null when the prices are incomplete or implausible. */
  function devig(prices) {
    if (!Array.isArray(prices) || prices.length !== 3) return null;
    const ps = prices.map(Number);
    if (!ps.every(validOdds)) return null;
    const imp = ps.map((p) => 1 / p);
    const sum = imp[0] + imp[1] + imp[2];
    if (!(sum >= 0.85 && sum <= 1.6)) return null;
    return {
      prices: ps,
      implied: imp,
      probs: imp.map((i) => i / sum),
      overround: sum - 1,
    };
  }

  function parseOutcomes(outcomes, home, away) {
    const res = [null, null, null];
    const unknown = [];
    const hn = normName(home);
    const an = normName(away);
    if (!Array.isArray(outcomes)) return res;
    for (const o of outcomes) {
      if (!o) continue;
      const p = Number(o.price);
      if (!validOdds(p)) continue;
      const n = normName(o.name);
      if (n === hn && res[0] == null) res[0] = p;
      else if (n === an && res[2] == null) res[2] = p;
      else if (n === "draw" || n === "tie" || n === "x") res[1] = p;
      else unknown.push(p);
    }
    /* Tolerate small team-name differences between the event and its outcomes. */
    if (res[0] == null && unknown.length) res[0] = unknown.shift();
    if (res[2] == null && unknown.length && an !== hn) res[2] = unknown.shift();
    if (res[1] == null && unknown.length) res[1] = unknown.shift();
    return res;
  }

  function h2hPrices(bookmaker, home, away) {
    const markets = bookmaker && Array.isArray(bookmaker.markets) ? bookmaker.markets : [];
    const h2h = markets.find((m) => m && m.key === "h2h");
    if (!h2h) return null;
    return parseOutcomes(h2h.outcomes, home, away);
  }

  function h2hUpdatedAt(bookmaker) {
    const markets = bookmaker && Array.isArray(bookmaker.markets) ? bookmaker.markets : [];
    const h2h = markets.find((m) => m && m.key === "h2h");
    return (h2h && h2h.last_update) || (bookmaker && bookmaker.last_update) || null;
  }

  function bestOther(ev, idx) {
    let best = null;
    for (const b of (ev && ev.others) || []) {
      const p = b && b.prices ? b.prices[idx] : null;
      if (validOdds(p) && (!best || p > best.price)) best = { price: p, title: b.title, key: b.key };
    }
    return best;
  }

  /* Turn one raw The Odds API event into the shape the app uses. */
  function normalizeEvent(raw, opts) {
    if (!raw || !raw.id || !raw.home_team || !raw.away_team || !raw.commence_time) return null;
    const homeTeam = String(raw.home_team).trim();
    const awayTeam = String(raw.away_team).trim();
    const commenceMs = Date.parse(raw.commence_time);
    if (!isFinite(commenceMs)) return null;

    const books = Array.isArray(raw.bookmakers) ? raw.bookmakers : [];
    const seenBrands = {};
    const sharp = [];
    for (const cfg of SHARP_BOOKS) {
      if (seenBrands[cfg.brand]) continue;
      const b = books.find((x) => x && x.key === cfg.key);
      if (!b) continue;
      const prices = h2hPrices(b, homeTeam, awayTeam);
      const dv = prices ? devig(prices) : null;
      if (!dv) continue;
      seenBrands[cfg.brand] = true;
      sharp.push({
        key: cfg.key,
        brand: cfg.brand,
        label: cfg.label,
        weight: cfg.weight,
        share: 0,
        prices: dv.prices,
        probs: dv.probs,
        overround: dv.overround,
        updatedAt: h2hUpdatedAt(b),
      });
    }

    let fairProbs = null;
    if (sharp.length) {
      const totalW = sharp.reduce((a, s) => a + s.weight, 0);
      for (const s of sharp) s.share = s.weight / totalW;
      fairProbs = [0, 1, 2].map((i) => sharp.reduce((a, s) => a + s.share * s.probs[i], 0));
    }

    const ladBook = books.find((b) => b && b.key === "ladbrokes_uk");
    let ladbrokes = { present: false, prices: [null, null, null], overround: null, updatedAt: null };
    if (ladBook) {
      const prices = h2hPrices(ladBook, homeTeam, awayTeam);
      const dv = prices ? devig(prices) : null;
      if (dv) {
        ladbrokes = {
          present: true,
          prices: dv.prices,
          overround: dv.overround,
          updatedAt: h2hUpdatedAt(ladBook),
        };
      }
    }

    const sharpKeys = SHARP_BOOKS.map((c) => c.key);
    const others = [];
    for (const b of books) {
      if (!b || !b.key || b.key === "ladbrokes_uk" || sharpKeys.indexOf(b.key) >= 0) continue;
      const prices = h2hPrices(b, homeTeam, awayTeam);
      const dv = prices ? devig(prices) : null;
      if (!dv) continue;
      others.push({
        key: b.key,
        title: bookTitle(b),
        prices: dv.prices,
        overround: dv.overround,
      });
    }

    const sportKey = raw.sport_key || "";
    const ev = {
      id: String(raw.id),
      sportKey,
      sportTitle: raw.sport_title || leagueLabel(sportKey, "Football"),
      league: leagueLabel(sportKey, raw.sport_title || "Football"),
      homeTeam,
      awayTeam,
      commence: new Date(commenceMs).toISOString(),
      commenceMs,
      sharp,
      fairProbs,
      fairOdds: fairProbs ? fairProbs.map((p) => 1 / p) : null,
      ladbrokes,
      others,
      hasSharp: sharp.length > 0,
      prevFairProbs: null,
    };

    const prev = opts && opts.prevByEvent ? opts.prevByEvent[ev.id] : null;
    if (prev && Array.isArray(prev.fairProbs) && prev.fairProbs.length === 3 && fairProbs) {
      ev.prevFairProbs = prev.fairProbs.slice();
    }
    return ev;
  }

  function normalizeEvents(rawEvents, opts) {
    const prev = (opts && opts.prevByEvent) || null;
    const out = [];
    const seen = {};
    for (const raw of Array.isArray(rawEvents) ? rawEvents : []) {
      const ev = normalizeEvent(raw, { prevByEvent: prev });
      if (!ev || seen[ev.id]) continue;
      seen[ev.id] = true;
      out.push(ev);
    }
    out.sort((a, b) => a.commenceMs - b.commenceMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return out;
  }

  /* ------------------------------------------------------- staking & value */

  /* Fractional Kelly with a hard cap.
   * fractionPct: 25 means quarter Kelly (25% of full Kelly).
   * maxStakePct: maximum % of bankroll on one bet. */
  function kelly(bankroll, p, odds, fractionPct, maxStakePct) {
    const bank = Math.max(0, Number(bankroll) || 0);
    const fPct = Math.max(0, Number(fractionPct) || 0);
    const capPct = Math.max(0, Number(maxStakePct) || 0);
    const capRaw = bank * capPct / 100;
    const res = {
      full: 0,
      frac: 0,
      raw: 0,
      cap: round2(capRaw),
      stake: 0,
      pctBank: 0,
      capped: false,
    };
    if (!(bank > 0) || !validOdds(odds) || !(p > 0 && p < 1) || fPct <= 0) return res;
    const b = odds - 1;
    const full = (p * b - (1 - p)) / b;
    if (!(full > 0)) return res;
    res.full = full;
    res.frac = full * fPct / 100;
    res.raw = bank * res.frac;
    const cappedAmt = Math.min(res.raw, capRaw);
    res.stake = Math.floor(cappedAmt * 100 + 1e-9) / 100;
    res.capped = res.raw > capRaw + 1e-9;
    res.pctBank = bank > 0 ? res.stake / bank : 0;
    return res;
  }

  function manualValue(manual, key) {
    if (!manual) return null;
    const raw = Array.isArray(manual) ? manual[OUT_KEYS.indexOf(key)] : manual[key];
    if (raw === null || raw === undefined || raw === "") return null;
    const n = Number(raw);
    return validOdds(n) ? n : null;
  }

  /* Evaluate the three outcomes of a fixture against the sharp fair line,
   * applying any typed-in price override and the current staking settings. */
  function analyzeEvent(ev, manual, cfg) {
    const c = cfg || {};
    const bank = Math.max(0, Number(c.bankroll) || 0);
    const fractionPct = Number.isFinite(Number(c.kellyPct)) ? Number(c.kellyPct) : 25;
    const maxStakePct = Number.isFinite(Number(c.maxStakePct)) ? Number(c.maxStakePct) : 3;
    const minEv = Number.isFinite(Number(c.minEv)) ? Number(c.minEv) : 3;

    const outcomes = [0, 1, 2].map((i) => {
      const key = OUT_KEYS[i];
      const fairProb = ev && ev.hasSharp && ev.fairProbs ? ev.fairProbs[i] : null;
      const fairOdds = fairProb != null ? 1 / fairProb : null;
      const listedPrice = ev && ev.ladbrokes && ev.ladbrokes.present ? ev.ladbrokes.prices[i] : null;
      const mp = manualValue(manual, key);
      const price = mp != null ? mp : listedPrice;
      const source = mp != null ? "yours" : listedPrice != null ? "ladbrokes" : null;
      const evValue = fairProb != null && price != null ? fairProb * price - 1 : null;
      const evPct = evValue != null ? evValue * 100 : null;
      const k = fairProb != null && price != null
        ? kelly(bank, fairProb, price, fractionPct, maxStakePct)
        : kelly(0, 0, 2, fractionPct, maxStakePct);
      const qualifies = evPct != null && evPct > 0 && evPct >= minEv;
      const prevP = ev && ev.prevFairProbs && fairProb != null ? ev.prevFairProbs[i] : null;
      const lineMovePts = prevP != null && isFinite(prevP) ? (fairProb - prevP) * 100 : null;
      return {
        idx: i,
        key,
        pick: PICK_LABELS[i],
        name: i === 1 ? "Draw" : i === 0 ? ev.homeTeam : ev.awayTeam,
        sideName: i === 0 ? "Home" : i === 1 ? "Draw" : "Away",
        fairProb,
        fairOdds,
        listedPrice,
        manualPrice: mp,
        price,
        source,
        impliedProb: price != null ? 1 / price : null,
        ev: evValue,
        evPct,
        qualifies,
        kelly: k,
        otherBest: ev ? bestOther(ev, i) : null,
        lineMovePts,
      };
    });

    let bestEvPct = null;
    let bestOutcomeIdx = -1;
    let valueCount = 0;
    for (const o of outcomes) {
      if (o.evPct != null && (bestEvPct == null || o.evPct > bestEvPct)) {
        bestEvPct = o.evPct;
        bestOutcomeIdx = o.idx;
      }
      if (o.qualifies) valueCount++;
    }
    return { outcomes, bestEvPct, bestOutcomeIdx, valueCount };
  }

  /* ----------------------------------------------------- CLV & settlement */

  /* CLV = odds taken x closing fair probability - 1
   *     = odds taken / closing fair odds - 1. */
  function clvFor(oddsTaken, closingFairOdds) {
    if (!validOdds(oddsTaken) || !validOdds(closingFairOdds)) return null;
    const closingProb = 1 / closingFairOdds;
    return { closingProb, clv: oddsTaken * closingProb - 1 };
  }

  function profitFor(result, stake, odds) {
    const s = Number(stake) || 0;
    if (result === "won") return round2(s * ((Number(odds) || 1) - 1));
    if (result === "lost") return -round2(s);
    return 0;
  }

  /* Bankroll is opening + settled profit, minus stakes tied up in active bets.
   * Active stakes only leave the bankroll when settled; the free (available)
   * bankroll is what new Kelly suggestions are sized against. */
  function ledgerStats(bets, openingBank) {
    const opening = round2(Math.max(0, Number(openingBank) || 0));
    const list = Array.isArray(bets) ? bets : [];
    let active = 0, won = 0, lost = 0, voidN = 0;
    let pending = 0, settledProfit = 0, turnover = 0;
    let evSum = 0, evN = 0, clvSum = 0, clvN = 0, beat = 0;
    for (const b of list) {
      if (!b) continue;
      const stake = Number(b.stake) || 0;
      if (b.status === "active") {
        active++;
        pending += stake;
        continue;
      }
      if (b.status !== "settled") continue;
      settledProfit += profitFor(b.result, stake, b.oddsTaken);
      if (b.result === "won") won++;
      else if (b.result === "lost") lost++;
      else voidN++;
      if (b.result === "won" || b.result === "lost") {
        turnover += stake;
        if (Number.isFinite(b.evAtBet)) {
          evSum += b.evAtBet;
          evN++;
        }
      }
      if (Number.isFinite(b.clv)) {
        clvSum += b.clv;
        clvN++;
        if (b.clv > 0) beat++;
      }
    }
    settledProfit = round2(settledProfit);
    turnover = round2(turnover);
    pending = round2(pending);
    const realizedBank = round2(opening + settledProfit);
    const availableBank = round2(realizedBank - pending);
    const decided = won + lost;
    return {
      openingBank: opening,
      active,
      settled: won + lost + voidN,
      won,
      lost,
      void: voidN,
      pendingStakes: pending,
      settledProfit,
      turnover,
      roi: turnover > 0 ? settledProfit / turnover : null,
      realizedBank,
      availableBank,
      avgEv: evN > 0 ? evSum / evN : null,
      avgClv: clvN > 0 ? clvSum / clvN : null,
      clvCount: clvN,
      beatClose: beat,
      beatClosePct: clvN > 0 ? beat / clvN : null,
      winRate: decided > 0 ? won / decided : null,
    };
  }

  function csvCell(v) {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function isoOrBlank(ms) {
    return ms ? new Date(ms).toISOString() : "";
  }

  function betsToCsv(bets) {
    const headers = [
      "Bet ID", "Logged at", "Event", "League", "Kick-off", "Selection", "Odds taken", "Stake",
      "Price source", "EV at bet %", "Sharp fair odds at bet", "Status", "Result", "Profit",
      "Closing fair odds", "Closing source", "CLV %", "Settled at",
    ];
    const rows = (Array.isArray(bets) ? bets : []).map((b) => {
      const settled = b.status === "settled";
      const sel = b.selection || {};
      return [
        b.id || "",
        isoOrBlank(b.createdAt),
        (b.homeTeam || "") + " v " + (b.awayTeam || ""),
        b.league || "",
        isoOrBlank(b.commenceMs),
        sel.pick + " " + sel.name,
        Number(b.oddsTaken).toFixed(2),
        Number(b.stake).toFixed(2),
        b.priceSource === "yours" ? "Your price override" : "Ladbrokes (API)",
        Number.isFinite(b.evAtBet) ? (b.evAtBet * 100).toFixed(2) : "",
        Number.isFinite(b.sharpFairOddsAtBet) ? Number(b.sharpFairOddsAtBet).toFixed(3) : "",
        b.status || "",
        b.result || "",
        settled ? profitFor(b.result, b.stake, b.oddsTaken).toFixed(2) : "",
        Number.isFinite(b.closingFairOdds) ? Number(b.closingFairOdds).toFixed(3) : "",
        b.closingSource || "",
        Number.isFinite(b.clv) ? (b.clv * 100).toFixed(2) : "",
        isoOrBlank(b.settledAt),
      ];
    });
    return [headers].concat(rows).map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
  }

  /* ------------------------------------------------------------ demo data */

  /* Demo fixtures use fictional teams and made-up prices, clearly labelled
   * DEMO in the UI. They exercise the same normalization code as live events:
   * one clear value bet, one marginal value bet, one no-edge fixture, one
   * fixture without a Ladbrokes price, and one without a sharp price. */
  const DEMO_FIXTURES = [
    {
      id: "demo-1", sportKey: "demo_premier", sportTitle: "Demo Premier",
      home: "Northbridge", away: "Riverside Athletic", offsetMin: 95,
      fair: [0.46, 0.27, 0.27], lad: [2.30, 3.40, 3.10],
      sharp: [["pinnacle", 0.024], ["betfair_ex_uk", 0.012], ["smarkets", 0.018]],
      other: [["paddypower", [2.28, 3.45, 3.15]], ["williamhill", [2.25, 3.40, 3.10]]],
    },
    {
      id: "demo-2", sportKey: "demo_premier", sportTitle: "Demo Premier",
      home: "Kingsport", away: "Ashford Town", offsetMin: 215,
      fair: [0.38, 0.30, 0.32], lad: [2.40, 3.45, 2.85],
      sharp: [["pinnacle", 0.024], ["betfair_ex_uk", 0.012]],
      other: [["coral", [2.38, 3.40, 2.86]], ["paddypower", [2.42, 3.50, 2.82]]],
    },
    {
      id: "demo-3", sportKey: "demo_premier", sportTitle: "Demo Premier",
      home: "Westgate City", away: "Old Harbour", offsetMin: 1560,
      fair: [0.30, 0.28, 0.42], lad: [3.10, 3.30, 2.40],
      sharp: [["pinnacle", 0.024], ["betfair_ex_uk", 0.012], ["smarkets", 0.018]],
      other: [["paddypower", [3.05, 3.25, 2.45]], ["williamhill", [3.00, 3.30, 2.42]]],
    },
    {
      id: "demo-4", sportKey: "demo_liga", sportTitle: "Demo Liga",
      home: "Costa Verde", away: "Puerto Azul", offsetMin: 1740,
      fair: [0.52, 0.25, 0.23], lad: null,
      sharp: [["pinnacle", 0.024], ["betfair_ex_uk", 0.012], ["smarkets", 0.018]],
      other: [["paddypower", [1.80, 3.50, 4.40]], ["williamhill", [1.78, 3.45, 4.30]]],
    },
    {
      id: "demo-5", sportKey: "demo_liga", sportTitle: "Demo Liga",
      home: "Sierra Alta", away: "Valle Real", offsetMin: 3000,
      fair: null, lad: [2.70, 3.20, 2.60],
      sharp: [],
      other: [["paddypower", [2.65, 3.25, 2.65]], ["coral", [2.72, 3.10, 2.62]]],
    },
    {
      id: "demo-6", sportKey: "demo_premier", sportTitle: "Demo Premier",
      home: "Harbourview", away: "Ironbridge", offsetMin: 330,
      fair: [0.24, 0.24, 0.52], lad: [3.20, 4.00, 2.04],
      sharp: [["pinnacle", 0.024], ["betfair_ex_uk", 0.012], ["smarkets", 0.018]],
      other: [["paddypower", [3.15, 3.90, 2.05]], ["williamhill", [3.10, 3.85, 2.06]]],
    },
  ];

  function oddsFromProb(p, margin) {
    return Math.round((1 / (p * (1 + margin))) * 100) / 100;
  }

  function demoBook(key, title, home, away, prices, atIso) {
    const pretty = { ladbrokes_uk: "Ladbrokes", pinnacle: "Pinnacle", betfair_ex_uk: "Betfair Exchange", smarkets: "Smarkets", paddypower: "Paddy Power", williamhill: "William Hill", coral: "Coral" };
    return {
      key,
      title: pretty[key] || title || key,
      last_update: atIso,
      markets: [{
        key: "h2h",
        last_update: atIso,
        outcomes: [
          { name: home, price: prices[0] },
          { name: "Draw", price: prices[1] },
          { name: away, price: prices[2] },
        ],
      }],
    };
  }

  function demoRawEvents(nowMs, tick) {
    const now = Number(nowMs) || Date.now();
    const t = Math.max(0, Math.floor(Number(tick) || 0));
    const atIso = new Date(now).toISOString();
    return DEMO_FIXTURES.map((fx) => {
      const bookmakers = [];
      if (fx.fair) {
        for (const [key, margin] of fx.sharp) {
          const prices = fx.fair.map((p) => oddsFromProb(p, margin));
          /* Every other re-roll, the sharp line on demo-1 drifts against the home side. */
          if (fx.id === "demo-1" && key === "pinnacle" && t % 2 === 1) {
            prices[0] = Math.round(prices[0] * 1.06 * 100) / 100;
            prices[2] = Math.round(prices[2] * 0.955 * 100) / 100;
          }
          bookmakers.push(demoBook(key, null, fx.home, fx.away, prices, atIso));
        }
      }
      if (fx.lad) bookmakers.push(demoBook("ladbrokes_uk", null, fx.home, fx.away, fx.lad, atIso));
      for (const [key, prices] of fx.other) bookmakers.push(demoBook(key, null, fx.home, fx.away, prices, atIso));
      return {
        id: fx.id,
        sport_key: fx.sportKey,
        sport_title: fx.sportTitle,
        commence_time: new Date(now + fx.offsetMin * 60000).toISOString(),
        home_team: fx.home,
        away_team: fx.away,
        bookmakers,
      };
    });
  }

  /* Returns normalized demo events. On tick > 0 each event carries the
   * previous tick's fair probabilities so line movement is visible. */
  function demoEvents(nowMs, tick) {
    const now = Number(nowMs) || Date.now();
    const t = Math.max(0, Math.floor(Number(tick) || 0));
    const prevByEvent = {};
    if (t > 0) {
      for (const ev of normalizeEvents(demoRawEvents(now, t - 1))) prevByEvent[ev.id] = ev;
    }
    return normalizeEvents(demoRawEvents(now, t), { prevByEvent });
  }

  return {
    OUT_KEYS,
    PICK_LABELS,
    BOOKMAKERS,
    BOOKMAKERS_PARAM,
    SHARP_BOOKS,
    BOOK_LABELS,
    LEAGUE_LABELS,
    POPULAR_LEAGUES,
    round2,
    validOdds,
    leagueLabel,
    sportLabel,
    devig,
    parseOutcomes,
    bestOther,
    normalizeEvent,
    normalizeEvents,
    kelly,
    analyzeEvent,
    clvFor,
    profitFor,
    ledgerStats,
    betsToCsv,
    demoRawEvents,
    demoEvents,
  };
});
