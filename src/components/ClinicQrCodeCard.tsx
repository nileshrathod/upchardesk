import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  Download,
  QrCode,
  ExternalLink,
  Printer,
  RefreshCw,
  AlertTriangle,
  X,
} from 'lucide-react';
import { buildClinicJoinUrl, buildPublicBookingUrl, formatTenDigitPhone } from '../lib/phone.ts';

interface ClinicQrCodeCardProps {
  clinicName: string;
  clinicCode?: string;
  publicBookingId?: string | null;
  publicBookingActive?: boolean;
  bookingConfirmationMode?: 'auto_confirm' | 'manual_approval' | string;
  clinicCity?: string;
  clinicAddress?: string;
  clinicPhone?: string;
  logoUrl?: string | null;
  primaryColor?: string;
  onRegenerate?: () => Promise<void>;
  compact?: boolean;
}

export const ClinicQrCodeCard: React.FC<ClinicQrCodeCardProps> = ({
  clinicName,
  clinicCode = '',
  publicBookingId,
  publicBookingActive = true,
  bookingConfirmationMode = 'auto_confirm',
  clinicCity,
  clinicAddress,
  clinicPhone,
  logoUrl,
  primaryColor = '#0B2C66',
  onRegenerate,
  compact = false,
}) => {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [qrSvg, setQrSvg] = useState<string>('');
  const [copied, setCopied] = useState<'booking' | 'code' | 'portal' | null>(null);
  const [showPrintSheet, setShowPrintSheet] = useState(false);
  const [showRegenConfirm, setShowRegenConfirm] = useState(false);
  const [regenChecked, setRegenChecked] = useState(false);
  const [regenerating, setRegenerating] = useState(false);

  const safeColor = primaryColor && /^#[0-9a-fA-F]{6}$/.test(primaryColor) ? primaryColor : '#0B2C66';
  const bookingUrl = publicBookingId
    ? buildPublicBookingUrl(publicBookingId)
    : clinicCode
      ? buildClinicJoinUrl(clinicCode)
      : '';
  const portalJoinUrl = clinicCode ? buildClinicJoinUrl(clinicCode) : '';
  const slugSafe = (publicBookingId || clinicCode || 'clinic').toLowerCase().replace(/[^a-z0-9-]+/g, '-');

  useEffect(() => {
    if (!bookingUrl) {
      setQrDataUrl('');
      setQrSvg('');
      return;
    }
    QRCode.toDataURL(bookingUrl, {
      width: 480,
      margin: 2,
      errorCorrectionLevel: 'H',
      color: {
        dark: safeColor,
        light: '#FFFFFF',
      },
    })
      .then((url) => setQrDataUrl(url))
      .catch(() => setQrDataUrl(''));

    QRCode.toString(bookingUrl, {
      type: 'svg',
      margin: 2,
      errorCorrectionLevel: 'H',
      color: {
        dark: safeColor,
        light: '#FFFFFF',
      },
    })
      .then((svg) => setQrSvg(svg))
      .catch(() => setQrSvg(''));
  }, [bookingUrl, safeColor]);

  const handleCopy = async (kind: 'booking' | 'code' | 'portal', text: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(kind);
      window.setTimeout(() => setCopied(null), 2000);
    } catch {
      // ignore clipboard restriction
    }
  };

  const handleDownloadQrPng = () => {
    if (!qrDataUrl) return;
    const a = document.createElement('a');
    a.href = qrDataUrl;
    a.download = `${slugSafe}-booking-qr.png`;
    a.click();
  };

  const handleDownloadQrSvg = () => {
    if (!qrSvg) return;
    const blob = new Blob([qrSvg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slugSafe}-booking-qr.svg`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadPoster = async () => {
    if (!qrDataUrl) return;
    const canvas = document.createElement('canvas');
    canvas.width = 960;
    canvas.height = 1260;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Header band
    ctx.fillStyle = safeColor;
    ctx.fillRect(0, 0, canvas.width, 220);

    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.font = 'bold 42px sans-serif';
    ctx.fillText(clinicName.slice(0, 34), canvas.width / 2, 108);
    ctx.font = '500 22px sans-serif';
    const subline = clinicCity
      ? `${clinicCity} · Clinic Appointment Booking`
      : 'Clinic Appointment Booking';
    ctx.fillText(subline, canvas.width / 2, 158);

    // Clear instruction
    ctx.fillStyle = '#0F172A';
    ctx.font = 'bold 34px sans-serif';
    ctx.fillText('Scan to book your appointment.', canvas.width / 2, 305);
    ctx.fillStyle = '#475569';
    ctx.font = '400 22px sans-serif';
    ctx.fillText('Point your phone camera at this QR code — no app or account needed', canvas.width / 2, 348);

    // QR image frame
    const qrImg = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = qrDataUrl;
    });
    const qrSize = 540;
    const qrX = (canvas.width - qrSize) / 2;
    const qrY = 396;
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 4;
    ctx.strokeRect(qrX - 20, qrY - 20, qrSize + 40, qrSize + 40);
    ctx.drawImage(qrImg, qrX, qrY, qrSize, qrSize);

    // Clinic Details Footer Box
    ctx.fillStyle = '#F8FAFC';
    ctx.fillRect(100, 995, 760, 165);
    ctx.strokeStyle = safeColor;
    ctx.lineWidth = 3;
    ctx.strokeRect(100, 995, 760, 165);

    ctx.fillStyle = '#0F172A';
    ctx.font = 'bold 24px sans-serif';
    ctx.fillText(clinicName.slice(0, 46), canvas.width / 2, 1044);

    ctx.fillStyle = '#475569';
    ctx.font = '400 20px sans-serif';
    const addressLine = [clinicAddress, clinicCity].filter(Boolean).join(', ').slice(0, 68);
    if (addressLine) {
      ctx.fillText(addressLine, canvas.width / 2, 1082);
    }
    const phoneClean = formatTenDigitPhone(clinicPhone);
    if (phoneClean) {
      ctx.fillText(`Clinic Desk: +91 ${phoneClean}`, canvas.width / 2, 1116);
    }
    ctx.fillStyle = safeColor;
    ctx.font = '600 18px monospace';
    ctx.fillText(bookingUrl.replace(/^https?:\/\//, '').slice(0, 66), canvas.width / 2, 1146);

    ctx.fillStyle = '#64748B';
    ctx.font = '400 18px sans-serif';
    ctx.fillText('Choose your doctor, date, and available time slot directly from your mobile', canvas.width / 2, 1212);

    const pngUrl = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = pngUrl;
    a.download = `${slugSafe}-qr-booking-poster.png`;
    a.click();
  };

  const handleConfirmRegenerate = async () => {
    if (!onRegenerate || !regenChecked) return;
    setRegenerating(true);
    try {
      await onRegenerate();
      setShowRegenConfirm(false);
      setRegenChecked(false);
    } finally {
      setRegenerating(false);
    }
  };

  return (
    <section className={`clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl ${compact ? 'p-4 space-y-4' : 'p-6 space-y-5'}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-display font-bold flex items-center gap-2">
            <QrCode className="w-4 h-4 clinic-brand-text" />
            Clinic QR Booking Link &amp; Printable QR Sheet
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Print this clinic-specific QR code on your signboard, reception desk, visiting cards, or prescription sheets. Patients scan to book directly with <strong>{clinicName}</strong> — no login required.
          </p>
        </div>
        <div className="text-right space-y-1">
          <p className={`text-xs font-semibold ${publicBookingActive ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}`}>
            {publicBookingActive ? 'Public QR Booking Active' : 'Public QR Booking Paused'}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Mode: {bookingConfirmationMode === 'manual_approval' ? 'Pending Clinic Approval' : 'Auto-Confirm Available Slots'}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-center">
        <div className="md:col-span-4 flex flex-col items-center justify-center p-4 rounded-xl bg-white border border-slate-200">
          {logoUrl && (
            <img src={logoUrl} alt={clinicName} className="h-7 max-w-[140px] object-contain mb-2" />
          )}
          {qrDataUrl ? (
            <img
              src={qrDataUrl}
              alt={`Appointment booking QR code for ${clinicName}`}
              className="w-44 h-44 object-contain"
            />
          ) : (
            <div className="w-44 h-44 flex items-center justify-center text-xs text-slate-400">
              Generating QR...
            </div>
          )}
          <p className="mt-2 text-xs font-semibold text-slate-800 text-center">
            Scan to book your appointment.
          </p>
          {publicBookingId && (
            <p className="mt-1 text-[11px] font-mono-num text-slate-500">
              ID: {publicBookingId}
            </p>
          )}
        </div>

        <div className="md:col-span-8 space-y-4">
          <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Clinic-Specific Public QR Booking URL (Isolated to this clinic)
            </p>
            <p className="text-xs font-mono-num break-all text-slate-800 dark:text-slate-200">
              {bookingUrl}
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => handleCopy('booking', bookingUrl)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              {copied === 'booking' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              {copied === 'booking' ? 'Booking URL Copied' : 'Copy Booking URL'}
            </button>

            <a
              href={bookingUrl}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Preview Booking Page
            </a>

            <button
              type="button"
              onClick={handleDownloadQrPng}
              disabled={!qrDataUrl}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5" />
              QR PNG
            </button>

            <button
              type="button"
              onClick={handleDownloadQrSvg}
              disabled={!qrSvg}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5" />
              QR SVG
            </button>

            <button
              type="button"
              onClick={handleDownloadPoster}
              disabled={!qrDataUrl}
              className="clinic-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5" />
              Printable Poster (PNG)
            </button>

            <button
              type="button"
              onClick={() => setShowPrintSheet(true)}
              disabled={!qrDataUrl}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
            >
              <Printer className="w-3.5 h-3.5" />
              Print Sheet
            </button>
          </div>

          {clinicCode && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400">
              <span>
                Patient Portal Registration Code: <strong className="font-mono-num text-slate-700 dark:text-slate-200">{clinicCode}</strong>
              </span>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => handleCopy('code', clinicCode)}
                  className="hover:underline clinic-brand-text font-medium"
                >
                  {copied === 'code' ? 'Code Copied' : 'Copy Code'}
                </button>
                <button
                  type="button"
                  onClick={() => handleCopy('portal', portalJoinUrl)}
                  className="hover:underline clinic-brand-text font-medium"
                >
                  {copied === 'portal' ? 'Portal Link Copied' : 'Copy Portal Signup Link'}
                </button>
              </div>
            </div>
          )}

          {onRegenerate && (
            <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
              {!showRegenConfirm ? (
                <button
                  type="button"
                  onClick={() => setShowRegenConfirm(true)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400 hover:underline"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Regenerate Clinic Booking URL &amp; QR Code
                </button>
              ) : (
                <div className="p-3.5 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 space-y-2.5 text-xs">
                  <div className="flex items-start gap-2 text-amber-900 dark:text-amber-200">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <p>
                      Regenerating creates a new booking URL and permanently invalidates previously printed QR codes. Patients scanning an old QR will see a notice to ask reception for the updated QR.
                    </p>
                  </div>
                  <label className="flex items-center gap-2 text-slate-800 dark:text-slate-200">
                    <input
                      type="checkbox"
                      checked={regenChecked}
                      onChange={(e) => setRegenChecked(e.target.checked)}
                    />
                    <span>I understand previously printed QR codes for {clinicName} will stop working.</span>
                  </label>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={!regenChecked || regenerating}
                      onClick={handleConfirmRegenerate}
                      className="px-3 py-1.5 rounded-lg bg-amber-700 hover:bg-amber-800 text-white font-semibold disabled:opacity-40"
                    >
                      {regenerating ? 'Regenerating...' : 'Confirm Regenerate QR'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowRegenConfirm(false);
                        setRegenChecked(false);
                      }}
                      className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Print-Friendly QR Sheet Modal */}
      {showPrintSheet && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white text-slate-900 rounded-2xl shadow-2xl border border-slate-200 overflow-hidden">
            <div className="no-print px-5 py-3.5 border-b border-slate-200 flex items-center justify-between bg-slate-50">
              <span className="text-xs font-semibold text-slate-700">Print-Friendly Clinic QR Sheet</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg text-white"
                  style={{ backgroundColor: safeColor }}
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print Now
                </button>
                <button
                  type="button"
                  onClick={() => setShowPrintSheet(false)}
                  className="p-1.5 text-slate-500 hover:text-slate-900"
                  aria-label="Close print preview"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-8 text-center space-y-5">
              <div className="flex flex-col items-center gap-2">
                {logoUrl && <img src={logoUrl} alt={clinicName} className="h-12 max-w-[180px] object-contain" />}
                <h2 className="text-2xl font-display font-bold" style={{ color: safeColor }}>
                  {clinicName}
                </h2>
                {(clinicAddress || clinicCity) && (
                  <p className="text-xs text-slate-600 max-w-sm">
                    {[clinicAddress, clinicCity].filter(Boolean).join(', ')}
                  </p>
                )}
              </div>

              <div className="space-y-1">
                <p className="text-lg font-bold text-slate-900">Scan to book your appointment.</p>
                <p className="text-xs text-slate-500">
                  Open your phone camera and scan below to pick an available doctor &amp; time slot.
                </p>
              </div>

              <div className="inline-block p-4 rounded-xl border-2" style={{ borderColor: safeColor }}>
                {qrDataUrl && (
                  <img
                    src={qrDataUrl}
                    alt={`Scan to book at ${clinicName}`}
                    className="w-60 h-60 object-contain"
                  />
                )}
              </div>

              <div className="pt-2 border-t border-slate-200 space-y-1 text-xs text-slate-600">
                {clinicPhone && (
                  <p className="font-mono-num font-semibold text-slate-800">
                    Clinic Helpdesk: +91 {formatTenDigitPhone(clinicPhone)}
                  </p>
                )}
                <p className="font-mono-num text-[11px] text-slate-500 break-all">{bookingUrl}</p>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
