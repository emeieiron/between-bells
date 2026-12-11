# Between Bells

**Empirical market-microstructure publication & live monitor measuring the Liquidity-of-Time Premium (TLP) on Solana tokenized U.S. equities when NYSE and Nasdaq are closed.**

**Who it's for:** anyone who trades or makes markets in Solana tokenized stocks (xStocks, Backpack Securities) outside Wall Street hours and needs to know, before the 09:30 ET open, whether an overnight move is real price discovery or a thin-liquidity overshoot that will snap back.

- **Live app:** https://betweenbells.online
- **Demo video (3 min):** <!-- TODO: paste your YouTube, Loom or X link, viewable by anyone with the link -->
- **Telegram channel:** https://t.me/betweenbells
- **RSS digest feed:** https://betweenbells.online/rss.xml

> **Built for Long Tail (Coingecko API x Superteam), Analytics, Data & Media track.** All code in this repository was written during the build window: the first commit is dated 3 December 2026. Sessions in the archive dated before 3 December were backfilled from CoinGecko historical 5-minute data with `pnpm backfill`. <!-- TODO: confirm the backfill sentence is right -->

## Screenshots

![Between Bells: Home & NVDA Snap-Back Dossier](docs/preview.png)

<!-- TODO: add 1 to 3 more images (the track asks for 2 to 4 in total). Suggested:
![Disconnect Strip: live off-hours drift across 14 tickers](docs/screenshot-strip.png)
![Snap-Back Dossier with Solscan-linked Print Tape](docs/screenshot-dossier.png)
![Tokenized Stocks Ecosystem & 24/7 RWA Perpetuals](docs/screenshot-rwa.png)
-->

---

## Thesis & What It Measures

When U.S. equity exchanges close overnight, for holidays, or across 65–68+ hour weekends, tokenized equities on Solana (`xStocks` / BackedFi and `Backpack Securities`) continue trading 24/7 across concentrated liquidity pools (Raydium CLMM, Orca, Meteora, ZeroFi) and centralized 24/7 orderbooks (Kraken, Bybit, BloFin).

**Between Bells** separates **genuine 24/7 price discovery** from **thin-liquidity overshoots that snap back at the 09:30 ET opening auction**, adapting the Liquidity-of-Time Premium framework (_Borjigin & He, 2025_) to two-sided spot tokenized equities:

- **The Disconnect Strip:** Live & settled off-hours drift across 14 U.S. equities, ETFs, crypto-proxies, and gold (`NVDA`, `TSLA`, `META`, `AMZN`, `GOOGL`, `AAPL`, `INTC`, `MSTR`, `CRCL`, `COIN`, `HOOD`, `SPY`, `QQQ`, `GLD`) across 23 verified Solana USDC pools, with robust percentile drift gauges, dual-issuer dispersion (`xStocks` vs. `Backpack`), single-issuer depeg flags, and opening-bell settlement verdicts (`PRICE_DISCOVERY`, `PARTIAL_OVERSHOOT`, `MIRAGE_REVERSAL`, `STALE_TAPE`, `QUIET_TAPE`).
- **Live Intraday RWA Basis Strip:** Real-time `REGULAR_HOURS` parity monitor comparing Solana DEX execution marks against live 5-minute Wall Street spot, cross-issuer split, Jupiter `$10K` executable round-trip cost, and pool TVL.
- **Snap-Back Dossier & Circadian Session Rail:** Interactive 5-minute OHLCV trajectory with `±1σ` expanding volatility corridor, True Dark window hatching (when both NYSE and CME equity futures are closed), continuous US / EUR / ASIA trading-session rails, macro & extended-hours overlays (`BTC-USD`, `ES=F`, `NQ=F`, `GC=F`), No-Arbitrage friction bands, and live WebSocket candle updates.
- **Cross-Session Ticker Scorecard:** Historical discovery vs. overshoot rates and head-to-head issuer tracking accuracy (`xStocks` vs. `Backpack` median `|Err|` vs. official open and depeg count).
- **Multi-Venue CoinGecko Pro Intelligence:**
  - **Three-Way Venue Matrix (Wall St ↔ CEX Orderbooks ↔ Solana DEXs):** Compares 24/7 CEX prices, spreads, and `±2%` USD orderbook depth against Solana DEX AMMs.
  - **Smart-Money & Arbitrageur Attribution:** Realized-PnL top-trader leaderboard with automatic `TOP TRADER` wallet tagging inside the live/archived Print Tape.
  - **30-Day Holder Adoption & Full Multi-Pool Depth:** Live 30d holder growth sparklines, top-10 concentration, and all Solana DEX pools per wrapper.
  - **Global RWA Ecosystem & 24/7 RWA Perpetuals:** Tokenized stocks market cap, issuer volume share (`bStocks`, `xStocks`, `Ondo`, `Remora`, `Backpack`), and live 24/7 RWA perpetual open interest & funding rates (`NVDA`, `XAU`, `SPY`, `AMZN`, plus `BTC`/`ETH`/`SOL` risk stress).
