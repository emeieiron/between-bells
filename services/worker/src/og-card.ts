import type { DossierResponse, SessionSummary, StripRow } from '@between-bells/shared';

// Crisp 5x7 bitmap font (columns packed top-to-bottom as 7 rows of 5-bit masks)
const FONT_5X7: Record<string, number[]> = {
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  D: [0x1c, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1c],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0e],
  H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  J: [0x07, 0x02, 0x02, 0x02, 0x12, 0x12, 0x0c],
  K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  N: [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  '0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  '1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  '2': [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
  '3': [0x1e, 0x01, 0x01, 0x0e, 0x01, 0x01, 0x1e],
  '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  '6': [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  '7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  '+': [0x00, 0x04, 0x04, 0x1f, 0x04, 0x04, 0x00],
  '-': [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
  '.': [0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c],
  ',': [0x00, 0x00, 0x00, 0x00, 0x04, 0x04, 0x08],
  ':': [0x00, 0x0c, 0x0c, 0x00, 0x0c, 0x0c, 0x00],
  $: [0x04, 0x0f, 0x14, 0x0e, 0x05, 0x1e, 0x04],
  '%': [0x19, 0x19, 0x02, 0x04, 0x08, 0x13, 0x13],
  '/': [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
  '(': [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
  ')': [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
  '|': [0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  '>': [0x08, 0x04, 0x02, 0x01, 0x02, 0x04, 0x08],
  ' ': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
};

type Rgb = [number, number, number];

const PAL = {
  bg: [246, 244, 239] as Rgb,
  card: [253, 252, 249] as Rgb,
  rule: [221, 216, 206] as Rgb,
  strong: [26, 25, 23] as Rgb,
  ink: [20, 20, 19] as Rgb,
  muted: [94, 91, 85] as Rgb,
  xstocks: [200, 62, 43] as Rgb,
  backpack: [31, 86, 179] as Rgb,
  amber: [183, 121, 31] as Rgb,
  positive: [26, 127, 75] as Rgb,
  negative: [184, 41, 47] as Rgb,
  darkBand: [236, 233, 226] as Rgb,
  markBg: [14, 15, 17] as Rgb,
  markIvory: [245, 241, 230] as Rgb,
  markRed: [229, 68, 40] as Rgb,
  markCrease: [181, 47, 26] as Rgb,
};

class PixelCanvas {
  public readonly pixels: Uint8Array;
  constructor(
    public readonly width: number,
    public readonly height: number,
    fill: Rgb
  ) {
    this.pixels = new Uint8Array(width * height * 3);
    for (let i = 0; i < this.pixels.length; i += 3) {
      this.pixels[i] = fill[0];
      this.pixels[i + 1] = fill[1];
      this.pixels[i + 2] = fill[2];
    }
  }

  public setPixel(x: number, y: number, c: Rgb): void {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || ix >= this.width || iy < 0 || iy >= this.height) return;
    const off = (iy * this.width + ix) * 3;
    this.pixels[off] = c[0];
    this.pixels[off + 1] = c[1];
    this.pixels[off + 2] = c[2];
  }

  public fillRect(x: number, y: number, w: number, h: number, c: Rgb): void {
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(this.width, Math.round(x + w));
    const y1 = Math.min(this.height, Math.round(y + h));
    for (let py = y0; py < y1; py++) {
      let off = (py * this.width + x0) * 3;
      for (let px = x0; px < x1; px++) {
        this.pixels[off++] = c[0];
        this.pixels[off++] = c[1];
        this.pixels[off++] = c[2];
      }
    }
  }

  public strokeRect(x: number, y: number, w: number, h: number, c: Rgb, thick = 1): void {
    this.fillRect(x, y, w, thick, c);
    this.fillRect(x, y + h - thick, w, thick, c);
    this.fillRect(x, y, thick, h, c);
    this.fillRect(x + w - thick, y, thick, h, c);
  }

  public drawLine(x0: number, y0: number, x1: number, y1: number, c: Rgb, thick = 2): void {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy)));
    const half = Math.floor(thick / 2);
    for (let i = 0; i <= steps; i++) {
      const px = Math.round(x0 + (dx * i) / steps);
      const py = Math.round(y0 + (dy * i) / steps);
      for (let oy = -half; oy <= half; oy++) {
        for (let ox = -half; ox <= half; ox++) {
          this.setPixel(px + ox, py + oy, c);
        }
      }
    }
  }

  public drawCircle(cx: number, cy: number, r: number, c: Rgb): void {
    const r2 = r * r;
    for (let oy = -r; oy <= r; oy++) {
      for (let ox = -r; ox <= r; ox++) {
        if (ox * ox + oy * oy <= r2) this.setPixel(cx + ox, cy + oy, c);
      }
    }
  }

  public blendPixel(x: number, y: number, c: Rgb, alpha: number): void {
    if (alpha <= 0) return;
    if (alpha >= 1) {
      this.setPixel(x, y, c);
      return;
    }
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || ix >= this.width || iy < 0 || iy >= this.height) return;
    const off = (iy * this.width + ix) * 3;
    const inv = 1 - alpha;
    this.pixels[off] = Math.round(this.pixels[off] * inv + c[0] * alpha);
    this.pixels[off + 1] = Math.round(this.pixels[off + 1] * inv + c[1] * alpha);
    this.pixels[off + 2] = Math.round(this.pixels[off + 2] * inv + c[2] * alpha);
  }

  public fillRoundedRect(x: number, y: number, w: number, h: number, radius: number, c: Rgb): void {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.ceil(x + w));
    const y1 = Math.min(this.height, Math.ceil(y + h));
    const r = Math.min(radius, w / 2, h / 2);
    const r2 = r * r;
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        // Fast path for interior pixels
        if (px >= x + r && px < x + w - r && py >= y && py < y + h) {
          this.setPixel(px, py, c);
          continue;
        }
        if (py >= y + r && py < y + h - r && px >= x && px < x + w) {
          this.setPixel(px, py, c);
          continue;
        }
        let hits = 0;
        for (let sy = 0; sy < 3; sy++) {
          const spy = py + (sy + 0.5) / 3;
          const cy = Math.min(Math.max(spy, y + r), y + h - r);
          for (let sx = 0; sx < 3; sx++) {
            const spx = px + (sx + 0.5) / 3;
            const cx = Math.min(Math.max(spx, x + r), x + w - r);
            if ((spx - cx) * (spx - cx) + (spy - cy) * (spy - cy) <= r2) hits++;
          }
        }
        if (hits > 0) this.blendPixel(px, py, c, hits / 9);
      }
    }
  }

  public fillPolygon(pts: ReadonlyArray<readonly [number, number]>, c: Rgb): void {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [px, py] of pts) {
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    const x0 = Math.max(0, Math.floor(minX));
    const y0 = Math.max(0, Math.floor(minY));
    const x1 = Math.min(this.width, Math.ceil(maxX));
    const y1 = Math.min(this.height, Math.ceil(maxY));
    const n = pts.length;

    const pointInPoly = (tx: number, ty: number): boolean => {
      let inside = false;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const xi = pts[i][0];
        const yi = pts[i][1];
        const xj = pts[j][0];
        const yj = pts[j][1];
        if (yi > ty !== yj > ty && tx < ((xj - xi) * (ty - yi)) / (yj - yi) + xi) {
          inside = !inside;
        }
      }
      return inside;
    };

    // 3x3 supersampled anti-aliasing for razor-sharp diagonal origami folds
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        let hits = 0;
        for (let sy = 0; sy < 3; sy++) {
          const spy = py + (sy + 0.5) / 3;
          for (let sx = 0; sx < 3; sx++) {
            if (pointInPoly(px + (sx + 0.5) / 3, spy)) hits++;
          }
        }
        if (hits > 0) this.blendPixel(px, py, c, hits / 9);
      }
    }
  }

  public drawBrandMark(x: number, y: number, size: number): void {
    const s = size / 100;
    const mapPts = (pts: ReadonlyArray<readonly [number, number]>): Array<[number, number]> =>
      pts.map(([px, py]) => [x + px * s, y + py * s]);

    this.fillRoundedRect(x, y, size, size, size * 0.22, PAL.markBg);
    this.fillPolygon(
      mapPts([
        [63, 16],
        [81, 35.5],
        [50.5, 49],
      ]),
      PAL.markRed
    );
    this.fillPolygon(
      mapPts([
        [63, 16],
        [55, 47],
        [50.5, 49],
      ]),
      PAL.markCrease
    );
    this.fillPolygon(
      mapPts([
        [19, 65],
        [49, 52.5],
        [35, 81.5],
      ]),
      PAL.markRed
    );
    this.fillPolygon(
      mapPts([
        [39, 16],
        [63, 16],
        [49, 52.5],
        [19, 65],
      ]),
      PAL.markIvory
    );
    this.fillPolygon(
      mapPts([
        [51.5, 48.5],
        [81, 35.5],
        [62.5, 80],
        [42.5, 84],
      ]),
      PAL.markIvory
    );
  }

  public measureTextWidth(text: string, scale: number, maxChars = 90): number {
    const len = Math.min(text.length, maxChars);
    return len > 0 ? len * 6 * scale - scale : 0;
  }

  public drawText(text: string, x: number, y: number, scale: number, c: Rgb, maxChars = 90): void {
    const upper = text
      .toUpperCase()
      .replace(/→/g, '>')
      .replace(/[—–]/g, '-')
      .replace(/[·•]/g, '|')
      .slice(0, maxChars);
    let cursor = Math.round(x);
    for (let i = 0; i < upper.length; i++) {
      const glyph = FONT_5X7[upper[i]] ?? FONT_5X7[' '];
      for (let row = 0; row < 7; row++) {
        const mask = glyph[row];
        for (let col = 0; col < 5; col++) {
          if (mask & (1 << (4 - col))) {
            this.fillRect(cursor + col * scale, y + row * scale, scale, scale, c);
          }
        }
      }
      cursor += 6 * scale;
    }
  }
}

