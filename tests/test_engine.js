/* Edge Finder — engine tests (node tests/test_engine.js) */
"use strict";
const assert = require("assert");
const E = require("../engine.js");

let passed = 0;
const tests = [];
function test(name, fn) { tests.push([name, fn]); }
function near(a, b, eps, msg) {
  eps = eps == null ? 1e-9 : eps;
  assert.ok(Math.abs(a - b) <= eps, (msg || "near") + ": expected " + b + ", got " + a);
}

function book(key, home, away, h, d, a, extra) {
  const b = {
    key,
    title: key,
    last_update: "2026-12-21T07:00:00Z",
    markets: [{
      key: "h2h",
      last_update: "2026-12-21T07:00:00Z",
      outcomes: [
        { name: home, price: h },
        { name: "Draw", price: d },
        { name: away, price: a },
      ],
    }],
  };
  if (extra) b.markets = b.markets.concat(extra);
  return b;
}

function rawEvent(id, opts) {
  opts = opts || {};
  const home = opts.home || "Arsenal";
  const away = opts.away || "Chelsea";
  const books = opts.books || [
    book("ladbrokes_uk", home, away, 2.30, 3.50, 3.20),
    book("pinnacle", home, away, 2.10, 3.60, 3.70),
    book("betfair_ex_uk", home, away, 2.12, 3.55, 3.75, {
      key: "h2h_lay",
      outcomes: [{ name: home, price: 2.16 }, { name: "Draw", price: 3.65 }, { name: away, price: 3.85 }],
    }),
    book("smarkets", home, away, 2.08, 3.55, 3.80),
    book("paddypower", home, away, 2.25, 3.45, 3.30),
    book("williamhill", home, away, 2.28, 3.40, 3.25),
    book("coral", home, away, 2.30, 3.45, 3.20),
  ];
  return {
    id: id || "evt-1",
    sport_key: opts.sportKey || "soccer_epl",
    sport_title: opts.sportTitle || "EPL",
    commence_time: opts.commence || "2026-12-21T20:00:00Z",
    home_team: home,
    away_team: away,
    bookmakers: books,
  };
}

/* ------------------------------------------------------------------ devig */

test("devig removes overround proportionally and sums to 1", () => {
  const dv = E.devig([2.10, 3.60, 3.70]);
  assert.ok(dv);
  const sum = dv.implied.reduce((a, b) => a + b, 0);
  near(dv.overround, sum - 1, 1e-12);
  near(dv.probs.reduce((a, b) => a + b, 0), 1, 1e-12);
  near(dv.probs[0], (1 / 2.10) / sum, 1e-12);
  near(1 / dv.probs[0], 2.10 * sum, 1e-12);
});

test("devig rejects incomplete, short or absurd prices", () => {
  assert.strictEqual(E.devig([2.1, 3.4]), null);
  assert.strictEqual(E.devig([1.0, 3.4, 4.0]), null);
  assert.strictEqual(E.devig([0.9, 3.4, 4.0]), null);
  assert.strictEqual(E.devig([1.01, 1.01, 1.01]), null); // sum implied > 1.6
  assert.strictEqual(E.devig([100, 100, 100]), null); // sum implied < 0.85
  assert.strictEqual(E.devig(["x", 3.4, 4.0]), null);
});

test("devig accepts a small negative overround (exchange back prices)", () => {
  const dv = E.devig([2.0, 4.0, 4.5]);
  assert.ok(dv);
  assert.ok(dv.overround < 0);
  near(dv.probs.reduce((a, b) => a + b, 0), 1, 1e-12);
});

/* ------------------------------------------------------------- normalize */

test("constants: 7 bookmakers fit in one API region, sharp weights sum to 1", () => {
  assert.strictEqual(E.BOOKMAKERS.length, 7);
  assert.strictEqual(E.BOOKMAKERS_PARAM, "ladbrokes_uk,pinnacle,betfair_ex_uk,smarkets,paddypower,williamhill,coral");
  const w = E.SHARP_BOOKS.filter((s) => s.key !== "betfair_ex_eu").reduce((a, s) => a + s.weight, 0);
  near(w, 1, 1e-12);
});