- **Reproducibility & Distribution:** One-click downloadable **Jupyter Replication Notebook (`.ipynb`)** per dossier, client-side high-DPI **Editorial Card (`.png`)** with 1-click Copy Image, edge-rendered `1200×630` **OpenGraph PNG cards**, dynamic `HTMLRewriter` OG/Twitter meta tags, and automated **RSS 2.0** opening-settlement & Sunday pre-futures dispatches.

---

## How CoinGecko API is used

Between Bells uses CoinGecko Pro REST, Onchain (GeckoTerminal), RWA, Derivatives, and 4-channel WebSocket APIs natively across the application:

| Layer                                  | CoinGecko Endpoint / Channel                                                                                                                                                                                             | Production Usage                                                                                                                                           |
| :------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Onchain Pools & Candles**            | `/onchain/networks/solana/pools/multi/{addresses}`<br>`/onchain/networks/solana/pools/{addr}/ohlcv/minute`<br>`/onchain/networks/solana/pools/{addr}/trades`                                                             | Core 5-minute OHLCV trajectories, reserve snapshots, liquidity fragility baselines, and signed Kyle's λ impact estimation.                                 |
| **Multi-Venue CEX vs. DEX**            | `/coins/{id}/tickers?depth=true`                                                                                                                                                                                         | 24/7 CEX vs. Solana DEX price basis, bid-ask spread, and `±2%` USD orderbook depth comparison.                                                             |
| **RWA Macro & Issuers**                | `/rwas/list`, `/rwas/markets?asset_type=stock`<br>`/rwas/issuers/list`, `/rwas/issuers/{id}`<br>`/coins/categories`                                                                                                      | Global Tokenized Stocks market cap, issuer volume-share breakdown, and active RWA universe indexing.                                                       |
| **Traders, Holders & Multi-Pool**      | `/onchain/networks/solana/tokens/{mint}/top_traders`<br>`/onchain/networks/solana/tokens/{mint}/top_holders`<br>`/onchain/networks/solana/tokens/{mint}/holders_chart`<br>`/onchain/networks/solana/tokens/{mint}/pools` | Realized-PnL trader attribution (`TOP TRADER` badges on Print Tape), live 30d holder adoption sparklines, and full Solana multi-pool liquidity discovery.  |
| **24/7 RWA & Crypto Perps**            | `/derivatives/underlyings`                                                                                                                                                                                               | 24/7 RWA equity perpetual OI & funding (`NVDA`, `XAU`, `SPY`, `AMZN`, `SOXL`) and `BTC`/`ETH`/`SOL` perp stress for Crypto-Proxy tickers.                  |
| **4-Channel WebSocket (`LiveTapeDO`)** | `OnchainTrade` (`G2`), `OnchainSimpleTokenPrice` (`G1`)<br>`OnchainOHLCV` (`G3`), `OnchainPoolStats` (`G5`)                                                                                                              | On-demand Cloudflare Durable Object fans out real-time swap prints, price ticks, 5m live candle updates, and rolling 5m/1h buy-vs-sell orderflow over SSE. |

Additional real-market data sources: **Jupiter Quote API** (`lite-api.jup.ag/swap/v1/quote`) for decimal-agnostic `$1K/$10K/$25K` executable CLMM depth, and **Yahoo Finance** (with optional **Alpaca** fallback) for official NYSE/Nasdaq close/open anchors and extended-hours benchmarks.

Every block that shows CoinGecko data carries a "Powered by CoinGecko API" credit linked to CoinGecko's API page, following CoinGecko's attribution guide. Data from Yahoo Finance and Jupiter is named separately next to it, so it is never credited to CoinGecko.

---

## How Solana is used

Between Bells is built entirely on Solana onchain market data. Everything it measures happens in Solana DEX pools.