// Standard CRC32 table for valid PNG chunks
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) chunk[4 + i] = type.charCodeAt(i);
  chunk.set(data, 8);
  const crcVal = crc32(chunk.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crcVal, false);
  return chunk;
}

async function encodeRgbToPng(canvas: PixelCanvas): Promise<Uint8Array> {
  const { width, height, pixels } = canvas;
  const stride = width * 3 + 1;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter type None
    raw.set(pixels.subarray(y * width * 3, (y + 1) * width * 3), y * stride + 1);
  }

  // Compress scanlines via native Cloudflare Workers CompressionStream('deflate') (zlib stream)
  const cs = new CompressionStream('deflate');
  const writer = cs.writable.getWriter();
  writer.write(raw).catch(() => {});
  writer.close().catch(() => {});
  const compressed = new Uint8Array(await new Response(cs.readable).arrayBuffer());

  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width, false);
  dv.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const c1 = makePngChunk('IHDR', ihdr);
  const c2 = makePngChunk('IDAT', compressed);
  const c3 = makePngChunk('IEND', new Uint8Array(0));

  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  let off = 0;
  for (const part of [sig, c1, c2, c3]) {
    out.set(part, off);
    off += part.length;
  }
  return out;
}

function fmtUsdShort(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return '--';
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return `$${n.toFixed(2)}`;
}