test("normalizeEvent: consensus is weighted Pinnacle 60 / Betfair 25 / Smarkets 15", () => {
  const ev = E.normalizeEvent(rawEvent());
  assert.ok(ev && ev.hasSharp);
  assert.strictEqual(ev.league, "Premier League");
  assert.strictEqual(ev.sharp.length, 3);
  assert.deepStrictEqual(ev.sharp.map((s) => s.key), ["pinnacle", "betfair_ex_uk", "smarkets"]);
  near(ev.sharp[0].share, 0.6, 1e-12);
  near(ev.sharp[1].share, 0.25, 1e-12);
  near(ev.sharp[2].share, 0.15, 1e-12);
  const p = ev.sharp[0].probs.map((_, i) => 0.6 * ev.sharp[0].probs[i] + 0.25 * ev.sharp[1].probs[i] + 0.15 * ev.sharp[2].probs[i]);
  for (let i = 0; i < 3; i++) near(ev.fairProbs[i], p[i], 1e-12);
  near(ev.fairProbs.reduce((a, b) => a + b, 0), 1, 1e-12);
  near(ev.fairOdds[0], 1 / ev.fairProbs[0], 1e-12);
});

test("normalizeEvent: only sharp books enter the fair line; Ladbrokes and soft books are separate", () => {
  const ev = E.normalizeEvent(rawEvent());
  assert.strictEqual(ev.ladbrokes.present, true);
  assert.deepStrictEqual(ev.ladbrokes.prices, [2.3, 3.5, 3.2]);
  assert.strictEqual(ev.others.length, 3);
  assert.deepStrictEqual(ev.others.map((b) => b.key).sort(), ["coral", "paddypower", "williamhill"]);
  assert.ok(ev.sharp.every((s) => ["pinnacle", "betfair_ex_uk", "smarkets"].indexOf(s.key) >= 0));
  // h2h_lay (2.16) must not contaminate Betfair's back prices
  assert.deepStrictEqual(ev.sharp[1].prices, [2.12, 3.55, 3.75]);
});

test("normalizeEvent: Betfair UK preferred over EU and Smarkets weight renormalises", () => {
  const raw = rawEvent("evt-2", {
    books: [
      book("betfair_ex_eu", "Arsenal", "Chelsea", 2.10, 3.55, 3.70),
      book("betfair_ex_uk", "Arsenal", "Chelsea", 2.12, 3.55, 3.75),
    ],
  });
  const ev = E.normalizeEvent(raw);
  assert.strictEqual(ev.sharp.length, 1);
  assert.strictEqual(ev.sharp[0].key, "betfair_ex_uk");
  near(ev.sharp[0].share, 1, 1e-12);
  near(ev.fairProbs[0], ev.sharp[0].probs[0], 1e-12);
  assert.strictEqual(ev.ladbrokes.present, false);
  assert.strictEqual(ev.hasSharp, true);
});

test("normalizeEvent: falls back to Betfair EU when UK is absent; Pinnacle + Betfair renormalise", () => {
  const raw = rawEvent("evt-3", {
    books: [
      book("pinnacle", "Arsenal", "Chelsea", 2.10, 3.60, 3.70),
      book("betfair_ex_eu", "Arsenal", "Chelsea", 2.12, 3.55, 3.75),
    ],
  });
  const ev = E.normalizeEvent(raw);
  assert.strictEqual(ev.sharp.length, 2);
  assert.strictEqual(ev.sharp[1].key, "betfair_ex_eu");
  near(ev.sharp[0].share, 0.6 / 0.85, 1e-12);
  near(ev.sharp[1].share, 0.25 / 0.85, 1e-12);
  near(ev.fairProbs.reduce((a, b) => a + b, 0), 1, 1e-12);
});

test("normalizeEvent: no sharp book means no fair line", () => {
  const raw = rawEvent("evt-4", {
    books: [
      book("ladbrokes_uk", "Arsenal", "Chelsea", 2.30, 3.50, 3.20),
      book("paddypower", "Arsenal", "Chelsea", 2.25, 3.45, 3.30),
    ],
  });
  const ev = E.normalizeEvent(raw);
  assert.strictEqual(ev.hasSharp, false);
  assert.strictEqual(ev.fairProbs, null);
  assert.strictEqual(ev.ladbrokes.present, true);
  assert.strictEqual(ev.others.length, 1);
});

