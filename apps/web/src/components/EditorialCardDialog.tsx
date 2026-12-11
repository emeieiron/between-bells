import type { DossierResponse } from '@between-bells/shared';
import { useEffect, useRef, useState } from 'react';
import { useIsSampleData } from '../lib/data-mode';
import { renderEditorialCardCanvas } from '../lib/editorial-card';

interface EditorialCardDialogProps {
  open: boolean;
  onClose: () => void;
  dossier: DossierResponse;
  defaultTheme: 'light' | 'dark';
  defaultShowBand: boolean;
}

export function EditorialCardDialog({
  open,
  onClose,
  dossier,
  defaultTheme,
  defaultShowBand,
}: EditorialCardDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sample = useIsSampleData();
  const downloadBtnRef = useRef<HTMLButtonElement>(null);
  const [cardTheme, setCardTheme] = useState<'light' | 'dark'>(defaultTheme);
  const [cardBand, setCardBand] = useState(defaultShowBand);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');

  useEffect(() => {
    if (!open) return;
    setCardTheme(defaultTheme);
    setCardBand(defaultShowBand);
  }, [defaultTheme, defaultShowBand, open]);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      dlg.showModal();
      downloadBtnRef.current?.focus();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open]);

  // Fallback light-dismiss for browsers without native closedby="any" (per Modern Web Guidance)
  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if ('closedBy' in HTMLDialogElement.prototype) return;

    let pressedOutside = false;
    const outside = (e: PointerEvent) => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onDown = (e: PointerEvent) => {
      pressedOutside = outside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && outside(e)) dlg.close();
    };
    dlg.addEventListener('pointerdown', onDown);
    dlg.addEventListener('pointerup', onUp);
    return () => {
      dlg.removeEventListener('pointerdown', onDown);
      dlg.removeEventListener('pointerup', onUp);
    };
  }, []);

  useEffect(() => {
    if (!open || !canvasRef.current) return;
    let cancelled = false;
    const draw = () => {
      if (cancelled || !canvasRef.current) return;
      renderEditorialCardCanvas(canvasRef.current, dossier, {
        theme: cardTheme,
        showBand: cardBand,
        sample,
      });
    };
    draw();
    if (document.fonts?.ready) {
      document.fonts.ready.then(draw).catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [open, dossier, cardTheme, cardBand, sample]);

  const handleDownload = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const link = document.createElement('a');
    link.download = `between-bells-${dossier.stripRow.ticker}-${dossier.session.sessionId}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
  };

  const handleCopyImage = async () => {
    const canvas = canvasRef.current;
    if (!canvas || !navigator.clipboard || typeof ClipboardItem === 'undefined') {
      setCopyStatus('failed');
      return;
    }
    try {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('PNG encoding failed');
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      setCopyStatus('copied');
      window.setTimeout(() => setCopyStatus('idle'), 2200);
    } catch {
      setCopyStatus('failed');
      window.setTimeout(() => setCopyStatus('idle'), 2500);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="editorial-card-title"
      className="editorial-dialog"
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
    >
      <div className="p-3.5 sm:p-5">
        <div
          className="flex flex-wrap items-center justify-between gap-3 border-b pb-3"
          style={{ borderColor: 'var(--rule)' }}
        >
          <div className="min-w-0">
            <span className="micro-label">Shareable Media Artifact · 1200×675 @ 2× DPI</span>
            <h2
              id="editorial-card-title"
              className="font-serif-editorial text-lg sm:text-xl font-semibold mt-0.5"
            >
              Editorial Card — {dossier.stripRow.ticker} ({dossier.session.label})
            </h2>
          </div>

          <form method="dialog">
            <button
              type="submit"
              value="close"
              className="font-mono-tabular cursor-pointer border px-2.5 py-1 text-xs"
              style={{
                borderColor: 'var(--rule)',
                backgroundColor: 'transparent',
                color: 'var(--ink)',
                borderRadius: '2px',
              }}
            >
              Close (Esc)
            </button>
          </form>
        </div>

        {/* Canvas Preview */}
        <div className="mt-4 overflow-hidden border" style={{ borderColor: 'var(--rule)' }}>
          <canvas ref={canvasRef} className="block w-full h-auto" />
        </div>

        {/* Controls & Download */}
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setCardTheme((t) => (t === 'light' ? 'dark' : 'light'))}
              className="font-mono-tabular cursor-pointer border px-3 py-1.5 text-xs"
              style={{
                borderRadius: '2px',
                borderColor: 'var(--rule)',
                backgroundColor: 'var(--bg)',
                color: 'var(--ink)',
              }}
            >
              Theme: {cardTheme === 'light' ? 'Paper' : 'Ink'}
            </button>

            <button
              type="button"
              onClick={() => setCardBand((b) => !b)}
              className="font-mono-tabular cursor-pointer border px-3 py-1.5 text-xs"
              style={{
                borderRadius: '2px',
                borderColor: cardBand ? 'var(--amber)' : 'var(--rule)',
                backgroundColor: 'var(--bg)',
                color: cardBand ? 'var(--amber)' : 'var(--ink-muted)',
              }}
            >
              ±1σ Band: {cardBand ? 'ON' : 'OFF'}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCopyImage}
              className="font-mono-tabular flex-1 sm:flex-none cursor-pointer border px-3.5 py-2 sm:py-1.5 text-xs font-semibold uppercase tracking-wider"
              style={{
                borderRadius: '2px',
                borderColor: 'var(--rule-strong)',
                backgroundColor: 'var(--surface)',
                color: copyStatus === 'copied' ? 'var(--positive)' : 'var(--ink)',
              }}
            >
              {copyStatus === 'copied'
                ? 'Copied PNG ✓'
                : copyStatus === 'failed'
                  ? 'Clipboard Blocked'
                  : 'Copy Image'}
            </button>

            <button
              ref={downloadBtnRef}
              type="button"
              onClick={handleDownload}
              className="font-mono-tabular flex-1 sm:flex-none cursor-pointer border px-4 py-2 sm:py-1.5 text-xs font-semibold uppercase tracking-wider"
              style={{
                borderRadius: '2px',
                borderColor: 'var(--rule-strong)',
                backgroundColor: 'var(--ink)',
                color: 'var(--bg)',
              }}
            >
              Download PNG
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