function fmtBpsShort(n: number | null, signed = true): string {
  if (n === null || !Number.isFinite(n)) return '--';
  return `${signed && n > 0 ? '+' : ''}${Math.round(n)} BPS`;
}

export async function renderDossierOgPng(dossier: DossierResponse): Promise<Uint8Array> {
  const W = 1200;
  const H = 630;
  const cv = new PixelCanvas(W, H, PAL.bg);
  const { session, stripRow, series } = dossier;

  // Architectural border & masthead lockup with Option A brand mark
  cv.strokeRect(24, 24, W - 48, H - 48, PAL.strong, 2);
  cv.drawBrandMark(48, 37, 42);
  cv.drawText('BETWEEN BELLS', 104, 48, 3, PAL.ink);
  const metaRight = `${session.label} | ${session.closeDate} > ${session.openDate}`;
  const metaW = cv.measureTextWidth(metaRight, 2, 54);
  cv.drawText(metaRight, W - 48 - metaW, 51, 2, PAL.muted, 54);
  cv.fillRect(48, 90, W - 96, 2, PAL.strong);

  // Ticker title & reference anchors
  cv.drawText(`${stripRow.ticker} - ${stripRow.name}`, 48, 106, 3, PAL.ink, 34);
  const openStr =
    stripRow.officialOpenUsd !== null
      ? `$${stripRow.officialOpenUsd.toFixed(2)} (${fmtBpsShort(stripRow.officialGapBps)})`
      : `LIVE ${fmtBpsShort(stripRow.primaryDriftBps)}`;
  cv.drawText(`CLOSE $${stripRow.refCloseUsd.toFixed(2)} > ${openStr}`, 48, 136, 2, PAL.muted, 54);

  // Verdict badge top-right
  const vColor =
    stripRow.verdict === 'PRICE_DISCOVERY'
      ? PAL.positive
      : stripRow.verdict === 'MIRAGE_REVERSAL'
        ? PAL.negative
        : stripRow.verdict === 'LIVE'
          ? PAL.xstocks
          : PAL.amber;
  const vText = stripRow.verdict.replace(/_/g, ' ');
  const badgeW = vText.length * 12 + 28;
  cv.strokeRect(W - 48 - badgeW, 106, badgeW, 34, vColor, 2);
  cv.drawText(vText, W - 48 - badgeW + 14, 116, 2, vColor);

  // Chart box
  const cX = 48;
  const cY = 166;
  const cW = W - 96;
  const cH = 294;
  cv.fillRect(cX, cY, cW, cH, PAL.card);
  cv.strokeRect(cX, cY, cW, cH, PAL.rule, 1);

  if (series.length > 1) {
    const padL = 74;
    const padR = 24;
    const padT = 24;
    const padB = 28;
    const pX = cX + padL;
    const pY = cY + padT;
    const pW = cW - padL - padR;
    const pH = cH - padT - padB;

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
    }
    if (stripRow.officialGapBps !== null) {
      minY = Math.min(minY, stripRow.officialGapBps);
      maxY = Math.max(maxY, stripRow.officialGapBps);
    }
    const margin = Math.max(20, (maxY - minY) * 0.16);
    minY -= margin;
    maxY += margin;

    const toX = (ts: number) => pX + ((ts - minTs) / spanTs) * pW;
    const toY = (bps: number) => pY + pH - ((bps - minY) / (maxY - minY)) * pH;

    // True Dark band when present
    if (session.darkEndTs > session.darkStartTs) {
      const dx1 = Math.max(pX, toX(session.darkStartTs));
      const dx2 = Math.min(pX + pW, toX(session.darkEndTs));
      if (dx2 > dx1) cv.fillRect(dx1, pY, dx2 - dx1, pH, PAL.darkBand);
    }

    // Horizontal grid + Y labels
    for (let i = 0; i <= 4; i++) {
      const val = minY + ((maxY - minY) * i) / 4;
      const y = toY(val);
      cv.fillRect(pX, y, pW, 1, PAL.rule);
      cv.drawText(`${val > 0 ? '+' : ''}${Math.round(val)}`, cX + 8, y - 4, 1, PAL.muted, 8);
    }
    // Zero line
    cv.fillRect(pX, toY(0), pW, 2, PAL.strong);

    // Issuer polylines
    for (const iss of stripRow.issuers) {
      const col = iss.issuer === 'backpack' ? PAL.backpack : PAL.xstocks;
      let prevX: number | null = null;
      let prevY: number | null = null;
      for (const pt of series) {
        const val = pt.issuers[iss.issuer];
        if (!val) {
          prevX = null;
          continue;
        }
        const x = toX(pt.ts);
        const y = toY(val.driftBps);
        if (prevX !== null && prevY !== null) {
          cv.drawLine(prevX, prevY, x, y, col, 3);
        }
        prevX = x;
        prevY = y;
      }
    }

    // NYSE Open vertical marker
    if (session.openTs >= minTs && session.openTs <= maxTs) {
      const ox = toX(session.openTs);
      cv.fillRect(ox, pY, 2, pH, PAL.strong);
      if (stripRow.officialGapBps !== null) {
        cv.drawCircle(ox, toY(stripRow.officialGapBps), 6, PAL.strong);
        cv.drawCircle(ox, toY(stripRow.officialGapBps), 3, PAL.card);
      }
    }
  }

  // Bottom 4-cell KPI strip (flush left=48, right=W-48)
  const kpiY = 478;
  const kpiH = 96;
  const kpiGap = 8;
  const kpiW = (W - 96 - kpiGap * 3) / 4;
  const primaryJup = stripRow.issuers[0]?.jupiterDepth;
  const kpis = [
    {
      label: stripRow.verdict === 'LIVE' ? 'LIVE DRIFT' : 'REALIZED TLP',
      val:
        stripRow.verdict === 'LIVE'
          ? fmtBpsShort(stripRow.primaryDriftBps)
          : fmtBpsShort(stripRow.realizedTlpBps, false),
    },
    {
      label: 'PEAK ISSUER SPLIT',
      val:
        stripRow.peakDispersionBps !== null
          ? fmtBpsShort(stripRow.peakDispersionBps, false)
          : 'SINGLE',
    },
    {
      label: 'OFF-HOURS VOL',
      val: fmtUsdShort(stripRow.totalVolumeUsd),
    },
    {
      label: primaryJup ? 'JUPITER $10K RT' : '1% DEPTH FLOOR',
      val: primaryJup
        ? `${primaryJup.roundTrip10kBps.toFixed(0)} BPS`
        : fmtUsdShort(stripRow.costToMove1PctUsd),
    },
  ];
  kpis.forEach((k, idx) => {
    const x = 48 + idx * (kpiW + kpiGap);
    cv.fillRect(x, kpiY, kpiW, kpiH, PAL.card);
    cv.strokeRect(x, kpiY, kpiW, kpiH, PAL.rule, 1);
    cv.drawText(k.label, x + 16, kpiY + 16, 1, PAL.muted, 24);
    cv.drawText(k.val, x + 16, kpiY + 46, 3, PAL.ink, 14);
  });

  const domainStr = 'BETWEENBELLS.ONLINE';
  const domainW = cv.measureTextWidth(domainStr, 1);
  cv.drawText('POWERED BY COINGECKO API | ONCHAIN: GECKOTERMINAL', 48, H - 42, 1, PAL.muted);
  cv.drawText(domainStr, W - 48 - domainW, H - 42, 1, PAL.ink);
  return encodeRgbToPng(cv);
}