test("normalizeEvent: tolerates outcome names that differ slightly from the event teams", () => {
  const raw = rawEvent("evt-5", {
    home: "Manchester City",
    away: "Nottingham Forest",
    books: [
      { key: "pinnacle", markets: [{ key: "h2h", outcomes: [
        { name: "Draw", price: 4.0 }, { name: "Man City", price: 1.55 }, { name: "Nottm Forest", price: 6.0 },
      ] }] },
      { key: "ladbrokes_uk", markets: [{ key: "h2h", outcomes: [
        { name: "Man City", price: 1.62 }, { name: "Nottingham Forest", price: 5.25 }, { name: "Draw", price: 4.10 },
      ] }] },
    ],
  });
  const ev = E.normalizeEvent(raw);
  assert.deepStrictEqual(ev.sharp[0].prices, [1.55, 4.0, 6.0]);
  assert.deepStrictEqual(ev.ladbrokes.prices, [1.62, 4.10, 5.25]);
});

test("normalizeEvent: invalid raw payloads are rejected", () => {
  assert.strictEqual(E.normalizeEvent(null), null);
  assert.strictEqual(E.normalizeEvent({ id: "x", home_team: "A" }), null);
  assert.strictEqual(E.normalizeEvent({ id: "x", home_team: "A", away_team: "B", commence_time: "nope" }), null);
});

test("normalizeEvents: dedupes by id, sorts by kickoff, attaches previous fair probs", () => {
  const a1 = rawEvent("a", { commence: "2026-12-21T20:00:00Z" });
  const b1 = rawEvent("b", { commence: "2026-12-21T15:00:00Z", sportKey: "soccer_spain_la_liga", sportTitle: "La Liga" });
  const first = E.normalizeEvents([a1, b1, rawEvent("a")]);
  assert.deepStrictEqual(first.map((e) => e.id), ["b", "a"]);
  const prevByEvent = {}; first.forEach((e) => { prevByEvent[e.id] = e; });
  const changed = JSON.parse(JSON.stringify(a1));
  changed.bookmakers[0].markets[0].outcomes[0].price = 2.05; // Ladbrokes only -> fair line unchanged
  const second = E.normalizeEvents([changed, b1], { prevByEvent });
  assert.ok(second[1].prevFairProbs);
  assert.deepStrictEqual(second[1].prevFairProbs, prevByEvent.a.fairProbs);
  // b was fetched before too, so it also carries its previous fair line
  assert.deepStrictEqual(second[0].prevFairProbs, prevByEvent.b.fairProbs);
});

/* --------------------------------------------------------------- analyze */

test("analyzeEvent: EV = fair prob x Ladbrokes price - 1", () => {
  const ev = E.normalizeEvent(rawEvent());
  const cfg = { bankroll: 500, kellyPct: 25, maxStakePct: 3, minEv: 3 };
  const an = E.analyzeEvent(ev, null, cfg);
  assert.strictEqual(an.outcomes.length, 3);
  for (const o of an.outcomes) {
    near(o.fairProb, ev.fairProbs[o.idx], 1e-12);
    near(o.fairOdds, 1 / ev.fairProbs[o.idx], 1e-12);
    near(o.price, ev.ladbrokes.prices[o.idx], 1e-12);
    near(o.ev, o.fairProb * o.price - 1, 1e-12);
    near(o.evPct, o.ev * 100, 1e-12);
    assert.strictEqual(o.source, "ladbrokes");
    assert.strictEqual(o.qualifies, o.evPct >= 3);
  }
  // home: ~0.4647 * 2.30 - 1 = +6.9% -> qualifies at +3%
  assert.ok(an.outcomes[0].evPct > 3);
  assert.strictEqual(an.outcomes[0].qualifies, true);
  assert.strictEqual(an.outcomes[1].qualifies, false);
  assert.ok(an.valueCount >= 1);
  near(an.bestEvPct, Math.max(...an.outcomes.map((o) => o.evPct)), 1e-12);
});

test("analyzeEvent: threshold is strict and positive; sub-threshold edges do not qualify", () => {
  const ev = E.normalizeEvent(rawEvent());
  const anLow = E.analyzeEvent(ev, null, { bankroll: 500, kellyPct: 25, maxStakePct: 3, minEv: 50 });
  assert.strictEqual(anLow.valueCount, 0);
  assert.ok(anLow.bestEvPct > 0);
  const highThreshold = E.analyzeEvent(ev, null, { bankroll: 500, kellyPct: 25, maxStakePct: 3, minEv: anLow.bestEvPct + 0.001 });
  assert.strictEqual(highThreshold.outcomes[anLow.bestOutcomeIdx].qualifies, false);
  const exactThreshold = E.analyzeEvent(ev, null, { bankroll: 500, kellyPct: 25, maxStakePct: 3, minEv: anLow.bestEvPct });
  assert.strictEqual(exactThreshold.outcomes[anLow.bestOutcomeIdx].qualifies, true);
});

