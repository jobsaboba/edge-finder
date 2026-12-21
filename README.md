# Edge Finder

**Sharp line · Ladbrokes value · CLV**

A phone-first, installable PWA for football (soccer) 1X2 betting. It pulls live prices from
[The Odds API](https://the-odds-api.com/), builds a sharp no-vig fair line from Pinnacle,
Betfair Exchange and Smarkets, flags **Ladbrokes** prices that beat that line by your EV
threshold, sizes singles with fractional Kelly, and tracks closing-line value (CLV).

No build step, no backend, no accounts. Static files on GitHub Pages; your API key, cached
odds and ledger stay in your browser's `localStorage`.

> Positive EV is a calculated edge, not a guaranteed win. Singles only — no accas, no
> loss-chasing. 18+. If gambling stops being fun, contact GamCare on 0808 8020 133 or
> BeGambleAware.

---

## What it does

- **Value board** — upcoming fixtures with each outcome's fair odds, best price, EV% and a
  one-tap view of the sharp-line maths. Modes: Value only / All fixtures / Today; filter by league.
- **Fixture sheet** — full breakdown per outcome, a weighted sharp-book table showing each
  book's margin, other soft books for context (never in the fair line), line movement since
  the previous refresh, and a **manual Ladbrokes price override** for prices you see in the
  shop (or that the API snapshot is missing).
- **Bet log** — only qualifying +EV singles (at or above your threshold), with odds above 1.01
  and a stake no larger than your available bankroll, can be logged. Duplicate active bets on
  the same event + selection are blocked. The log sheet recalculates EV at the odds you enter.
- **Ledger & CLV** — available bankroll, record, settled P/L, ROI, average EV at bet, average
  CLV and beat-close rate. Settle bets as won / lost / void; the last sharp fair line seen
  before kick-off is offered as a closing proxy (or overwrite it with the true closing figure).
  Reopen, delete and export CSV.
- **Demo mode** — six fictional fixtures with made-up prices to try the full flow. Clearly
  labelled, uses no API credits, and **bet logging is disabled** (manual overrides still work).
- **Setup** — API key connect/verify/change/remove, live quota display, league picker,
  staking and threshold preferences, install help and reset controls.

## The method (short version)

| Step | Rule |
| --- | --- |
| Data | The Odds API `/v4/sports/{sport}/odds/`, market `h2h`, decimal odds, bookmakers `ladbrokes_uk`, `pinnacle`, `betfair_ex_uk`, `smarkets`, `paddypower`, `williamhill`, `coral`. |
| Devig | Per sharp book, proportional: `p_i = (1/odds_i) / Σ(1/odds)`. Snapshots whose implied sum falls outside `[0.85, 1.60]` are ignored. |
| Fair line | Weighted average of the sharp books that priced the match: **Pinnacle 60%**, **Betfair Exchange 25%** (UK preferred, one exchange per brand), **Smarkets 15%**, weights renormalised over the books present. `fair odds = 1 / fair prob`. |
| Edge | `EV% = (fairProb × price − 1) × 100`. Qualifies only when `EV > 0` and `EV% ≥ threshold` (default **+3%**; options 2/3/5/8%). |
| Stake | `fullKelly = (p × odds − 1) / (odds − 1)`, multiplied by the Kelly fraction (default **25%**; options 10/25/50%) and capped at a share of available bankroll (default **3%**; options 0.5–10%). Floored to the penny. |
| Bankroll | `available = opening bank + settled profit − pending stakes`. Opening bank default £500. |
| CLV | `CLV = odds taken / closing fair odds − 1`. Closing fair odds default to the last pre-kick-off sharp fair line captured for that bet (`closingSource: "auto"`), or your own figure (`"manual"`). |
| Stats | Won `+stake × (odds − 1)`, lost `−stake`, void `0` (excluded from ROI). ROI = settled profit / decided turnover. Avg EV is over decided settled bets; avg CLV and beat-close are over settled bets with closing odds. |

Ladbrokes and soft books (Paddy Power, William Hill, Coral) never enter the fair line. Soft
books only provide a "best other price" hint.

## API key & credits

1. Get a free key at <https://the-odds-api.com/#get-access> — the free tier includes
   **500 credits per month**, no card required.
2. Open **Setup**, paste the key and tap **Verify key & load leagues**.
3. Pick your leagues and tap **Refresh odds**.

Credit costs:

- `GET /v4/sports/` (the soccer league list) is **free**.
- Each selected league costs **1 credit per refresh**: seven bookmakers count as one region
  (up to 10 bookmakers per region) and one market (`h2h`).
- The app only spends credits when you tap refresh. The quota card and the status line show
  the remaining balance reported by the API (`x-requests-remaining` / `x-requests-used`).
- 5 leagues refreshed twice a day ≈ 300 credits a month.

Errors from the API (401 invalid key, 429 quota exhausted, 422 league unavailable, network
or timeout failures) are mapped to plain-English messages. A failed league keeps its cached
fixtures marked as stale; a 401 stops the batch immediately. The key is never shown in
messages or logs.

## Demo mode

Tap **Preview demo board** on the welcome card. It uses six fictional fixtures with made-up
prices, clearly labelled DEMO, and never calls the API. Logging is disabled so your real
ledger stays clean; manual price overrides work so you can see EV and Kelly change.

## Honest limitations

- **No guaranteed profit.** A +EV price is an estimate against a sharp consensus. The sharp
  line may have moved, a bookmaker may have paused or voided a market, or the API snapshot
  may be seconds behind the Ladbrokes app.
- **No-vig is an estimate.** Different margin-removal methods differ by fractions of a
  percent; Pinnacle's public prices can lag the wider market slightly. Exchanges use back
  prices only (lay odds are ignored).
- **CLV auto-proxy is not the true closing price.** The live odds endpoint does not return a
  historic closing snapshot on the free plan, so the "auto" closing figure is the last sharp
  fair line the app saw before kick-off. Enter the true closing fair odds manually when you
  have them. CLV over a small sample is mostly luck.
- **Ladbrokes prices may be missing or stale.** The Odds API does not always carry a
  Ladbrokes price for every match; use the manual override to type the price you can get.
- **Manual overrides are your input**, stored per event in this browser, and drive EV, stake
  and any logged bet (shown as "your price").
- **Local-only data.** There is no server or account. Clearing site data wipes your key,
  cached odds and ledger; export CSV if you want a copy. Your API key is stored in
  `localStorage` and sent only to `api.the-odds-api.com`.
- **Bookmakers limit winners.** This app cannot change that, and it cannot place bets for you.

## Install as an app

Serve over HTTPS (GitHub Pages) or `localhost`:

- **iPhone / iPad (Safari):** Share → Add to Home Screen.
- **Android (Chrome):** menu → Install app, or tap the install icon in the header when offered.
- **Desktop (Chrome / Edge):** install icon in the address bar.

The service worker caches only the same-origin app shell. Requests to `api.the-odds-api.com`
are never intercepted or cached, so odds and quota are always live.

## Run locally

```bash
# from this folder
python3 -m http.server 8792
# open http://127.0.0.1:8792/
```

Opening `index.html` directly via `file://` also works for demo and manual overrides; the
service worker only registers over `http(s)`.

### Tests

```bash
node tests/test_engine.js     # 30 engine tests: devig, fair line, EV, Kelly, CLV, ledger stats, CSV, demo
python3 scripts/make_icons.py # regenerate icons (Pillow required)
```

## Project layout

```
index.html            markup for the three tabs and the fixture / log / settle sheets
styles.css            dark navy + emerald/mint theme, mobile-first
engine.js             pure calculation engine (UMD, window.EdgeEngine) — no DOM, no network
app.js                state, The Odds API client, rendering, ledger and UI handlers
sw.js                 service worker (same-origin shell only)
manifest.webmanifest  PWA manifest
icons/                generated app icons (192, 512, 1024, maskable 512)
scripts/make_icons.py icon generator
tests/test_engine.js  Node test suite for engine.js
```

State lives in `localStorage` under `edge-finder-v1` (versioned; unknown or corrupt fields
fall back to defaults).

## Disclaimer

Edge Finder is a calculator and record-keeper, not betting advice and not a bookmaker. Odds
and market availability change constantly — always check the price on Ladbrokes before
staking. Only stake what you can afford to lose.
