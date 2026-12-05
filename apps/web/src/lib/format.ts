import type { VerdictType } from '@between-bells/shared';

export function formatUsd(value: number | null | undefined, compact = false): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  if (compact) {
    const abs = Math.abs(value);
    if (abs >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(2)}B`;
    if (abs >= 1_000_000) return `$${(value / 1_000_000).toFixed(2)}M`;
    if (abs >= 1_000) return `$${(value / 1_000).toFixed(1)}K`;
    return `$${Math.round(value)}`;
  }
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatBps(value: number | null | undefined, signed = true): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = signed && value > 0 ? '+' : '';
  return `${sign}${Math.round(value)} bps`;
}

export function formatPctFromBps(bps: number | null | undefined, signed = true): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return '—';
  const pct = bps / 100;
  const sign = signed && pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(2)}%`;
}

export function formatCountdown(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, '0')}H ${String(m).padStart(2, '0')}M ${String(sec).padStart(2, '0')}S`;
}

const ET_TIME_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const ET_TIME_SEC_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const UTC_TIME_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function formatEtTime(unixSec: number, withSeconds = false): string {
  const fmt = withSeconds ? ET_TIME_SEC_FMT : ET_TIME_FMT;
  return `${fmt.format(new Date(unixSec * 1000))} ET`;
}

export function formatUtcClock(unixSec: number): string {
  return `${UTC_TIME_FMT.format(new Date(unixSec * 1000))} UTC`;
}

export function verdictMeta(verdict: VerdictType): {
  label: string;
  shortLabel: string;
  tone: 'live' | 'positive' | 'amber' | 'negative' | 'muted';
  description: string;
} {
  switch (verdict) {
    case 'LIVE':
      return {
        label: 'LIVE TAPE',
        shortLabel: 'LIVE',
        tone: 'live',
        description: 'Closure session active; awaiting official opening auction print.',
      };
    case 'PRICE_DISCOVERY':
      return {
        label: 'PRICE DISCOVERY',
        shortLabel: 'DISCOVERY',
        tone: 'positive',
        description:
          'Solana off-hours move predicted ≥70% of the official opening gap in the right direction.',
      };
    case 'PARTIAL_OVERSHOOT':
      return {
        label: 'PARTIAL OVERSHOOT',
        shortLabel: 'OVERSHOOT',
        tone: 'amber',
        description:
          'Direction matched the bell, but 30%–70% of the off-hours drift snapped back at open.',
      };
    case 'MIRAGE_REVERSAL':
      return {
        label: 'MIRAGE / SNAP-BACK',
        shortLabel: 'MIRAGE',
        tone: 'negative',
        description: 'Off-hours move reversed sharply once primary NYSE/Nasdaq liquidity returned.',
      };
    case 'STALE_TAPE':
      return {
        label: 'STALE TAPE',
        shortLabel: 'STALE',
        tone: 'muted',
        description:
          'Wall Street gapped significantly while on-chain pools stayed anchored to the prior close.',
      };
    case 'QUIET_TAPE':
      return {
        label: 'QUIET TAPE',
        shortLabel: 'QUIET',
        tone: 'muted',
        description:
          'Both Solana and Wall Street stayed within ±15 bps of the prior closing price.',
      };
  }
}

export function regimeLabel(regime: string): string {
  switch (regime) {
    case 'REGULAR_HOURS':
      return 'NYSE OPEN · LIVE BASIS';
    case 'AFTER_HOURS':
      return 'AFTER-HOURS';
    case 'TRUE_DARK':
      return 'TRUE DARK WINDOW';
    case 'FUTURES_OPEN':
      return 'FUTURES OPEN';
    case 'PRE_MARKET':
      return 'U.S. PRE-MARKET';
    default:
      return regime;
  }
}