test("analyzeEvent: typed-in price overrides Ladbrokes and is tagged yours", () => {
  const ev = E.normalizeEvent(rawEvent());
  const base = E.analyzeEvent(ev, null, { bankroll: 500, kellyPct: 25, maxStakePct: 3, minEv: 3 });
  const manual = { h: 2.60, d: null, a: null };
  const an = E.analyzeEvent(ev, manual, { bankroll: 500, kellyPct: 25, maxStakePct: 3, minEv: 3 });
  assert.strictEqual(an.outcomes[0].source, "yours");
  assert.strictEqual(an.outcomes[0].price, 2.6);
  near(an.outcomes[0].ev, ev.fairProbs[0] * 2.6 - 1, 1e-12);
  assert.ok(an.outcomes[0].ev > base.outcomes[0].ev);
  assert.strictEqual(an.outcomes[1].source, "ladbrokes"); // untouched outcome keeps API price
  assert.strictEqual(an.outcomes[1].price, 3.5);
  // invalid manual values are ignored
  const bad = E.analyzeEvent(ev, { h: 0.5, d: "x", a: "" }, { bankroll: 500, kellyPct: 25, maxStakePct: 3, minEv: 3 });
  assert.strictEqual(bad.outcomes[0].source, "ladbrokes");
  assert.strictEqual(bad.outcomes[0].price, 2.3);
});

test("analyzeEvent: missing Ladbrokes price yields no EV until a price is entered", () => {
  const raw = rawEvent("evt-nolad", {
    books: [book("pinnacle", "Arsenal", "Chelsea", 2.10, 3.60, 3.70)],
  });
  const ev = E.normalizeEvent(raw);
  const an = E.analyzeEvent(ev, null, { bankroll: 500, kellyPct: 25, maxStakePct: 3, minEv: 3 });
  assert.ok(an.outcomes.every((o) => o.price === null && o.ev === null && !o.qualifies && o.kelly.stake === 0));
  const withManual = E.analyzeEvent(ev, { h: 2.40 }, { bankroll: 500, kellyPct: 25, maxStakePct: 3, minEv: 3 });
  assert.strictEqual(withManual.outcomes[0].source, "yours");
  assert.ok(withManual.outcomes[0].evPct > 10);
  assert.strictEqual(withManual.outcomes[0].qualifies, true);
  assert.ok(withManual.outcomes[0].kelly.stake > 0);
});

test("analyzeEvent: no sharp line means no EV, no qualify, no stake", () => {
  const raw = rawEvent("evt-nosharp", {
    books: [book("ladbrokes_uk", "Arsenal", "Chelsea", 2.30, 3.50, 3.20)],
  });
  const ev = E.normalizeEvent(raw);
  const an = E.analyzeEvent(ev, { h: 2.6 }, { bankroll: 500, kellyPct: 25, maxStakePct: 3, minEv: 3 });
  assert.ok(an.outcomes.every((o) => o.fairProb === null && o.ev === null && o.qualifies === false));
  assert.ok(an.outcomes.every((o) => o.kelly.stake === 0));
  assert.strictEqual(an.bestEvPct, null);
  assert.strictEqual(an.valueCount, 0);
});

test("analyzeEvent: reports the best other-book price and line movement in probability points", () => {
  const raw = rawEvent();
  const prev = E.normalizeEvent(raw);
  const moved = JSON.parse(JSON.stringify(raw));
  moved.bookmakers.find((b) => b.key === "pinnacle").markets[0].outcomes[0].price = 2.00;
  const ev = E.normalizeEvent(moved, { prevByEvent: { "evt-1": prev } });
  const an = E.analyzeEvent(ev, null, { bankroll: 500, kellyPct: 25, maxStakePct: 3, minEv: 3 });
  assert.ok(an.outcomes[0].lineMovePts > 0);
  near(an.outcomes[0].lineMovePts, (ev.fairProbs[0] - prev.fairProbs[0]) * 100, 1e-12);
  assert.strictEqual(an.outcomes[0].otherBest.title, "Coral"); // 2.30 beats Paddy 2.25, WH 2.28
  assert.strictEqual(an.outcomes[0].otherBest.price, 2.30);
});

