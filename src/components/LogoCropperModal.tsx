import React, { useEffect, useRef, useState } from 'react';
import { Check, Move, RotateCw, Upload, X, ZoomIn, ZoomOut } from 'lucide-react';

interface LogoCropperModalProps {
  title: string;
  initialAspect?: 'square' | 'wide';
  onSave: (croppedDataUrl: string) => void;
  onClose: () => void;
}

const ASPECT_CONFIG = {
  square: { label: 'Square Icon (1:1)', viewW: 260, viewH: 260, outW: 384, outH: 384 },
  wide: { label: 'Wide Hospital Header (3:1)', viewW: 360, viewH: 120, outW: 600, outH: 200 },
} as const;

export const LogoCropperModal: React.FC<LogoCropperModalProps> = ({
  title,
  initialAspect = 'square',
  onSave,
  onClose,
}) => {
  const [aspect, setAspect] = useState<'square' | 'wide'>(initialAspect);
  const [imgSrc, setImgSrc] = useState<string | null>(null);
  const [imgEl, setImgEl] = useState<HTMLImageElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [bgMode, setBgMode] = useState<'transparent' | 'white'>('transparent');
  const [error, setError] = useState('');
  const [previewUrl, setPreviewUrl] = useState<string>('');

  const dragRef = useRef<{ active: boolean; startX: number; startY: number; origX: number; origY: number }>({
    active: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cfg = ASPECT_CONFIG[aspect];

  const handleFileChange = (file: File | undefined) => {
    if (!file) return;
    setError('');
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setError('Please choose a PNG, JPG, or WebP image file.');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setError('Image must be under 10 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      setImgSrc(result);
      const image = new Image();
      image.onload = () => {
        setImgEl(image);
        setZoom(1);
        setRotation(0);
        setOffset({ x: 0, y: 0 });
      };
      image.onerror = () => setError('Could not decode the selected image.');
      image.src = result;
    };
    reader.readAsDataURL(file);
  };

  // Render live cropped canvas whenever controls change
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !imgEl) return;
    canvas.width = cfg.viewW;
    canvas.height = cfg.viewH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, cfg.viewW, cfg.viewH);
    if (bgMode === 'white') {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, cfg.viewW, cfg.viewH);
    }

    const baseScale = Math.min(cfg.viewW / imgEl.naturalWidth, cfg.viewH / imgEl.naturalHeight);
    const drawW = imgEl.naturalWidth * baseScale * zoom;
    const drawH = imgEl.naturalHeight * baseScale * zoom;

    ctx.save();
    ctx.translate(cfg.viewW / 2 + offset.x, cfg.viewH / 2 + offset.y);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(imgEl, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();

    try {
      setPreviewUrl(canvas.toDataURL('image/png'));
    } catch {
      // ignore
    }
  }, [imgEl, zoom, rotation, offset, bgMode, aspect, cfg.viewW, cfg.viewH]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!imgEl) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      origX: offset.x,
      origY: offset.y,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    setOffset({ x: dragRef.current.origX + dx, y: dragRef.current.origY + dy });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current.active) {
      dragRef.current.active = false;
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleExportCropped = () => {
    if (!imgEl) return;
    const outCanvas = document.createElement('canvas');
    outCanvas.width = cfg.outW;
    outCanvas.height = cfg.outH;
    const ctx = outCanvas.getContext('2d');
    if (!ctx) return;

    if (bgMode === 'white') {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, cfg.outW, cfg.outH);
    }

    const ratio = cfg.outW / cfg.viewW;
    const baseScale = Math.min(cfg.viewW / imgEl.naturalWidth, cfg.viewH / imgEl.naturalHeight);
    const drawW = imgEl.naturalWidth * baseScale * zoom * ratio;
    const drawH = imgEl.naturalHeight * baseScale * zoom * ratio;

    ctx.save();
    ctx.translate(cfg.outW / 2 + offset.x * ratio, cfg.outH / 2 + offset.y * ratio);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(imgEl, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();

    // Optimize payload under 250 KB so D1 storage stays fast and reliable
    let dataUrl = outCanvas.toDataURL('image/png');
    if (dataUrl.length > 320_000) {
      dataUrl = outCanvas.toDataURL('image/webp', 0.88);
    }
    if (dataUrl.length > 320_000) {
      dataUrl = outCanvas.toDataURL('image/jpeg', 0.82);
    }
    onSave(dataUrl);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className="w-full max-w-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden my-auto">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-display font-bold text-slate-900 dark:text-white">{title}</h3>
            <p className="text-xs text-slate-500">Upload from mobile or desktop, then drag to reposition, zoom, and crop cleanly.</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close logo cropper"
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          {error && (
            <div className="p-3 rounded-lg border border-red-300 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          {/* Upload & Aspect Controls */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg clinic-btn-primary cursor-pointer">
              <Upload className="w-4 h-4" />
              <span>{imgSrc ? 'Choose Different Image' : 'Upload Logo Image (PNG/JPG/WebP)'}</span>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                onChange={(e) => handleFileChange(e.target.files?.[0])}
              />
            </label>

            <div className="inline-flex p-1 bg-slate-100 dark:bg-slate-800 rounded-lg text-xs">
              {(['square', 'wide'] as const).map((a) => (
                <button
                  key={a}
                  type="button"
                  onClick={() => setAspect(a)}
                  className={`px-3 py-1 rounded-md font-medium ${
                    aspect === a ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white' : 'text-slate-500'
                  }`}
                >
                  {ASPECT_CONFIG[a].label}
                </button>
              ))}
            </div>
          </div>

          {/* Interactive Crop Canvas */}
          <div className="flex flex-col items-center gap-3 p-5 rounded-xl bg-slate-100 dark:bg-slate-950 border border-dashed border-slate-300 dark:border-slate-700">
            {imgEl ? (
              <>
                <div
                  className="relative rounded-lg overflow-hidden border-2 border-sky-500 shadow-sm touch-none"
                  style={{
                    width: cfg.viewW,
                    height: cfg.viewH,
                    backgroundImage:
                      bgMode === 'transparent'
                        ? 'repeating-conic-gradient(#cbd5e1 0% 25%, #f8fafc 0% 50%)'
                        : undefined,
                    backgroundSize: '16px 16px',
                  }}
                >
                  <canvas
                    ref={canvasRef}
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    onPointerCancel={handlePointerUp}
                    className="cursor-grab active:cursor-grabbing block"
                  />
                </div>
                <p className="text-[11px] text-slate-500 inline-flex items-center gap-1">
                  <Move className="w-3.5 h-3.5" />
                  Drag image to position inside frame · Output: {cfg.outW} × {cfg.outH} px
                </p>
              </>
            ) : (
              <div className="py-10 text-center space-y-2">
                <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                  Select your hospital or clinic logo to crop &amp; resize
                </p>
                <p className="text-xs text-slate-500">
                  Supports PNG (transparent recommended), JPEG, or WebP from phone gallery or computer.
                </p>
              </div>
            )}
          </div>

          {/* Zoom, Rotate, Background & Live Previews */}
          {imgEl && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                    <span className="font-medium">Zoom ({Math.round(zoom * 100)}%)</span>
                    <button
                      type="button"
                      onClick={() => {
                        setZoom(1);
                        setOffset({ x: 0, y: 0 });
                        setRotation(0);
                      }}
                      className="text-sky-600 dark:text-sky-400 hover:underline"
                    >
                      Center &amp; Reset
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <ZoomOut className="w-4 h-4 text-slate-400 shrink-0" />
                    <input
                      type="range"
                      min={0.4}
                      max={3}
                      step={0.05}
                      value={zoom}
                      onChange={(e) => setZoom(Number(e.target.value))}
                      className="w-full"
                    />
                    <ZoomIn className="w-4 h-4 text-slate-400 shrink-0" />
                  </div>
                </div>

                <div className="flex items-end justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setRotation((r) => (r + 90) % 360)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <RotateCw className="w-3.5 h-3.5" />
                    Rotate 90°
                  </button>

                  <div className="inline-flex p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
                    <button
                      type="button"
                      onClick={() => setBgMode('transparent')}
                      className={`px-2.5 py-1 rounded ${bgMode === 'transparent' ? 'bg-white dark:bg-slate-700 font-semibold' : ''}`}
                    >
                      Transparent
                    </button>
                    <button
                      type="button"
                      onClick={() => setBgMode('white')}
                      className={`px-2.5 py-1 rounded ${bgMode === 'white' ? 'bg-white dark:bg-slate-700 font-semibold' : ''}`}
                    >
                      White Fill
                    </button>
                  </div>
                </div>
              </div>

              {previewUrl && (
                <div className="grid grid-cols-2 gap-3 pt-2 border-t border-slate-200 dark:border-slate-800 text-xs">
                  <div className="p-3 rounded-lg bg-white border border-slate-200 flex items-center gap-2.5">
                    <img src={previewUrl} alt="Light header preview" className="h-9 max-w-[140px] object-contain" />
                    <span className="text-slate-500 text-[11px]">Light Header</span>
                  </div>
                  <div className="p-3 rounded-lg bg-slate-900 border border-slate-700 flex items-center gap-2.5">
                    <img src={previewUrl} alt="Dark header preview" className="h-9 max-w-[140px] object-contain" />
                    <span className="text-slate-400 text-[11px]">Dark Header</span>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <div className="px-6 py-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!imgEl}
            onClick={handleExportCropped}
            className="inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold rounded-lg clinic-btn-primary disabled:opacity-40"
          >
            <Check className="w-4 h-4" />
            Apply Cropped Logo
          </button>
        </div>
      </div>
    </div>
  );
};