export async function renderSessionOgPng(
  session: SessionSummary,
  rows: StripRow[]
): Promise<Uint8Array> {
  const W = 1200;
  const H = 630;
  const cv = new PixelCanvas(W, H, PAL.bg);

  cv.strokeRect(24, 24, W - 48, H - 48, PAL.strong, 2);
  cv.drawBrandMark(48, 40, 54);
  cv.drawText('BETWEEN BELLS', 118, 44, 4, PAL.ink);
  cv.drawText('SOLANA TOKENIZED EQUITIES', 118, 80, 2, PAL.muted);

  const statusText = session.status === 'live' ? 'LIVE TAPE' : 'SETTLED';
  const statusCol = session.status === 'live' ? PAL.xstocks : PAL.strong;
  const statusW = cv.measureTextWidth(statusText, 2) + 26;
  cv.strokeRect(W - 48 - statusW, 48, statusW, 34, statusCol, 2);
  cv.drawText(statusText, W - 48 - statusW + 13, 58, 2, statusCol);

  cv.fillRect(48, 108, W - 96, 2, PAL.strong);

  const headline =
    session.editorialHeadline ?? `${session.label} (${session.closeDate} > ${session.openDate})`;
  cv.drawText(headline, 48, 124, 2, PAL.ink, 62);
  cv.drawText(
    `${session.durationHours}H ${session.sessionType.replace(/_/g, ' ')} | ${session.closeDate} > ${session.openDate}`,
    48,
    150,
    2,
    PAL.muted,
    60
  );

  // Top 6 tickers horizontal drift bar table
  const panelY = 184;
  const panelH = 276;
  cv.fillRect(48, panelY, W - 96, panelH, PAL.card);
  cv.strokeRect(48, panelY, W - 96, panelH, PAL.rule, 1);

  const topRows = [...rows]
    .sort((a, b) =>
      session.status === 'settled'
        ? (b.realizedTlpBps ?? 0) - (a.realizedTlpBps ?? 0)
        : Math.abs(b.primaryDriftBps ?? 0) - Math.abs(a.primaryDriftBps ?? 0)
    )
    .slice(0, 6);

  const midX = 640;
  const halfBar = 320;
  cv.fillRect(midX, panelY + 14, 2, panelH - 28, PAL.strong);

  topRows.forEach((r, idx) => {
    const ry = panelY + 24 + idx * 40;
    const val = session.status === 'settled' ? (r.realizedTlpBps ?? 0) : (r.primaryDriftBps ?? 0);
    const barCol =
      val >= 0 ? (session.status === 'settled' ? PAL.xstocks : PAL.positive) : PAL.negative;
    const pxLen = Math.min(halfBar, Math.round((Math.abs(val) / 350) * halfBar));
    cv.drawText(r.ticker, 68, ry + 4, 2, PAL.ink, 8);
    cv.drawText(`$${r.refCloseUsd.toFixed(0)}`, 160, ry + 6, 2, PAL.muted, 10);
    if (val >= 0) {
      cv.fillRect(midX, ry + 4, Math.max(4, pxLen), 16, barCol);
    } else {
      cv.fillRect(midX - Math.max(4, pxLen), ry + 4, Math.max(4, pxLen), 16, barCol);
    }
    const bpsLbl = fmtBpsShort(val, session.status !== 'settled');
    const bpsW = cv.measureTextWidth(bpsLbl, 2, 12);
    cv.drawText(bpsLbl, W - 72 - bpsW, ry + 5, 2, barCol, 12);
  });

  // Bottom 4-cell KPI ribbon (flush left=48, right=W-48)
  const kpiY = 478;
  const kpiH = 96;
  const kpiGap = 8;
  const kpiW = (W - 96 - kpiGap * 3) / 4;
  const kpis = [
    { label: 'OFF-HOURS VOLUME', val: fmtUsdShort(session.aggregateVolumeUsd) },
    {
      label: session.status === 'settled' ? 'MEDIAN REALIZED TLP' : 'SESSION STATUS',
      val:
        session.status === 'settled'
          ? fmtBpsShort(session.medianRealizedTlpBps ?? session.meanRealizedTlpBps, false)
          : 'LIVE TAPE',
    },
    { label: 'PEAK ISSUER SPLIT', val: fmtBpsShort(session.peakDispersionBps, false) },
    { label: 'TRACKED PAIRS', val: `${session.tickerCount} TICKERS` },
  ];
  kpis.forEach((k, idx) => {
    const x = 48 + idx * (kpiW + kpiGap);
    cv.fillRect(x, kpiY, kpiW, kpiH, PAL.card);
    cv.strokeRect(x, kpiY, kpiW, kpiH, PAL.rule, 1);
    cv.drawText(k.label, x + 16, kpiY + 16, 1, PAL.muted, 24);
    cv.drawText(k.val, x + 16, kpiY + 46, 3, PAL.ink, 14);
  });

  const domainStr = 'BETWEENBELLS.ONLINE';
  const domainW = cv.measureTextWidth(domainStr, 1);
  cv.drawText('POWERED BY COINGECKO API | ONCHAIN: GECKOTERMINAL', 48, H - 42, 1, PAL.muted);
  cv.drawText(domainStr, W - 48 - domainW, H - 42, 1, PAL.ink);
  return encodeRgbToPng(cv);
}