/* ----------------------------------------------------------------- kelly */

test("kelly: full, fractional and capped stakes match the formula", () => {
  const k = E.kelly(1000, 0.5, 2.10, 25, 3);
  const full = (0.5 * 2.10 - 1) / (2.10 - 1); // 0.0454545...
  near(k.full, full, 1e-12);
  near(k.frac, full * 0.25, 1e-12);
  near(k.raw, 1000 * full * 0.25, 1e-9);
  assert.strictEqual(k.capped, false);
  near(k.stake, Math.floor(1000 * full * 0.25 * 100 + 1e-9) / 100, 1e-12);
  near(k.pctBank, k.stake / 1000, 1e-12);

  const capped = E.kelly(1000, 0.5, 2.10, 50, 1); // half Kelly wants ~2.27% > 1% cap
  assert.strictEqual(capped.capped, true);
  assert.strictEqual(capped.stake, 10);
  assert.strictEqual(capped.cap, 10);
});

test("kelly: negative or zero edge, zero bankroll and zero fraction stake nothing", () => {
  assert.strictEqual(E.kelly(1000, 0.4, 2.0, 25, 3).stake, 0);
  assert.strictEqual(E.kelly(1000, 0.5, 2.0, 25, 3).stake, 0);
  assert.strictEqual(E.kelly(0, 0.6, 2.5, 25, 3).stake, 0);
  assert.strictEqual(E.kelly(1000, 0.6, 2.5, 0, 3).stake, 0);
  assert.strictEqual(E.kelly(1000, 0.6, 2.5, 25, 0).stake, 0);
  assert.strictEqual(E.kelly(1000, NaN, 2.5, 25, 3).stake, 0);
});

test("kelly: stake floors to whole pence and never exceeds available bankroll cap", () => {
  const k = E.kelly(100, 0.55, 2.05, 25, 3);
  assert.ok(k.stake <= 3);
  assert.strictEqual(k.stake, Math.floor(k.stake * 100 + 1e-9) / 100);
  const tiny = E.kelly(10, 0.55, 1.03, 25, 100); // very short price, tiny bank
  assert.ok(tiny.stake >= 0 && tiny.stake < 0.05);
});

/* ----------------------------------------------------------- CLV & ledger */

test("clvFor: odds taken / closing fair odds - 1, rejecting invalid inputs", () => {
  const c = E.clvFor(2.40, 2.00);
  assert.ok(c);
  near(c.closingProb, 0.5, 1e-12);
  near(c.clv, 0.2, 1e-12);
  near(E.clvFor(2.00, 2.00).clv, 0, 1e-12);
  near(E.clvFor(2.00, 2.50).clv, -0.2, 1e-12);
  assert.strictEqual(E.clvFor(2.0, 1.0), null);
  assert.strictEqual(E.clvFor(0, 2.0), null);
  assert.strictEqual(E.clvFor(2.0, null), null);
});

test("profitFor: won, lost, void", () => {
  assert.strictEqual(E.profitFor("won", 10, 2.5), 15);
  assert.strictEqual(E.profitFor("won", 12.5, 2.4), 17.5);
  assert.strictEqual(E.profitFor("lost", 10, 2.5), -10);
  assert.strictEqual(E.profitFor("void", 10, 2.5), 0);
  assert.strictEqual(E.profitFor("weird", 10, 2.5), 0);
});