- **Instruments:** 14 U.S. equities, ETFs and gold, tokenized by two Solana issuers, xStocks and Backpack Securities. 9 tickers trade under both issuers, which is how the cross-issuer split is measured.
- **Pools:** 23 verified Solana USDC pools (15 Raydium CLMM, 4 Orca, 2 Meteora, 2 ZeroFi), listed with their pool and mint addresses in [`config/pools.json`](config/pools.json).
- **Onchain data, live:** swap prints, price ticks, 5-minute candles and pool stats stream from CoinGecko's onchain WebSocket channels for every pool. Top traders and holders come from the onchain token endpoints.
- **Executable depth:** a 1-minute Cron in the Worker asks the Jupiter Quote API for USDC round trips of $1K, $10K and $25K on each token, which gives the real cost of trading size off-hours, not just the quoted price.
- **Verifiable on Solscan:** every swap on the Print Tape links to its Solana transaction, and every pool and holder wallet links to its Solscan account page.

Between Bells reads Solana; it does not ask for a wallet or send transactions. <!-- TODO: if you add a wallet, Action or Blink before 15 Dec, describe it here -->

---

## What Between Bells adds

<!-- TODO: one or two sentences on how this goes further than the Builder Kit's "Tokenized stocks on Solana" recipe, in your own words -->

- **Opening-bell settlement:** each closure is settled against the official 09:30 ET open and given a verdict (`PRICE_DISCOVERY`, `PARTIAL_OVERSHOOT`, `MIRAGE_REVERSAL`, `STALE_TAPE`, `QUIET_TAPE`).
- **Two issuers, one stock:** xStocks vs. Backpack price split and single-issuer depeg flags.
- **Real cost of size:** Jupiter round-trip quotes next to quoted prices.
- **Reproducible:** a downloadable Jupyter notebook per dossier, plus RSS and Telegram dispatches after every open.

---

## Architecture

All-in-one TypeScript monorepo deployed to **Cloudflare Workers + Static Assets + D1 + Durable Objects** (with an optional local Node/SQLite server for offline development and historical backfill):

```text
.
├── config/
│   └── pools.json              # Verified 14 tickers & 23 Solana USDC pools (xStocks + Backpack)
├── packages/
│   ├── shared/                 # Algorithmic NYSE calendar (Rule 7.2 + Easter/Good Friday) & shared types
│   └── analytics/              # Pure TLP decomposition, ±1σ band, Kyle's λ, convergence, Jupyter builder
├── apps/
│   └── web/                    # React 19 + Vite + Tailwind CSS v4 (Editorial Paper / Bloomberg Ink themes)
└── services/
    ├── worker/                 # Production Cloudflare Worker (Hono API, D1Store, Cron, LiveTapeDO, OG PNG, RSS)
    └── server/                 # Local Node/Hono + SQLite server, pool discovery & historical backfill CLI
```

---

## API Surface

