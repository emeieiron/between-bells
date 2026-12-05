import { execFileSync } from 'node:child_process';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  BETWEEN_BELLS_WIDGET_HTML,
  parseWidgetCommand,
  renderInteractiveTerminalMessage,
  serializeWidgetState,
  utf8ByteLength,
  WIDGET_MAX_DATA_BYTES,
  WIDGET_MAX_HTML_BYTES,
  WIDGET_MAX_ZLIB_BYTES,
  WIDGET_PUBLIC_ORIGIN,
  type WidgetState,
} from '../src/telegram-widget.js';

describe('Telegram Bot API 10.4 Widget compliance', () => {
  it('stays well within UTF-8 (32KB) and zlib level-9 (4096B) server limits', () => {
    const rawBuf = Buffer.from(BETWEEN_BELLS_WIDGET_HTML, 'utf8');
    expect(rawBuf.includes(0)).toBe(false);
    expect(rawBuf.length).toBeGreaterThan(500);
    expect(rawBuf.length).toBeLessThanOrEqual(WIDGET_MAX_HTML_BYTES);

    const nodeZlib9 = zlib.deflateSync(rawBuf, { level: 9 }).length;
    expect(nodeZlib9).toBeLessThanOrEqual(WIDGET_MAX_ZLIB_BYTES);

    // Telegram server uses standard zlib level 9 matching Python's zlib.compress(raw, 9)
    const pyOut = execFileSync(
      'python3',
      ['-c', 'import sys, zlib; print(len(zlib.compress(sys.stdin.buffer.read(), 9)))'],
      { input: rawBuf }
    )
      .toString('utf8')
      .trim();
    const pyZlib9 = Number(pyOut);
    console.log(
      `[Telegram Widget Size] raw=${rawBuf.length}B, node_zlib9=${nodeZlib9}B, py_zlib9=${pyZlib9}B (headroom=${WIDGET_MAX_ZLIB_BYTES - pyZlib9}B)`
    );
    expect(Number.isFinite(pyZlib9)).toBe(true);
    expect(pyZlib9).toBeLessThanOrEqual(WIDGET_MAX_ZLIB_BYTES);
  });

  it('contains syntactically valid ES2023 inline script and adheres strictly to Widget Profile 1', () => {
    const scriptMatch = BETWEEN_BELLS_WIDGET_HTML.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch).not.toBeNull();
    const js = scriptMatch![1];
    expect(() => new Function(js)).not.toThrow();

    const styleMatch = BETWEEN_BELLS_WIDGET_HTML.match(/<style>([\s\S]*?)<\/style>/);
    expect(styleMatch).not.toBeNull();
    const css = styleMatch![1];

    for (const forbiddenJs of [
      'fetch(',
      'XMLHttpRequest',
      'WebSocket',
      'EventSource',
      'navigator.clipboard',
      'window.open',
      'alert(',
      'confirm(',
      'prompt(',
    ]) {
      expect(js).not.toContain(forbiddenJs);
    }

    for (const forbiddenCss of [
      'vh',
      'dvh',
      'svh',
      'margin-inline',
      'padding-inline',
      'padding-block',
      'color-mix(',
      'oklch(',
      'text-shadow',
      'backdrop-filter',
      'box-shadow',
      'position:sticky',
      'overflow:auto',
      'overflow:scroll',
      '@container',
      '@layer',
      '@import',
      'opacity:',
      ':disabled',
      ':has(',
    ]) {
      expect(css).not.toContain(forbiddenCss);
    }

    for (const forbiddenTag of [
      '<input',
      '<select',
      '<textarea',
      '<iframe',
      '<clipPath',
      '<mask',
      '<foreignObject',
      '<filter',
    ]) {
      expect(BETWEEN_BELLS_WIDGET_HTML).not.toContain(forbiddenTag);
    }
  });

  it('parses all compact widget query commands cleanly', () => {
    expect(parseWidgetCommand('t')).toEqual({ view: 't' });
    expect(parseWidgetCommand('i')).toEqual({ view: 'i' });
    expect(parseWidgetCommand('s')).toEqual({ view: 's' });
    expect(parseWidgetCommand('r')).toEqual({ view: 'r' });
    expect(parseWidgetCommand('k:nvda')).toEqual({ view: 'k', ticker: 'NVDA' });
    expect(parseWidgetCommand('k:TSLA!@#')).toEqual({ view: 'k', ticker: 'TSLA' });
    expect(parseWidgetCommand('unknown')).toEqual({ view: 't' });
  });

  it('serializes every view state strictly within 1024 UTF-8 bytes even under worst-case data', () => {
    const samples: WidgetState[] = [
      {
        v: 't',
        c: 't',
        rg: 'SETTLED',
        u: 1796340000,
        s: '2026-11-27',
        sh: ['Thanksgiving 3.5d', 'Intraday ⇄', 'i'],
        kp: [
          ['VOL', '$4.82M'],
          ['MED TLP', '18.4bp'],
          ['PEAK SPLIT', '301bp'],
        ],
        rw: [
          ['NVDA', '', '$184.22', 'TLP 42.5bp', 0, 'k:NVDA'],
          ['TSLA', '', '$345.10', 'TLP 88.2bp', 0, 'k:TSLA'],
          ['HOOD', 'DEPEG', '$122.40', 'TLP 290.1bp', 0, 'k:HOOD'],
          ['AMZN', '', '$214.55', 'TLP 19.3bp', 0, 'k:AMZN'],
          ['SPY', '', '$602.11', 'TLP 8.4bp', 0, 'k:SPY'],
          ['MSTR', '', '$388.90', 'TLP 112.6bp', 0, 'k:MSTR'],
        ],
      },
      {
        v: 'k',
        c: 'k:NVDA',
        rg: 'SETTLED',
        u: 1796340000,
        s: '2026-11-27',
        tk: 'NVDA',
        q: 1,
        hr: [
          'NVDA',
          'NVIDIA Corporation…',
          'DISCOVERY',
          '$184.22',
          '+42.5bp',
          1,
          'Close $183.44 · ±115bp',
        ],
        g: Array.from({ length: 24 }, (_, i) => Math.round(Math.sin(i / 3) * 120)),
        gs: 1,
        cd: [
          ['NVDAx · xStocks', '$184.22 +42.5bp', 'Jup $10K 14bp', 1],
          ['NVDA · Backpack', '$184.08 +34.9bp', 'Split 18bp', 1],
          ['CEX · Kraken', '$184.10 2.0bp', '±2% $1.42M / $420.5K', 0],
          ['NVDA-PERP', 'OI $1.21B', 'Fund +0.0050%', 1],
        ],
      },
      {
        v: 's',
        c: 's',
        rg: 'SETTLED',
        u: 1796340000,
        s: '2026-11-27',
        sh: ['xStocks vs Backpack · Thanksgiving', 'Peak · Live'],
        br: [
          ['HOOD', 'DEPEG', '301bp · 42bp', 100, 1, 'k:HOOD'],
          ['MSTR', '', '188bp · 21bp', 62, 0, 'k:MSTR'],
          ['TSLA', '', '112bp · 18bp', 37, 0, 'k:TSLA'],
          ['NVDA', '', '64bp · 9bp', 21, 0, 'k:NVDA'],
          ['AMZN', '', '55bp · 7bp', 18, 0, 'k:AMZN'],
          ['SPY', '', '24bp · 3bp', 8, 0, 'k:SPY'],
        ],
      },
      {
        v: 't',
        c: 'i',
        rg: 'OPEN',
        lv: 1,
        u: 1796340000,
        sh: ['Wall St 5m vs Solana DEX', 'Tape ⇄', 't'],
        kp: [
          ['WALL ST', 'OPEN'],
          ['MED BASIS', '12.4bp'],
          ['TRACKED', '14 tkrs'],
        ],
        rw: [
          ['NVDA', '', '$184.10', '+6.5bp · 14bp', 1, 'k:NVDA'],
          ['TSLA', '', '$345.00', '+11.6bp · 22bp', 1, 'k:TSLA'],
          ['AMZN', '', '$214.00', '+4.7bp · 18bp', 1, 'k:AMZN'],
          ['SPY', '', '$602.00', '+2.5bp · 9bp', 1, 'k:SPY'],
          ['HOOD', '', '$122.00', '+65.6bp · 44bp', 1, 'k:HOOD'],
          ['MSTR', '', '$388.00', '+28.4bp · 31bp', 1, 'k:MSTR'],
        ],
      },
      {
        v: 'r',
        c: 'r',
        rg: 'RWA',
        u: 1796340000,
        kp: [
          ['STOCKS MCAP', '$512.40M'],
          ['24H VOL', '$148.20M'],
          ['RWAs / ISS', '238/14'],
        ],
        sh: ['Issuer Share (+2.4%)', '24h Vol'],
        br: [
          ['Ondo Global', '', '$62.4M · 42%', 42, 0, ''],
          ['Backed / xStk ✓', '', '$54.1M · 36%', 36, 0, ''],
          ['Backpack Sec ✓', '', '$21.8M · 15%', 15, 0, ''],
        ],
        sh2: ['24/7 RWA Perps', 'OI · Fund'],
        rw2: [
          ['XAU-PERP', '', '$2.58B', '+0.0082%', 1, ''],
          ['NVDA-PERP', '', '$1.21B', '+0.0050%', 1, 'k:NVDA'],
          ['SPY-PERP', '', '$412.5M', '+0.0031%', 1, 'k:SPY'],
          ['AMZN-PERP', '', '$198.2M', '-0.0012%', -1, 'k:AMZN'],
        ],
      },
    ];

    for (const s of samples) {
      const json = serializeWidgetState(s);
      const bytes = utf8ByteLength(json);
      expect(bytes).toBeLessThanOrEqual(WIDGET_MAX_DATA_BYTES);
      expect(json.includes('\0')).toBe(false);
      expect(() => JSON.parse(json)).not.toThrow();
    }
  });

  it('executes cleanly in a sandboxed JS runtime across all views, SVG sparklines, and clicks', async () => {
    const scriptMatch = BETWEEN_BELLS_WIDGET_HTML.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch).not.toBeNull();
    const js = scriptMatch![1];

    const nodes: Record<
      string,
      {
        id: string;
        tagName: string;
        textContent: string;
        innerHTML: string;
        className: string;
        hidden: boolean;
        disabled: boolean;
        attrs: Record<string, string>;
        getAttribute: (k: string) => string | null;
      }
    > = {};
    for (const id of ['rg', 'ab', 'rf', 'nt', 'nk', 'ns', 'nr', 'bd', 'st', 'wb', 'ch']) {
      nodes[id] = {
        id,
        tagName: id === 'rg' || id === 'bd' || id === 'st' ? 'DIV' : 'BUTTON',
        textContent: '',
        innerHTML: '',
        className: '',
        hidden: false,
        disabled: false,
        attrs: id.startsWith('n') ? { 'data-c': id[1] } : {},
        getAttribute(k: string) {
          return this.attrs[k] ?? null;
        },
      };
    }

    const listeners: Record<string, Array<(ev: unknown) => void>> = {};
    const twListeners: Record<string, Array<() => void>> = {};
    const requested: string[] = [];
    let readyCalled = false;

    const tickerState: WidgetState = {
      v: 'k',
      c: 'k:NVDA',
      rg: 'SETTLED',
      u: 1796340000,
      s: '2026-11-27',
      tk: 'NVDA',
      q: 1,
      hr: ['NVDA', 'NVIDIA Corp', 'DISCOVERY', '$184.22', '+42.5bp', 1, 'Close $183.44 · ±115bp'],
      g: [0, 12, 24, 18, 35, 42],
      gs: 1,
      cd: [
        ['NVDAx · xStocks', '$184.22 +42.5bp', 'Jup $10K 14bp', 1],
        ['CEX · Kraken', '$184.10 2.0bp', '±2% $1.4M / $420K', 0],
      ],
    };

    const rwaState: WidgetState = {
      v: 'r',
      c: 'r',
      rg: 'RWA',
      u: 1796340005,
      kp: [
        ['STOCKS MCAP', '$512M'],
        ['24H VOL', '$148M'],
        ['RWAs / ISS', '238/14'],
      ],
      sh: ['Issuer Share (+2.4%)', '24h Vol'],
      br: [['Ondo', '', '$62M · 42%', 42, 0, '']],
      sh2: ['24/7 RWA Perps', 'OI · Fund'],
      rw2: [['NVDA-PERP', '', '$1.21B', '+0.0050%', 1, 'k:NVDA']],
    };

    const mockTw = {
      profile: 1,
      colorScheme: 'dark',
      isActive: true,
      isForward: false,
      isPreview: false,
      chatType: 'private',
      chatData: serializeWidgetState(tickerState),
      HapticFeedback: {
        selectionChanged() {
          return this;
        },
        impactOccurred() {
          return this;
        },
      },
      ready() {
        readyCalled = true;
      },
      onEvent(type: string, fn: () => void) {
        const list = twListeners[type] ?? [];
        list.push(fn);
        twListeners[type] = list;
      },
      openLink() {},
      openTelegramLink() {},
      request(cmd: string) {
        requested.push(cmd);
        return Promise.resolve({ result: serializeWidgetState(rwaState) });
      },
    };

    const sandbox = {
      window: { TelegramWidget: mockTw },
      document: {
        hidden: false,
        getElementById: (id: string) => nodes[id],
        addEventListener: (type: string, fn: (ev: unknown) => void) => {
          const list = listeners[type] ?? [];
          list.push(fn);
          listeners[type] = list;
        },
      },
      setInterval,
      clearInterval,
      encodeURIComponent,
      Math,
      Date,
      JSON,
      String,
    };

    vm.runInNewContext(js, sandbox);

    expect(readyCalled).toBe(true);
    expect(nodes.bd.innerHTML).toContain('<svg viewBox="0 0 280 56"');
    expect(nodes.bd.innerHTML).toContain('NVDA');
    expect(nodes.bd.innerHTML).toContain('CEX · Kraken');
    expect(nodes.ab.hidden).toBe(false);

    // Simulate clicking the RWA tab
    for (const fn of listeners.click ?? []) {
      fn({ target: nodes.nr });
    }
    expect(requested).toEqual(['r']);
    await Promise.resolve();
    await Promise.resolve();
    expect(nodes.bd.innerHTML).toContain('STOCKS MCAP');
    expect(nodes.bd.innerHTML).toContain('NVDA-PERP');

    // Simulate themeChanged -> light mode re-render
    mockTw.colorScheme = 'light';
    for (const fn of twListeners.themeChanged ?? []) fn();
    expect(nodes.bd.innerHTML).toContain('STOCKS MCAP');
  });

  it('renders valid interactive callback terminal HTML, Unicode sparklines, and compliant keyboards for private & group chats', () => {
    const tickerState: WidgetState = {
      v: 'k',
      c: 'k:NVDA',
      rg: 'SETTLED',
      u: 1796340000,
      s: '2026-11-27',
      tk: 'NVDA',
      q: 1,
      hr: ['NVDA', 'NVIDIA Corp', 'DISCOVERY', '$184.22', '+42.5bp', 1, 'Close $183.44 · ±115bp'],
      g: [0, 12, 24, 18, 35, 42],
      gs: 1,
      cd: [
        ['NVDAx · xStocks', '$184.22 +42.5bp', 'Jup $10K 14bp', 1],
        ['CEX · Kraken', '$184.10 2.0bp', '±2% $1.4M / $420K', 0],
      ],
    };

    const dm = renderInteractiveTerminalMessage(tickerState, true);
    expect(dm.html.length).toBeLessThanOrEqual(4096);
    expect(dm.html).toContain('BETWEEN BELLS');
    expect(dm.html).toContain('Drift vs. close');
    expect(dm.html).toContain('CEX · Kraken');

    const dmButtons = dm.keyboard.flat();
    expect(WIDGET_PUBLIC_ORIGIN).toBe('https://betweenbells.online');
    expect(BETWEEN_BELLS_WIDGET_HTML).toContain('https://betweenbells.online');
    expect(BETWEEN_BELLS_WIDGET_HTML).not.toContain('workers.dev');
    expect(dmButtons.some((b) => b.web_app?.url.startsWith('https://betweenbells.online/'))).toBe(
      true
    );
    for (const b of dmButtons) {
      const actions = [b.url, b.callback_data, b.web_app].filter(Boolean).length;
      expect(actions).toBe(1);
      if (b.callback_data) {
        const len = utf8ByteLength(b.callback_data);
        expect(len).toBeGreaterThanOrEqual(1);
        expect(len).toBeLessThanOrEqual(64);
      }
    }

    // Group chat must never include web_app buttons (Telegram restricts web_app inline buttons to private chats)
    const grp = renderInteractiveTerminalMessage(tickerState, false);
    const grpButtons = grp.keyboard.flat();
    expect(grpButtons.some((b) => Boolean(b.web_app))).toBe(false);
    expect(grpButtons.some((b) => Boolean(b.url))).toBe(true);
  });
});
