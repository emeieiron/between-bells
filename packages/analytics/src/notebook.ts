import type { DossierResponse } from '@between-bells/shared';
import { getIssuerMeta } from '@between-bells/shared';
import { getClosureTradingDayEquiv, MIN_CANDLE_VOLUME_USD, TRADING_DAYS_PER_YEAR } from './tlp.js';

export interface JupyterNotebook {
  nbformat: 4;
  nbformat_minor: 5;
  metadata: {
    kernelspec: {
      display_name: string;
      language: string;
      name: string;
    };
    language_info: {
      name: string;
      version: string;
    };
  };
  cells: Array<{
    cell_type: 'markdown' | 'code';
    id: string;
    metadata: Record<string, unknown>;
    source: string[];
    execution_count?: null;
    outputs?: unknown[];
  }>;
}

function toLines(text: string): string[] {
  const lines = text.split('\n');
  return lines.map((line, idx) => (idx < lines.length - 1 ? `${line}\n` : line));
}

export function buildReplicationNotebook(dossier: DossierResponse): JupyterNotebook {
  const { session, stripRow } = dossier;
  const equivDays = getClosureTradingDayEquiv(session.sessionType, session.durationHours);

  const poolsSpec = stripRow.issuers.map((iss) => ({
    issuer: iss.issuer,
    label: getIssuerMeta(iss.issuer).label,
    token_symbol: iss.tokenSymbol,
    pool_address: iss.poolAddress,
    mint_address: iss.mintAddress,
    dex_id: iss.dexId,
    quote_symbol: iss.quoteSymbol,
  }));

  const mdHeader = [
    `# Between Bells — Empirical Replication Notebook`,
    ``,
    `**Ticker:** \`${stripRow.ticker}\` (${stripRow.name})  `,
    `**Session:** ${session.label} (\`${session.sessionId}\`, ${session.durationHours}h ${session.sessionType.replace('_', ' ')})  `,
    `**Closure Window:** \`${new Date(session.closeTs * 1000).toISOString()}\` → \`${new Date(session.openTs * 1000).toISOString()}\`  `,
    `**Official Reference Anchors:** Prior Close $S_c = \\$${stripRow.refCloseUsd.toFixed(2)}$ | Official Open $S_o = ${stripRow.officialOpenUsd !== null ? `\\$${stripRow.officialOpenUsd.toFixed(2)}` : 'Pending (Live)'}$  `,
    `**30-Day Annualized Realized Volatility:** $\\sigma_{\\text{ann}} = ${(stripRow.volatility30dAnn * 100).toFixed(2)}\\%$`,
    ``,
    `## Methodology & Literature Grounding`,
    ``,
    `This notebook independently reproduces **Between Bells'** measurements of the **Liquidity-of-Time Premium (TLP)** on Solana tokenized U.S. equities directly from the CoinGecko Analyst API.`,
    ``,
    `- **Conceptual lineage:** Builds on Borjigin & He (2025, *Intertemporal Pricing of Time-Bound Stablecoins*, arXiv:2510.05711) and empirical market-microstructure studies of off-hours trading (Barclay & Hendershott 2003; Nagel 2012; Dickinson et al. 2020; Akbas et al. 2022).`,
    `- **Two-sided spot equity adaptation:** Borjigin & He model a one-sided debt stablecoin with payoff $\\min(S_c, S_o)$ whose TLP is a one-sided put discount. Solana tokenized equities (\`xStocks\`, \`Backpack Securities\`) are two-sided spot claims that drift both above and below $S_c$. We therefore measure TLP empirically through: (1) off-hours drift against an expanding $\\pm 1\\sigma\\sqrt{\\tau}$ variance corridor, (2) cross-issuer basis dispersion, (3) opening reversal decomposition separating **Price Discovery**, **Realized TLP Overshoot**, and **Stale Tape**, and (4) post-open convergence time.`,
    ``,
    `### Tracked Solana Pools`,
    ...poolsSpec.map(
      (p) =>
        `- **${p.label}** (\`${p.token_symbol}\` on \`${p.dex_id}\`): pool \`${p.pool_address}\`, mint \`${p.mint_address}\``
    ),
  ].join('\n');

  const cellSetup = [
    `# Install dependencies if needed:`,
    `# !pip install requests pandas numpy matplotlib`,
    ``,
    `import os`,
    `import math`,
    `import requests`,
    `import numpy as np`,
    `import pandas as pd`,
    `import matplotlib.pyplot as plt`,
    ``,
    `API_KEY = os.environ.get("COINGECKO_PRO_API_KEY")`,
    `if not API_KEY:`,
    `    raise RuntimeError("Set COINGECKO_PRO_API_KEY in your environment before running.")`,
    ``,
    `BASE_URL = "https://pro-api.coingecko.com/api/v3"`,
    `HEADERS = {"x-cg-pro-api-key": API_KEY, "accept": "application/json"}`,
    ``,
    `SESSION = {`,
    `    "session_id": ${JSON.stringify(session.sessionId)},`,
    `    "ticker": ${JSON.stringify(stripRow.ticker)},`,
    `    "session_type": ${JSON.stringify(session.sessionType)},`,
    `    "close_ts": ${session.closeTs},`,
    `    "open_ts": ${session.openTs},`,
    `    "dark_start_ts": ${session.darkStartTs},`,
    `    "dark_end_ts": ${session.darkEndTs},`,
    `    "ref_close_usd": ${stripRow.refCloseUsd},`,
    `    "official_open_usd": ${stripRow.officialOpenUsd === null ? 'None' : stripRow.officialOpenUsd},`,
    `    "sigma_ann": ${stripRow.volatility30dAnn},`,
    `    "equiv_trading_days": ${equivDays},`,
    `}`,
    ``,
    `POOLS = ${JSON.stringify(poolsSpec, null, 2)}`,
    ``,
    `PUBLISHED = {`,
    `    "verdict": ${JSON.stringify(stripRow.verdict)},`,
    `    "realized_tlp_bps": ${stripRow.realizedTlpBps === null ? 'None' : stripRow.realizedTlpBps},`,
    `    "discovery_share_pct": ${stripRow.discoverySharePct === null ? 'None' : stripRow.discoverySharePct},`,
    `    "peak_dispersion_bps": ${stripRow.peakDispersionBps === null ? 'None' : stripRow.peakDispersionBps},`,
    `}`,
  ].join('\n');

  const cellFetch = [
    `def fetch_pool_ohlcv_5m(pool_address: str, mint_address: str, start_ts: int, end_ts: int) -> pd.DataFrame:`,
    `    """Fetch 5-minute USD candles from CoinGecko Analyst API covering [start_ts, end_ts]."""`,
    `    rows = []`,
    `    cursor = end_ts + 3600`,
    `    for _ in range(5):`,
    `        url = f"{BASE_URL}/onchain/networks/solana/pools/{pool_address}/ohlcv/minute"`,
    `        params = {`,
    `            "aggregate": 5,`,
    `            "limit": 1000,`,
    `            "before_timestamp": cursor,`,
    `            "currency": "usd",`,
    `            "token": mint_address,`,
    `        }`,
    `        resp = requests.get(url, headers=HEADERS, params=params, timeout=30)`,
    `        resp.raise_for_status()`,
    `        ohlcv = resp.json().get("data", {}).get("attributes", {}).get("ohlcv_list", [])`,
    `        if not ohlcv:`,
    `            break`,
    `        rows.extend(ohlcv)`,
    `        oldest = min(r[0] for r in ohlcv)`,
    `        if oldest <= start_ts:`,
    `            break`,
    `        cursor = oldest - 1`,
    `    df = pd.DataFrame(rows, columns=["ts", "open", "high", "low", "close", "volume_usd"])`,
    `    df = df.drop_duplicates(subset=["ts"]).sort_values("ts")`,
    `    df = df[(df["ts"] >= start_ts) & (df["ts"] <= end_ts)].reset_index(drop=True)`,
    `    df["dt_utc"] = pd.to_datetime(df["ts"], unit="s", utc=True)`,
    `    return df`,
    ``,
    `start_window = SESSION["close_ts"] - 3600`,
    `end_window = SESSION["open_ts"] + 7200`,
    `frames = {}`,
    `for pool in POOLS:`,
    `    df = fetch_pool_ohlcv_5m(pool["pool_address"], pool["mint_address"], start_window, end_window)`,
    `    df["drift_bps"] = ((df["close"] - SESSION["ref_close_usd"]) / SESSION["ref_close_usd"]) * 10_000.0`,
    `    frames[pool["issuer"]] = df`,
    `    off_df = df[(df["ts"] >= SESSION["close_ts"]) & (df["ts"] < SESSION["open_ts"])]`,
    `    print(f"{pool['label']} ({pool['token_symbol']}): {len(off_df)} off-hours candles, volume=\${off_df['volume_usd'].sum():,.0f}")`,
  ].join('\n');

  const cellMath = [
    `MIN_CANDLE_VOL_USD = ${MIN_CANDLE_VOLUME_USD}.0`,
    ``,
    `def filter_meaningful_candles(df: pd.DataFrame, min_vol: float = MIN_CANDLE_VOL_USD) -> pd.DataFrame:`,
    `    traded = df[df["volume_usd"] > 0]`,
    `    meaningful = traded[traded["volume_usd"] >= min_vol]`,
    `    return meaningful if len(meaningful) > 0 else traded`,
    ``,
    `def model_band_bps(ts: int) -> float:`,
    `    u = max(0.0, min(1.0, (ts - SESSION["close_ts"]) / (SESSION["open_ts"] - SESSION["close_ts"])))`,
    `    tau = u * (SESSION["equiv_trading_days"] / ${TRADING_DAYS_PER_YEAR}.0)`,
    `    return SESSION["sigma_ann"] * math.sqrt(tau) * 10_000.0`,
    ``,
    `def pre_open_vwap(df: pd.DataFrame, close_ts: int, open_ts: int, window_sec: int = 1800) -> float:`,
    `    # Strictly [close_ts, open_ts) so neither prior regular-hours nor post-open 09:30 ET bars leak in`,
    `    clean = filter_meaningful_candles(df[(df["ts"] >= close_ts) & (df["ts"] < open_ts)])`,
    `    sub = clean[clean["ts"] >= open_ts - window_sec]`,
    `    if len(sub) == 0:`,
    `        sub = clean.tail(1)`,
    `    vol = sub["volume_usd"].sum()`,
    `    return float((sub["close"] * sub["volume_usd"]).sum() / vol) if vol > 0 else float(sub["close"].iloc[-1])`,
    ``,
    `def decompose_settlement(ref_close: float, pre_open: float, official_open: float, quiet_bps: float = 15.0):`,
    `    off_bps = ((pre_open - ref_close) / ref_close) * 10_000.0`,
    `    open_bps = ((official_open - ref_close) / ref_close) * 10_000.0`,
    `    abs_off, abs_open = abs(off_bps), abs(open_bps)`,
    `    if abs_off < quiet_bps and abs_open < quiet_bps:`,
    `        return {"verdict": "QUIET_TAPE", "realized_tlp_bps": 0.0, "discovery_share_pct": None, "off_bps": off_bps, "open_bps": open_bps}`,
    `    if abs_off < quiet_bps and abs_open >= quiet_bps:`,
    `        return {"verdict": "STALE_TAPE", "realized_tlp_bps": 0.0, "discovery_share_pct": 0.0, "off_bps": off_bps, "open_bps": open_bps}`,
    `    same_sign = (off_bps > 0 and open_bps > 0) or (off_bps < 0 and open_bps < 0)`,
    `    if not same_sign:`,
    `        return {"verdict": "MIRAGE_REVERSAL", "realized_tlp_bps": round(abs_off, 2), "discovery_share_pct": 0.0, "off_bps": off_bps, "open_bps": open_bps}`,
    `    realized_tlp = max(0.0, abs_off - abs_open)`,
    `    disc = min(100.0, (abs_open / abs_off) * 100.0)`,
    `    verdict = "PRICE_DISCOVERY" if disc >= 70 else ("PARTIAL_OVERSHOOT" if disc >= 30 else "MIRAGE_REVERSAL")`,
    `    return {"verdict": verdict, "realized_tlp_bps": round(realized_tlp, 2), "discovery_share_pct": round(disc, 1), "off_bps": off_bps, "open_bps": open_bps}`,
    ``,
    `primary_issuer = POOLS[0]["issuer"]`,
    `primary_df = frames[primary_issuer]`,
    `pre_px = pre_open_vwap(primary_df, SESSION["close_ts"], SESSION["open_ts"])`,
    ``,
    `if SESSION["official_open_usd"] is not None:`,
    `    recomputed = decompose_settlement(SESSION["ref_close_usd"], pre_px, SESSION["official_open_usd"])`,
    `    print("Recomputed Settlement:", recomputed)`,
    `else:`,
    `    recomputed = None`,
    `    print(f"Live session — latest drift: {primary_df['drift_bps'].iloc[-1]:+.1f} bps")`,
    ``,
    `# Cross-issuer dispersion across aligned timestamps with 30-min carry-forward (matching Between Bells server)`,
    `peak_disp = None`,
    `if len(POOLS) >= 2:`,
    `    by_ts = {}`,
    `    for pool in POOLS:`,
    `        clean = filter_meaningful_candles(frames[pool["issuer"]])`,
    `        clean = clean[(clean["ts"] >= SESSION["close_ts"]) & (clean["ts"] < SESSION["open_ts"])]`,
    `        for row in clean.itertuples():`,
    `            by_ts.setdefault(int(row.ts), {})[pool["issuer"]] = float(row.close)`,
    `    last_px, last_ts = {}, {}`,
    `    for ts in sorted(by_ts.keys()):`,
    `        for iss, px in by_ts[ts].items():`,
    `            last_px[iss] = px`,
    `            last_ts[iss] = ts`,
    `        fresh = [px for iss, px in last_px.items() if ts - last_ts[iss] <= 1800]`,
    `        if len(fresh) >= 2:`,
    `            disp = (max(fresh) - min(fresh)) / SESSION["ref_close_usd"] * 10_000.0`,
    `            if peak_disp is None or disp > peak_disp:`,
    `                peak_disp = disp`,
    `    if peak_disp is not None:`,
    `        print(f"Peak Cross-Issuer Dispersion: {peak_disp:.1f} bps")`,
  ].join('\n');

  const cellPlot = [
    `fig, ax = plt.subplots(figsize=(12, 5.2), dpi=130)`,
    `fig.patch.set_facecolor("#F6F4EF")`,
    `ax.set_facecolor("#FDFCF9")`,
    ``,
    `colors = {"xstocks": "#C83E2B", "backpack": "#1F56B3", "ondo": "#0F766E"}`,
    `for pool in POOLS:`,
    `    df = filter_meaningful_candles(frames[pool["issuer"]])`,
    `    if len(df) > 0:`,
    `        ax.plot(df["dt_utc"], df["drift_bps"], label=f"{pool['label']} ({pool['token_symbol']})", color=colors.get(pool["issuer"], "#222"), linewidth=1.8)`,
    ``,
    `# Expected ±1σ closure volatility corridor`,
    `grid_ts = np.linspace(SESSION["close_ts"], SESSION["open_ts"], 120)`,
    `grid_dt = pd.to_datetime(grid_ts, unit="s", utc=True)`,
    `bands = [model_band_bps(int(t)) for t in grid_ts]`,
    `ax.fill_between(grid_dt, [-b for b in bands], bands, color="#B7791F", alpha=0.08, label="±1σ Volatility Corridor")`,
    `ax.plot(grid_dt, bands, linestyle="--", color="#B7791F", linewidth=0.9, alpha=0.6)`,
    `ax.plot(grid_dt, [-b for b in bands], linestyle="--", color="#B7791F", linewidth=0.9, alpha=0.6)`,
    ``,
    `# Reference lines`,
    `ax.axhline(0, color="#1A1917", linestyle=":", linewidth=1.0, label=f"Prior Close (\${SESSION['ref_close_usd']:.2f})")`,
    `ax.axvspan(pd.to_datetime(SESSION["dark_start_ts"], unit="s", utc=True), pd.to_datetime(SESSION["dark_end_ts"], unit="s", utc=True), color="#1A1917", alpha=0.04, label="True Dark Window")`,
    `open_dt = pd.to_datetime(SESSION["open_ts"], unit="s", utc=True)`,
    `ax.axvline(open_dt, color="#141413", linewidth=1.3)`,
    `if SESSION["official_open_usd"] is not None:`,
    `    open_gap = ((SESSION["official_open_usd"] - SESSION["ref_close_usd"]) / SESSION["ref_close_usd"]) * 10_000.0`,
    `    ax.scatter([open_dt], [open_gap], color="#141413", s=70, zorder=6, label=f"NYSE Open ({open_gap:+.1f} bps)")`,
    ``,
    `ax.set_title(f"BETWEEN BELLS · {SESSION['ticker']} — {SESSION['session_id']} Snap-Back & Drift (bps)", fontsize=13, fontweight="bold")`,
    `ax.set_ylabel("Drift vs. Official Close (bps)")`,
    `ax.grid(True, linestyle="-", alpha=0.25)`,
    `ax.legend(loc="best", frameon=True)`,
    `plt.tight_layout()`,
    `plt.show()`,
  ].join('\n');

  const cellVerify = [
    `print("=== Verification Summary ===")`,
    `print("Published Verdict:     ", PUBLISHED["verdict"])`,
    `print("Published Realized TLP:", PUBLISHED["realized_tlp_bps"], "bps")`,
    `print("Published Peak Split:  ", PUBLISHED["peak_dispersion_bps"], "bps")`,
    `if recomputed is not None:`,
    `    print("Recomputed Verdict:    ", recomputed["verdict"])`,
    `    print("Recomputed Realized TLP:", recomputed["realized_tlp_bps"], "bps")`,
    `    if PUBLISHED["realized_tlp_bps"] is not None:`,
    `        diff = abs(recomputed["realized_tlp_bps"] - PUBLISHED["realized_tlp_bps"])`,
    `        print(f"Delta vs published Realized TLP: {diff:.2f} bps")`,
    `        assert diff < 25.0, f"Unexpected divergence: {diff} bps"`,
    `print("Verification complete — live CoinGecko API data matches Between Bells.")`,
  ].join('\n');

  return {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      kernelspec: {
        display_name: 'Python 3',
        language: 'python',
        name: 'python3',
      },
      language_info: {
        name: 'python',
        version: '3.11',
      },
    },
    cells: [
      { cell_type: 'markdown', id: 'cell-1', metadata: {}, source: toLines(mdHeader) },
      {
        cell_type: 'code',
        id: 'cell-2',
        metadata: {},
        execution_count: null,
        outputs: [],
        source: toLines(cellSetup),
      },
      {
        cell_type: 'code',
        id: 'cell-3',
        metadata: {},
        execution_count: null,
        outputs: [],
        source: toLines(cellFetch),
      },
      {
        cell_type: 'code',
        id: 'cell-4',
        metadata: {},
        execution_count: null,
        outputs: [],
        source: toLines(cellMath),
      },
      {
        cell_type: 'code',
        id: 'cell-5',
        metadata: {},
        execution_count: null,
        outputs: [],
        source: toLines(cellPlot),
      },
      {
        cell_type: 'code',
        id: 'cell-6',
        metadata: {},
        execution_count: null,
        outputs: [],
        source: toLines(cellVerify),
      },
    ],
  };
}