| Endpoint                                                                                                                | Description                                                                                                                                                                              |
| :---------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/status`                                                                                                    | NYSE market clock, regime, countdown, 4-channel WS state, and API telemetry                                                                                                              |
| `GET /api/v1/sessions`                                                                                                  | All archived & live closure sessions with ex-depeg summary KPIs                                                                                                                          |
| `GET /api/v1/sessions/:sessionId/strip`                                                                                 | Full ticker disconnect strip for a session (live DO quote overlay when active)                                                                                                           |
| `GET /api/v1/sessions/:sessionId/tickers/:ticker`                                                                       | Full Snap-Back dossier (5m aligned series, prints, macro benchmarks, no-arb friction)                                                                                                    |
| `GET /api/v1/sessions/:sessionId/tickers/:ticker/notebook`                                                              | Downloadable self-contained Jupyter verification notebook (`.ipynb`)                                                                                                                     |
| `GET /api/v1/tickers/:ticker/history`                                                                                   | Cross-session ticker profile & xStocks vs. Backpack head-to-head accuracy scorecard                                                                                                      |
| `GET /api/v1/tickers/:ticker/intelligence`                                                                              | Edge-cached CoinGecko Pro CEX/DEX depth, top traders, 30d holders, all Solana pools & perps                                                                                              |
| `GET /api/v1/intraday`                                                                                                  | Live `REGULAR_HOURS` Wall St spot vs. Solana DEX basis & Jupiter `$10K` round-trip                                                                                                       |
| `GET /api/v1/rwa/ecosystem`                                                                                             | Edge-cached CoinGecko RWA tokenized stocks macro overview & issuer share                                                                                                                 |
| `GET /api/v1/term-structure`                                                                                            | Empirical TLP term structure by closure duration bucket (ex single-issuer depegs)                                                                                                        |
| `GET /api/v1/stream`                                                                                                    | Server-Sent Events (SSE) stream from `LiveTapeDO` (`heartbeat`, `swap_print`, `price_tick`, `pool_stats`, `ohlcv_tick`)                                                                  |
| `GET /rss.xml`                                                                                                          | RSS 2.0 feed of automated 09:35 ET Opening Settlement & Sunday 18:00 ET Pre-Futures digests                                                                                              |
| `POST /api/v1/telegram/webhook`                                                                                         | Secret-authenticated Telegram Bot webhook (`/widget` interactive terminal + Mini App + Bot API 10.4 `widget_query` & `callback_query`, `/tape`, `/check`, `/split`, `/intraday`, `/rwa`) |
| `POST /api/v1/telegram/sync`                                                                                            | Secret-authenticated bot command menu & webhook `allowed_updates` sync (`message`, `callback_query`, `widget_query`, `shared_widget_query`)                                              |
| `GET /api/v1/og/home.png`<br>`GET /api/v1/og/session/:sessionId.png`<br>`GET /api/v1/og/session/:sessionId/:ticker.png` | Zero-dependency edge-rendered `1200×630` PNG OpenGraph preview cards                                                                                                                     |

---

## Run it as a judge

**No key needed:** the live app at https://betweenbells.online shows everything, including archived sessions.

**Locally, with the free hackathon key:** the Analyst key that Long Tail builders get works as a Pro key. In `.env`, set:

```bash
COINGECKO_API_TIER=pro
COINGECKO_PRO_API_KEY=<your Analyst key>
```

Then follow Setup & Local Run below, and run `pnpm backfill` before `pnpm dev:server`. Without it, the local database starts empty and fills only as the poller runs.

**With a free Demo key:** set `COINGECKO_API_TIER=demo` and `COINGECKO_DEMO_API_KEY`. Live WebSocket streaming is off in this mode, so live prices refresh from REST every 2 minutes instead of streaming.

**With no key at all (sample data):** run

```bash
pnpm install
pnpm build
pnpm dev:sample   # then open http://localhost:3000
```

This starts the local server in `DATA_MODE=fixture`. It generates a sample archive for all 23 pools in `config/pools.json` across five closures (a weeknight pair, a weekend, Thanksgiving and the Black Friday weekend) into `data/sample.sqlite`, and makes no CoinGecko, Jupiter or Yahoo calls. The prices are synthetic, and the app labels them as sample data. Every number on screen still comes out of the same metrics engine that runs on live data. `pnpm sample` rebuilds the sample database from scratch.

On the local server, with any key or none, the intraday basis view, the RWA ecosystem bar and the dossier's market-intelligence panels do not appear: those come from the Cloudflare Worker that serves the live site.

---

## Local Development & Deployment

### Prerequisites

- Node.js `>= 22` and `pnpm`
- A CoinGecko Pro API key (`COINGECKO_PRO_API_KEY`)
- Cloudflare account + `wrangler` (for production deployment)

### Setup & Local Run

```bash
pnpm install
cp .env.example .env
# Add your COINGECKO_PRO_API_KEY to .env

pnpm build
pnpm check       # Biome formatting & lint verification
pnpm test        # Runs NYSE calendar, TLP analytics, OG card, API security & Telegram Widget suite (31 tests)
pnpm typecheck   # Typechecks all 5 workspace packages
```

To run locally against SQLite + Vite dev server:

```bash
pnpm backfill    # Optional: seed historical sessions into local SQLite
pnpm dev:server  # Starts local Hono API on http://localhost:3000
pnpm dev:web     # Starts Vite frontend on http://localhost:5173
```

### Deploy to Cloudflare Workers + D1

If self-hosting a fork, create your own D1 database (`npx wrangler d1 create between-bells-db`) and update `database_id` and `routes` in `services/worker/wrangler.jsonc` before deploying:

```bash
# 1. Apply D1 migrations (0001_init.sql & 0002_hardening_and_quant.sql)
cd services/worker
npx wrangler d1 migrations apply between-bells-db --remote

# 2. Set your CoinGecko Pro API key as a Worker secret
npx wrangler secret put COINGECKO_PRO_API_KEY

# Optional: enable automated Telegram channel dispatches & interactive bot webhook
# npx wrangler secret put TELEGRAM_BOT_TOKEN
# npx wrangler secret put TELEGRAM_CHANNEL_ID
# npx wrangler secret put TELEGRAM_WEBHOOK_SECRET

# 3. Build web assets + deploy Worker, Durable Object, and 1-minute Cron trigger
cd ../..
pnpm deploy:cf
```

After deploying with Telegram secrets configured, register bot commands and webhook updates once via `POST /api/v1/telegram/sync` with your `x-telegram-bot-api-secret-token` header.

---

## License

Licensed under the [Apache License, Version 2.0](LICENSE).

Powered by [CoinGecko API](https://www.coingecko.com/en/api/?utm_source=between-bells&utm_medium=referral).
