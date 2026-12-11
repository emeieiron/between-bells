import type { DossierResponse } from '@between-bells/shared';
import { getIssuerMeta } from '@between-bells/shared';
import { formatBps, formatEtTime, formatPctFromBps, formatUsd, verdictMeta } from './format';

/**
 * Draws the Between Bells origami snap-back brand mark (Option A) crisply at any size.
 */
function drawBrandMark(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  isDark: boolean
): void {
  const s = size / 100;
  const r = size * 0.22;

  ctx.save();
  ctx.translate(x, y);

  // Rounded obsidian tile
  ctx.beginPath();
  ctx.moveTo(r, 0);
  ctx.lineTo(size - r, 0);
  ctx.quadraticCurveTo(size, 0, size, r);
  ctx.lineTo(size, size - r);
  ctx.quadraticCurveTo(size, size, size - r, size);
  ctx.lineTo(r, size);
  ctx.quadraticCurveTo(0, size, 0, size - r);
  ctx.lineTo(0, r);
  ctx.quadraticCurveTo(0, 0, r, 0);
  ctx.closePath();
  ctx.fillStyle = '#0E0F11';
  ctx.fill();

  if (isDark) {
    ctx.strokeStyle = '#2B3240';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  const fillPoly = (pts: ReadonlyArray<readonly [number, number]>, color: string) => {
    ctx.beginPath();
    pts.forEach(([px, py], idx) => {
      if (idx === 0) ctx.moveTo(px * s, py * s);
      else ctx.lineTo(px * s, py * s);
    });
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  };

  // Top-right vermilion underside fold + subtle crease shadow
  fillPoly(
    [
      [63, 16],
      [81, 35.5],
      [50.5, 49],
    ],
    '#E54428'
  );
  fillPoly(
    [
      [63, 16],
      [55, 47],
      [50.5, 49],
    ],
    '#B52F1A'
  );
  // Bottom-left vermilion underside fold
  fillPoly(
    [
      [19, 65],
      [49, 52.5],
      [35, 81.5],
    ],
    '#E54428'
  );
  // Left alabaster ribbon
  fillPoly(
    [
      [39, 16],
      [63, 16],
      [49, 52.5],
      [19, 65],
    ],
    '#F5F1E6'
  );
  // Right alabaster ribbon
  fillPoly(
    [
      [51.5, 48.5],
      [81, 35.5],
      [62.5, 80],
      [42.5, 84],
    ],
    '#F5F1E6'
  );

  ctx.restore();
}

/**
 * Renders a self-contained, high-DPI (2x pixel ratio, 1200x675 logical)
 * newspaper-grade Editorial Card PNG directly onto an HTML5 <canvas>.
 */
export function renderEditorialCardCanvas(
  canvas: HTMLCanvasElement,
  dossier: DossierResponse,
  opts: { theme: 'light' | 'dark'; showBand: boolean; sample?: boolean }
): void {
  const W = 1200;
  const H = 675;
  const DPR = 2;
  canvas.width = W * DPR;
  canvas.height = H * DPR;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(DPR, DPR);

  const isDark = opts.theme === 'dark';
  const pal = {
    bg: isDark ? '#0D0F12' : '#F6F4EF',
    card: isDark ? '#14181E' : '#FDFCF9',
    rule: isDark ? '#252B35' : '#DDD8CE',
    strong: isDark ? '#ECEAE4' : '#1A1917',
    ink: isDark ? '#ECEAE4' : '#141413',
    muted: isDark ? '#8D95A3' : '#5E5B55',
    xstocks: isDark ? '#F06449' : '#C83E2B',
    backpack: isDark ? '#4E8DF5' : '#1F56B3',
    amber: isDark ? '#FBBF24' : '#B7791F',
    positive: isDark ? '#34D399' : '#1A7F4B',
    negative: isDark ? '#F87171' : '#B8292F',
    hatch: isDark ? 'rgba(236,234,228,0.045)' : 'rgba(20,20,19,0.045)',
  };

  const { session, stripRow, series } = dossier;
  const vm = verdictMeta(stripRow.verdict);

  // Background
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, W, H);

  // Outer architectural frame
  ctx.strokeStyle = pal.strong;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(24, 24, W - 48, H - 48);

  // Masthead lockup: Option A mark + wordmark + clean session dates
  drawBrandMark(ctx, 48, 39, 34, isDark);

  ctx.fillStyle = pal.ink;
  ctx.font = '700 21px "Newsreader", Georgia, serif';
  ctx.fillText('BETWEEN BELLS', 94, 63);
  const brandW = ctx.measureText('BETWEEN BELLS').width;

  ctx.fillStyle = pal.muted;
  ctx.font = '500 11px "Inter", sans-serif';
  ctx.fillText(
    `·   ${session.label.toUpperCase()}   ·   ${session.closeDate} → ${session.openDate}`,
    94 + brandW + 16,
    61
  );

  // Verdict badge top-right (aligned with masthead lockup)
  const badgeColor =
    vm.tone === 'positive'
      ? pal.positive
      : vm.tone === 'negative'
        ? pal.negative
        : vm.tone === 'amber'
          ? pal.amber
          : pal.strong;
  ctx.font = '600 11px "JetBrains Mono", monospace';
  const badgeW = ctx.measureText(vm.label).width + 24;
  ctx.strokeStyle = badgeColor;
  ctx.lineWidth = 1.25;
  ctx.strokeRect(W - 48 - badgeW, 44, badgeW, 24);
  ctx.fillStyle = badgeColor;
  ctx.fillText(vm.label, W - 48 - badgeW + 12, 60);

  // Top structural divider
  ctx.strokeStyle = pal.strong;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(48, 86);
  ctx.lineTo(W - 48, 86);
  ctx.stroke();

  // Headline row
  ctx.fillStyle = pal.ink;
  ctx.font = '700 34px "Newsreader", Georgia, serif';
  ctx.fillText(`${stripRow.ticker}`, 48, 128);
  const tickerW = ctx.measureText(stripRow.ticker).width;

  ctx.fillStyle = pal.muted;
  ctx.font = '400 20px "Newsreader", Georgia, serif';
  ctx.fillText(`— ${stripRow.name}`, 48 + tickerW + 12, 126, 440);

  // Right-side close → open anchors
  ctx.textAlign = 'right';
  ctx.fillStyle = pal.muted;
  ctx.font = '600 10px "Inter", sans-serif';
  ctx.fillText('CLOSE → OPEN', W - 48, 108);
  ctx.fillStyle = pal.ink;
  ctx.font = '600 16px "JetBrains Mono", monospace';
  const openStr =
    stripRow.officialOpenUsd !== null
      ? `${formatUsd(stripRow.officialOpenUsd)} (${formatPctFromBps(stripRow.officialGapBps)})`
      : 'LIVE TAPE';
  ctx.fillText(`${formatUsd(stripRow.refCloseUsd)}  →  ${openStr}`, W - 48, 130);
  ctx.textAlign = 'left';

  // Chart panel
  const cX = 48;
  const cY = 150;
  const cW = W - 96;
  const cH = 336;
  ctx.fillStyle = pal.card;
  ctx.fillRect(cX, cY, cW, cH);
  ctx.strokeStyle = pal.rule;
  ctx.lineWidth = 1;
  ctx.strokeRect(cX, cY, cW, cH);

  // Plot geometry inside chart panel
  const padL = 62;
  const padR = 24;
  const padT = 26;
  const padB = 34;
  const pX = cX + padL;
  const pY = cY + padT;
  const pW = cW - padL - padR;
  const pH = cH - padT - padB;

  if (series.length > 1) {
    const minTs = Math.min(series[0].ts, session.closeTs);
    const maxTs = Math.max(
      series[series.length - 1].ts,
      session.status === 'settled' ? session.openTs + 1800 : series[series.length - 1].ts
    );
    const spanTs = Math.max(1, maxTs - minTs);

    let minY = -40;
    let maxY = 40;
    for (const pt of series) {
      for (const v of Object.values(pt.issuers)) {
        if (v.driftBps < minY) minY = v.driftBps;
        if (v.driftBps > maxY) maxY = v.driftBps;
      }
      if (opts.showBand) {
        if (pt.bandBps > maxY) maxY = pt.bandBps;
        if (-pt.bandBps < minY) minY = -pt.bandBps;
      }
    }
    if (stripRow.officialGapBps !== null) {
      minY = Math.min(minY, stripRow.officialGapBps);
      maxY = Math.max(maxY, stripRow.officialGapBps);
    }
    const yMargin = Math.max(20, (maxY - minY) * 0.14);
    minY -= yMargin;
    maxY += yMargin;

    const toX = (ts: number) => pX + ((ts - minTs) / spanTs) * pW;
    const toY = (bps: number) => pY + pH - ((bps - minY) / (maxY - minY)) * pH;

    // Shaded True Dark Window (only when darkEndTs > darkStartTs)
    if (session.darkEndTs > session.darkStartTs) {
      const darkX1 = Math.max(pX, toX(session.darkStartTs));
      const darkX2 = Math.min(pX + pW, toX(session.darkEndTs));
      if (darkX2 > darkX1) {
        ctx.fillStyle = pal.hatch;
        ctx.fillRect(darkX1, pY, darkX2 - darkX1, pH);
      }
    }

    // Horizontal gridlines & labels
    const yTicks = 5;
    ctx.font = '500 10px "JetBrains Mono", monospace';
    for (let i = 0; i <= yTicks; i++) {
      const val = minY + ((maxY - minY) * i) / yTicks;
      const y = toY(val);
      ctx.strokeStyle = pal.rule;
      ctx.lineWidth = 0.75;
      ctx.beginPath();
      ctx.moveTo(pX, y);
      ctx.lineTo(pX + pW, y);
      ctx.stroke();

      ctx.fillStyle = pal.muted;
      ctx.textAlign = 'right';
      ctx.fillText(`${val > 0 ? '+' : ''}${Math.round(val)}`, pX - 8, y + 3);
    }
    ctx.textAlign = 'left';

    // Zero anchor line
    const zeroY = toY(0);
    ctx.save();
    ctx.strokeStyle = pal.strong;
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pX, zeroY);
    ctx.lineTo(pX + pW, zeroY);
    ctx.stroke();
    ctx.restore();

    // Optional ±1σ corridor
    if (opts.showBand) {
      const closurePts = series.filter((pt) => pt.ts >= session.closeTs && pt.ts <= session.openTs);
      if (closurePts.length > 1) {
        ctx.fillStyle = isDark ? 'rgba(251, 191, 36, 0.08)' : 'rgba(183, 121, 31, 0.08)';
        ctx.beginPath();
        closurePts.forEach((pt, idx) => {
          const x = toX(pt.ts);
          const y = toY(pt.bandBps);
          if (idx === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        for (let i = closurePts.length - 1; i >= 0; i--) {
          ctx.lineTo(toX(closurePts[i].ts), toY(-closurePts[i].bandBps));
        }
        ctx.closePath();
        ctx.fill();

        ctx.save();
        ctx.strokeStyle = pal.amber;
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1;
        for (const sign of [1, -1]) {
          ctx.beginPath();
          closurePts.forEach((pt, idx) => {
            const x = toX(pt.ts);
            const y = toY(sign * pt.bandBps);
            if (idx === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          });
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // Issuer polylines
    for (const iss of stripRow.issuers) {
      const meta = getIssuerMeta(iss.issuer);
      const color = isDark ? meta.colorInk : meta.colorPaper;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.25;
      ctx.beginPath();
      let started = false;
      for (const pt of series) {
        const val = pt.issuers[iss.issuer];
        if (!val) {
          started = false;
          continue;
        }
        const x = toX(pt.ts);
        const y = toY(val.driftBps);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }

    // NYSE Open line & marker
    if (session.openTs >= minTs && session.openTs <= maxTs) {
      const ox = toX(session.openTs);
      ctx.strokeStyle = pal.strong;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(ox, pY);
      ctx.lineTo(ox, pY + pH);
      ctx.stroke();

      ctx.fillStyle = pal.strong;
      ctx.font = '600 10px "Inter", sans-serif';
      ctx.fillText('NYSE OPEN', Math.min(ox + 6, pX + pW - 72), pY + 12);

      if (stripRow.officialGapBps !== null) {
        const oy = toY(stripRow.officialGapBps);
        ctx.fillStyle = pal.strong;
        ctx.beginPath();
        ctx.arc(ox, oy, 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = pal.card;
        ctx.beginPath();
        ctx.arc(ox, oy, 2.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // X-axis timestamps along chart bottom
    ctx.fillStyle = pal.muted;
    ctx.font = '500 10px "JetBrains Mono", monospace';
    for (let i = 0; i <= 4; i++) {
      const ts = Math.round(minTs + (spanTs * i) / 4);
      const tx = toX(ts);
      ctx.textAlign = i === 0 ? 'left' : i === 4 ? 'right' : 'center';
      ctx.fillText(formatEtTime(ts), tx, cY + cH - 10);
    }
    ctx.textAlign = 'left';

    // Legend inside top-left of chart
    let lx = pX + 10;
    const ly = pY + 14;
    ctx.font = '600 11px "Inter", sans-serif';
    for (const iss of stripRow.issuers) {
      const meta = getIssuerMeta(iss.issuer);
      const color = isDark ? meta.colorInk : meta.colorPaper;
      ctx.fillStyle = color;
      ctx.fillRect(lx, ly - 8, 12, 3);
      ctx.fillStyle = pal.ink;
      const lbl = `${meta.shortLabel} (${iss.tokenSymbol})`;
      ctx.fillText(lbl, lx + 17, ly - 3);
      lx += ctx.measureText(lbl).width + 36;
    }
    if (opts.showBand) {
      ctx.fillStyle = pal.amber;
      ctx.fillRect(lx, ly - 8, 12, 2);
      ctx.fillText('±1σ Corridor', lx + 17, ly - 3);
    }
  }

  // 4-cell Architectural KPI Strip at bottom
  const kpiY = 504;
  const kpiH = 92;
  const kpiW = (W - 96) / 4;
  const kpis = [
    {
      label: stripRow.verdict === 'LIVE' ? 'LIVE DRIFT' : 'REALIZED TLP',
      value:
        stripRow.verdict === 'LIVE'
          ? formatBps(stripRow.primaryDriftBps)
          : formatBps(stripRow.realizedTlpBps, false),
      sub:
        stripRow.discoverySharePct !== null
          ? `${stripRow.discoverySharePct.toFixed(0)}% Price Discovery`
          : `Expected ±${Math.round(stripRow.expectedBandBps)} bps`,
    },
    {
      label: 'PEAK ISSUER SPLIT',
      value:
        stripRow.peakDispersionBps !== null
          ? formatBps(stripRow.peakDispersionBps, false)
          : 'Single',
      sub: stripRow.isDualIssuer ? 'xStocks vs. Backpack' : 'Solana DEX',
    },
    {
      label: 'OFF-HOURS VOLUME',
      value: formatUsd(stripRow.totalVolumeUsd, true),
      sub:
        stripRow.convergenceMinutes !== null
          ? `Converged in ${stripRow.convergenceMinutes}m`
          : `30d Vol ${(stripRow.volatility30dAnn * 100).toFixed(1)}%`,
    },
    {
      label: '1% DEPTH FLOOR',
      value: formatUsd(stripRow.costToMove1PctUsd, true),
      sub:
        stripRow.empiricalImpactBpsPer10k !== null
          ? `Impact ${stripRow.empiricalImpactBpsPer10k.toFixed(1)} bps/$10k`
          : 'Solana CLMM',
    },
  ];

  kpis.forEach((k, idx) => {
    const x = 48 + idx * kpiW;
    ctx.fillStyle = pal.card;
    ctx.fillRect(x, kpiY, kpiW, kpiH);
    ctx.strokeStyle = pal.rule;
    ctx.lineWidth = 1;
    ctx.strokeRect(x, kpiY, kpiW, kpiH);

    ctx.fillStyle = pal.muted;
    ctx.font = '600 10px "Inter", sans-serif';
    ctx.fillText(k.label, x + 16, kpiY + 24);

    ctx.fillStyle = pal.ink;
    ctx.font = '600 24px "JetBrains Mono", monospace';
    ctx.fillText(k.value, x + 16, kpiY + 56);

    ctx.fillStyle = pal.muted;
    ctx.font = '400 11px "Inter", sans-serif';
    ctx.fillText(k.sub, x + 16, kpiY + 76);
  });

  // Editorial footer: CoinGecko attribution, or a sample-data label when the tape is generated
  ctx.fillStyle = pal.muted;
  ctx.font = '500 11px "Inter", sans-serif';
  ctx.fillText(
    opts.sample
      ? 'Sample data, generated locally in the shape of CoinGecko API data'
      : 'Data: Powered by CoinGecko API · On-chain data by GeckoTerminal',
    48,
    H - 42
  );
  ctx.textAlign = 'right';
  ctx.fillStyle = pal.ink;
  ctx.font = '600 11px "JetBrains Mono", monospace';
  ctx.fillText('betweenbells.online', W - 48, H - 42);
  ctx.textAlign = 'left';
}
