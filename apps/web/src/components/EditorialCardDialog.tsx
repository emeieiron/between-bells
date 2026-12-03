import { useEffect, useRef, useState } from 'react';
import type { DossierResponse } from '@between-bells/shared';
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
  const [cardTheme, setCardTheme] = useState<'light' | 'dark'>(defaultTheme);
  const [cardBand, setCardBand] = useState(defaultShowBand);

  useEffect(() => {
    setCardTheme(defaultTheme);
    setCardBand(defaultShowBand);
  }, [defaultTheme, defaultShowBand, open]);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      dlg.showModal();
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
    renderEditorialCardCanvas(canvasRef.current, dossier, {
      theme: cardTheme,
      showBand: cardBand,
    });
  }, [open, dossier, cardTheme, cardBand]);

  const handleDownload = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const link = document.createElement('a');
    link.download = `between-bells-${dossier.stripRow.ticker}-${dossier.session.sessionId}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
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
      <div className="p-5">
        <div
          className="flex flex-wrap items-center justify-between gap-3 border-b pb-3"
          style={{ borderColor: 'var(--rule)' }}
        >
          <div>
            <span className="micro-label">Shareable Media Artifact · 1200×675 @ 2× DPI</span>
            <h1 id="editorial-card-title" className="font-serif-editorial text-xl font-semibold mt-0.5">
              Editorial Card — {dossier.stripRow.ticker} ({dossier.session.label})
            </h1>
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
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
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
              Card Theme: {cardTheme === 'light' ? 'Editorial Paper' : 'Bloomberg Ink'}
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

          <button
            type="button"
            autoFocus
            onClick={handleDownload}
            className="font-mono-tabular cursor-pointer border px-4 py-1.5 text-xs font-semibold uppercase tracking-wider"
            style={{
              borderRadius: '2px',
              borderColor: 'var(--rule-strong)',
              backgroundColor: 'var(--ink)',
              color: 'var(--bg)',
            }}
          >
            Download High-DPI PNG
          </button>
        </div>
      </div>
    </dialog>
  );
}