test("ledgerStats: available bankroll = opening + settled profit - pending stakes", () => {
  const bets = [
    { id: "1", status: "settled", result: "won", stake: 10, oddsTaken: 2.5, evAtBet: 0.04, clv: 0.03 },
    { id: "2", status: "settled", result: "lost", stake: 5, oddsTaken: 3.0, evAtBet: 0.06, clv: -0.02 },
    { id: "3", status: "settled", result: "won", stake: 10, oddsTaken: 2.0, evAtBet: 0.03, clv: null },
    { id: "4", status: "settled", result: "void", stake: 8, oddsTaken: 2.2, evAtBet: 0.1, clv: 0.01 },
    { id: "5", status: "active", stake: 12.5, oddsTaken: 2.4 },
  ];
  const s = E.ledgerStats(bets, 500);
  assert.strictEqual(s.openingBank, 500);
  assert.strictEqual(s.settledProfit, 20); // +15 -5 +10 +0
  assert.strictEqual(s.realizedBank, 520);
  assert.strictEqual(s.pendingStakes, 12.5);
  assert.strictEqual(s.availableBank, 507.5);
  assert.strictEqual(s.active, 1);
  assert.strictEqual(s.won, 2);
  assert.strictEqual(s.lost, 1);
  assert.strictEqual(s.void, 1);
  assert.strictEqual(s.settled, 4);
  assert.strictEqual(s.turnover, 25); // void and active excluded
  near(s.roi, 20 / 25, 1e-12);
  near(s.avgEv, (0.04 + 0.06 + 0.03) / 3, 1e-12); // decided settled only
  near(s.avgClv, (0.03 - 0.02 + 0.01) / 3, 1e-12);
  assert.strictEqual(s.clvCount, 3);
  assert.strictEqual(s.beatClose, 2);
  near(s.beatClosePct, 2 / 3, 1e-12);
  near(s.winRate, 2 / 3, 1e-12);
});

test("ledgerStats: empty ledger and missing values are handled", () => {
  const s = E.ledgerStats([], 100);
  assert.strictEqual(s.availableBank, 100);
  assert.strictEqual(s.roi, null);
  assert.strictEqual(s.avgEv, null);
  assert.strictEqual(s.avgClv, null);
  assert.strictEqual(s.beatClosePct, null);
  assert.strictEqual(s.settled, 0);
  const nin = E.ledgerStats(undefined, undefined);
  assert.strictEqual(nin.openingBank, 0);
  assert.strictEqual(nin.availableBank, 0);
});

test("ledgerStats: pending stakes can make available bankroll negative (no new stake allowed)", () => {
  const s = E.ledgerStats([
    { status: "active", stake: 60 },
    { status: "active", stake: 50 },
  ], 100);
  assert.strictEqual(s.availableBank, -10);
  assert.strictEqual(s.pendingStakes, 110);
});

test("betsToCsv: includes header, settles profit and escapes commas/quotes", () => {
  const csv = E.betsToCsv([
    {
      id: "b1", createdAt: Date.parse("2026-12-21T10:00:00Z"), homeTeam: "Arsenal", awayTeam: "Chelsea",
      league: "Premier League", commenceMs: Date.parse("2026-12-21T20:00:00Z"),
      selection: { pick: "1", name: "Arsenal" }, oddsTaken: 2.4, stake: 10, evAtBet: 0.05,
      sharpFairOddsAtBet: 2.1, status: "settled", result: "won", closingFairOdds: 2.0,
      closingSource: "manual", clv: 0.2, settledAt: Date.parse("2026-12-21T22:00:00Z"),
    },
    {
      id: "b2", createdAt: Date.parse("2026-12-21T10:05:00Z"), homeTeam: 'Club "A", FC', awayTeam: "B",
      league: "Test", commenceMs: Date.parse("2026-12-21T20:00:00Z"),
      selection: { pick: "X", name: "Draw" }, oddsTaken: 3.2, stake: 5, evAtBet: 0.03,
      sharpFairOddsAtBet: 3.05, priceSource: "yours", status: "active",
    },
  ]);
  const lines = csv.split("\r\n");
  assert.strictEqual(lines.length, 4); // header + 2 rows + trailing blank
  assert.ok(lines[0].startsWith("Bet ID,Logged at,Event"));
  assert.ok(lines[0].includes("Price source"));
  assert.ok(lines[1].includes("14.00")); // profit: 10 x (2.40 - 1)
  assert.ok(lines[1].includes("Ladbrokes (API)"));
  assert.ok(lines[2].includes("Your price override"));
  assert.ok(lines[1].includes("20.00")); // CLV %
  assert.ok(lines[2].includes('"Club ""A"", FC v B"'));
  assert.ok(lines[2].endsWith(",active,,,,,,")); // result, profit, closing, source, CLV, settled all blank
});

/* ------------------------------------------------------------------ demo */

test("demoEvents: fictional fixtures cover value, marginal, no-edge, missing Ladbrokes and missing sharp", () => {
  const now = Date.parse("2026-12-21T09:00:00Z");
  const evs = E.demoEvents(now, 0);
  assert.strictEqual(evs.length, 6);
  assert.ok(evs.every((e) => e.id.startsWith("demo-") && e.sportKey.startsWith("demo_")));
  assert.ok(evs.every((e) => NEW_DEMO_TEAMS.indexOf(e.homeTeam) >= 0 && NEW_DEMO_TEAMS.indexOf(e.awayTeam) >= 0));
  const cfg = { bankroll: 500, kellyPct: 25, maxStakePct: 3, minEv: 3 };
  const byId = {}; evs.forEach((e) => { byId[e.id] = E.analyzeEvent(e, null, cfg); });
  // demo-1: +5-6% home value
  assert.strictEqual(byId["demo-1"].valueCount, 1);
  assert.ok(byId["demo-1"].outcomes[0].evPct > 4.5 && byId["demo-1"].outcomes[0].evPct < 8);
  assert.ok(byId["demo-1"].outcomes[0].kelly.stake > 0);
  // demo-2: draw just above +3%
  assert.strictEqual(byId["demo-2"].valueCount, 1);
  assert.ok(byId["demo-2"].outcomes[1].evPct > 3 && byId["demo-2"].outcomes[1].evPct < 5);
  // demo-3: best edge positive but below +3% threshold
  assert.strictEqual(byId["demo-3"].valueCount, 0);
  assert.ok(byId["demo-3"].bestEvPct > 0 && byId["demo-3"].bestEvPct < 3);
  // demo-4: sharp but no Ladbrokes price
  assert.strictEqual(byId["demo-4"].valueCount, 0);
  assert.ok(byId["demo-4"].outcomes.every((o) => o.price === null && o.ev === null));
  // demo-5: no sharp line
  assert.ok(byId["demo-5"].outcomes.every((o) => o.fairProb === null && o.ev === null));
  // demo-6: away value ~+6%
  assert.strictEqual(byId["demo-6"].valueCount, 1);
  assert.ok(byId["demo-6"].outcomes[2].evPct > 5 && byId["demo-6"].outcomes[2].evPct < 8);
  // all demo kickoffs are in the future relative to now
  assert.ok(evs.every((e) => e.commenceMs > now));
});

const NEW_DEMO_TEAMS = [
  "Northbridge", "Riverside Athletic", "Kingsport", "Ashford Town", "Westgate City", "Old Harbour",
  "Costa Verde", "Puerto Azul", "Sierra Alta", "Valle Real", "Harbourview", "Ironbridge",
];

test("demoEvents: re-roll shows sharp line movement on demo-1", () => {
  const now = Date.parse("2026-12-21T09:00:00Z");
  const first = E.demoEvents(now, 0);
  const second = E.demoEvents(now, 1);
  const a0 = E.analyzeEvent(first[0], null, { bankroll: 500, kellyPct: 25, maxStakePct: 3, minEv: 3 });
  const a1 = E.analyzeEvent(second[0], null, { bankroll: 500, kellyPct: 25, maxStakePct: 3, minEv: 3 });
  assert.strictEqual(a0.outcomes[0].lineMovePts, null);
  assert.ok(a1.outcomes[0].lineMovePts < -0.5, "sharp prob on demo-1 home should fall on re-roll, got " + a1.outcomes[0].lineMovePts);
  assert.ok(a1.outcomes[0].lineMovePts > -5);
});

test("demoEvents: typed prices turn the no-Ladbrokes fixture into a value bet", () => {
  const now = Date.parse("2026-12-21T09:00:00Z");
  const evs = E.demoEvents(now, 0);
  const ev4 = evs.find((e) => e.id === "demo-4");
  assert.ok(ev4);
  const an = E.analyzeEvent(ev4, { h: 2.10, d: null, a: null }, { bankroll: 500, kellyPct: 25, maxStakePct: 3, minEv: 3 });
  assert.ok(an.outcomes[0].evPct > 5);
  assert.strictEqual(an.outcomes[0].qualifies, true);
  assert.strictEqual(an.outcomes[0].source, "yours");
});

/* ------------------------------------------------------------------ run */

let failed = 0;
for (const [name, fn] of tests) {
  try {
    fn();
    passed++;
    console.log("ok   " + name);
  } catch (err) {
    failed++;
    console.log("FAIL " + name);
    console.log("     " + (err && err.stack ? err.stack.split("\n").slice(0, 4).join("\n     ") : err));
  }
}
console.log("\n" + passed + "/" + tests.length + " tests passed" + (failed ? " — " + failed + " FAILED" : ""));
process.exit(failed ? 1 : 0);
