import { jsPDF } from 'jspdf';
import { BRAND_ASSETS } from '../components/UpcharDeskLogo.tsx';
import { formatTenDigitPhone } from './phone.ts';

export interface PrintablePrescriptionData {
  prescription: Record<string, any>;
  items: Array<Record<string, any>>;
}

export interface ClinicPrintBranding {
  clinicName?: string;
  logoUrl?: string | null;
  primaryColor?: string | null;
  secondaryColor?: string | null;
  subtitle?: string | null;
}

export interface PrintableClinicReportData {
  clinicName: string;
  branding?: ClinicPrintBranding;
  fromDate: string;
  toDate: string;
  summary: Record<string, any>;
  byDay: Array<Record<string, any>>;
  metricDefinitions?: Record<string, string>;
}

export interface PrintableTablePdfData {
  title: string;
  fileName: string;
  columns: Array<{ header: string }>;
  rows: string[][];
  branding?: ClinicPrintBranding;
  subtitle?: string;
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  if (!text) return [];
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    const test = current ? `${current} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && current) {
      lines.push(current);
      current = w;
    } else {
      current = test;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function loadCanvasImage(src: string | null | undefined): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (!src || typeof Image === 'undefined') {
      resolve(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function drawFittedImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  maxW: number,
  maxH: number,
  alignRight = false
): { width: number; height: number } {
  const scale = Math.min(maxW / img.naturalWidth, maxH / img.naturalHeight);
  const w = Math.round(img.naturalWidth * scale);
  const h = Math.round(img.naturalHeight * scale);
  const drawX = alignRight ? x + (maxW - w) : x;
  ctx.drawImage(img, drawX, y, w, h);
  return { width: w, height: h };
}

/**
 * Generates an A4 downloadable bilingual prescription PDF using HarfBuzz Canvas rendering.
 * Automatically renders the clinic's uploaded white-label logo & primary color when configured,
 * and embeds the dedicated grayscale UpcharDesk logo in the print footer.
 */
export async function downloadBilingualPrescriptionPdf(
  data: PrintablePrescriptionData
): Promise<void> {
  const { prescription: rx, items } = data;
  const isGu = rx.language === 'gu';

  if (typeof document !== 'undefined' && document.fonts?.ready) {
    await document.fonts.ready;
  }

  const [clinicLogoImg, grayLogoImg] = await Promise.all([
    loadCanvasImage(rx.clinic_logo_url),
    loadCanvasImage(BRAND_ASSETS.logoHorizontalGrayscalePng),
  ]);

  const width = 1240;
  const height = 1754;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable.');

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  const primary = rx.clinic_primary_color || '#0B2C66';
  const marginX = 72;
  const contentW = width - marginX * 2;
  let y = 72;

  // Top Clinic Brand Accent Bar
  ctx.fillStyle = primary;
  ctx.fillRect(marginX, y, contentW, 8);
  y += 28;

  // Clinic Letterhead with uploaded clinic logo (when present)
  let headerTextX = marginX;
  if (clinicLogoImg) {
    const fitted = drawFittedImage(ctx, clinicLogoImg, marginX, y, 110, 88, false);
    headerTextX = marginX + fitted.width + 20;
  }

  const titleBaseline = y + 26;
  ctx.fillStyle = '#0f172a';
  ctx.font = '700 30px "Plus Jakarta Sans", "Noto Sans Gujarati", sans-serif';
  ctx.fillText(String(rx.clinic_name || 'Medical Clinic'), headerTextX, titleBaseline);

  ctx.fillStyle = '#475569';
  ctx.font = '400 17px "DM Sans", "Noto Sans Gujarati", sans-serif';
  const clinicAddr = `${rx.clinic_address || ''}${rx.clinic_city ? `, ${rx.clinic_city}` : ''}${rx.clinic_state ? `, ${rx.clinic_state}` : ''}`;
  ctx.fillText(clinicAddr, headerTextX, titleBaseline + 28);
  ctx.fillText(`${formatTenDigitPhone(rx.clinic_phone) || ''}   ·   ${rx.clinic_email || ''}`, headerTextX, titleBaseline + 52);

  let headerBottom = titleBaseline + 68;
  if (rx.prescription_header_note) {
    ctx.fillStyle = primary;
    ctx.font = '500 16px "DM Sans", "Noto Sans Gujarati", sans-serif';
    ctx.fillText(String(rx.prescription_header_note), headerTextX, titleBaseline + 76);
    headerBottom = titleBaseline + 92;
  }
  if (clinicLogoImg) {
    headerBottom = Math.max(headerBottom, y + 96);
  }

  // Right-aligned Doctor Info
  ctx.textAlign = 'right';
  ctx.fillStyle = '#0f172a';
  ctx.font = '700 22px "Plus Jakarta Sans", "Noto Sans Gujarati", sans-serif';
  ctx.fillText(String(rx.doctor_name || ''), width - marginX, titleBaseline);
  ctx.fillStyle = '#334155';
  ctx.font = '500 17px "DM Sans", "Noto Sans Gujarati", sans-serif';
  ctx.fillText(String(rx.doctor_qualifications || 'Doctor'), width - marginX, titleBaseline + 26);
  ctx.font = '400 15px "IBM Plex Mono", monospace';
  ctx.fillText(`Reg. No: ${rx.doctor_registration_number || '—'}`, width - marginX, titleBaseline + 50);
  ctx.textAlign = 'left';

  y = headerBottom + 10;
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(marginX, y);
  ctx.lineTo(width - marginX, y);
  ctx.stroke();
  y += 32;

  // Prescription & Patient Metadata Grid
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(marginX, y - 20, contentW, 112);
  ctx.strokeStyle = '#e2e8f0';
  ctx.strokeRect(marginX, y - 20, contentW, 112);

  ctx.fillStyle = '#0f172a';
  ctx.font = '600 18px "DM Sans", "Noto Sans Gujarati", sans-serif';
  ctx.fillText(
    `${isGu ? 'દર્દીનું નામ' : 'Patient'}: ${rx.patient_name || ''} (${rx.patient_code || ''})`,
    marginX + 18,
    y + 10
  );
  ctx.font = '400 17px "DM Sans", "Noto Sans Gujarati", sans-serif';
  ctx.fillStyle = '#334155';
  ctx.fillText(
    `${isGu ? 'ફોન' : 'Mobile'}: ${formatTenDigitPhone(rx.patient_phone) || '—'}   ·   ${isGu ? 'જન્મ તારીખ' : 'DOB'}: ${rx.patient_dob || '—'}`,
    marginX + 18,
    y + 42
  );
  ctx.fillText(
    `${isGu ? 'એલર્જી' : 'Allergies'}: ${rx.patient_allergies || (isGu ? 'કોઈ નોંધાયેલ નથી' : 'None reported')}`,
    marginX + 18,
    y + 72
  );

  ctx.textAlign = 'right';
  ctx.fillStyle = '#0f172a';
  ctx.font = '600 17px "IBM Plex Mono", monospace';
  ctx.fillText(`${rx.prescription_number} (v${rx.version || 1})`, width - marginX - 18, y + 10);
  ctx.font = '400 16px "DM Sans", "Noto Sans Gujarati", sans-serif';
  ctx.fillStyle = '#475569';
  const rxDate = String(rx.signed_at || rx.created_at || '').slice(0, 10);
  ctx.fillText(`${isGu ? 'તારીખ' : 'Date'}: ${rxDate}`, width - marginX - 18, y + 42);
  ctx.fillText(
    `${isGu ? 'સ્થિતિ' : 'Status'}: ${rx.status === 'finalized' ? (isGu ? 'ડોક્ટર દ્વારા મંજૂર' : 'Clinician Signed') : 'Draft'}`,
    width - marginX - 18,
    y + 72
  );
  ctx.textAlign = 'left';

  y += 126;

  // Clinical Assessment / Diagnosis
  if (rx.diagnosis_summary) {
    ctx.fillStyle = primary;
    ctx.font = '700 18px "Plus Jakarta Sans", "Noto Sans Gujarati", sans-serif';
    ctx.fillText(isGu ? 'નિદાન / ક્લિનિકલ મૂલ્યાંકન' : 'Clinical Assessment / Diagnosis', marginX, y);
    y += 26;
    ctx.fillStyle = '#0f172a';
    ctx.font = '400 18px "DM Sans", "Noto Sans Gujarati", sans-serif';
    for (const line of wrapText(ctx, String(rx.diagnosis_summary), contentW)) {
      ctx.fillText(line, marginX, y);
      y += 26;
    }
    y += 12;
  }

  // Rx Symbol & Medicines Table Header
  ctx.fillStyle = primary;
  ctx.font = '700 28px "Plus Jakarta Sans", serif';
  ctx.fillText('Rx', marginX, y);
  ctx.font = '600 18px "Plus Jakarta Sans", "Noto Sans Gujarati", sans-serif';
  ctx.fillText(isGu ? 'સૂચવેલ ઔષધો (Prescribed Medicines)' : 'Prescribed Medicines', marginX + 52, y);
  y += 20;

  ctx.fillStyle = '#f1f5f9';
  ctx.fillRect(marginX, y, contentW, 38);
  ctx.fillStyle = '#334155';
  ctx.font = '700 15px "DM Sans", "Noto Sans Gujarati", sans-serif';
  ctx.fillText(isGu ? 'ઔષધનું નામ' : 'Medicine', marginX + 12, y + 25);
  ctx.fillText(isGu ? 'માત્રા અને રીત' : 'Dosage / Route', marginX + 410, y + 25);
  ctx.fillText(isGu ? 'સમય / કેટલી વાર' : 'Frequency', marginX + 640, y + 25);
  ctx.fillText(isGu ? 'સમયગાળો' : 'Duration', marginX + 910, y + 25);
  y += 58;

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    ctx.fillStyle = '#0f172a';
    ctx.font = '600 17px "DM Sans", "Noto Sans Gujarati", sans-serif';
    ctx.fillText(`${i + 1}. ${it.medicine_name}`, marginX + 12, y);
    ctx.font = '400 16px "DM Sans", "Noto Sans Gujarati", sans-serif';
    ctx.fillText(`${it.dosage} (${it.route || 'Oral'})`, marginX + 410, y);
    ctx.fillText(String(it.frequency || ''), marginX + 640, y);
    ctx.fillText(`${it.duration || ''}${it.quantity ? ` · ${it.quantity}` : ''}`, marginX + 910, y);
    y += 24;

    const subNotes = [
      it.food_instructions ? `${isGu ? 'ભોજન' : 'Food'}: ${it.food_instructions}` : '',
      it.anupana ? `${isGu ? 'અનુપાન' : 'Anupana'}: ${it.anupana}` : '',
      it.special_instructions || '',
    ]
      .filter(Boolean)
      .join('  ·  ');

    if (subNotes) {
      ctx.fillStyle = '#475569';
      ctx.font = '400 15px "DM Sans", "Noto Sans Gujarati", sans-serif';
      for (const ln of wrapText(ctx, subNotes, contentW - 32)) {
        ctx.fillText(ln, marginX + 26, y);
        y += 22;
      }
    }

    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(marginX, y + 4);
    ctx.lineTo(width - marginX, y + 4);
    ctx.stroke();
    y += 28;
  }

  y += 14;
  const sections: Array<[string, string]> = [
    [isGu ? 'પથ્ય / આહાર સલાહ' : 'Dietary Advice (Pathya)', String(rx.dietary_advice || '')],
    [isGu ? 'ખાસ સાવચેતીઓ' : 'Special Precautions', String(rx.special_precautions || '')],
    [
      isGu ? 'ફોલો-અપ સૂચનાઓ' : 'Follow-Up Recommendations',
      [rx.follow_up_recommendations, rx.follow_up_date ? `${isGu ? 'આગામી તારીખ' : 'Next Visit'}: ${rx.follow_up_date}` : '']
        .filter(Boolean)
        .join(' · '),
    ],
  ];

  for (const [label, val] of sections) {
    if (!val) continue;
    ctx.fillStyle = primary;
    ctx.font = '700 16px "Plus Jakarta Sans", "Noto Sans Gujarati", sans-serif';
    ctx.fillText(label, marginX, y);
    y += 24;
    ctx.fillStyle = '#1e293b';
    ctx.font = '400 16px "DM Sans", "Noto Sans Gujarati", sans-serif';
    for (const ln of wrapText(ctx, val, contentW)) {
      ctx.fillText(ln, marginX, y);
      y += 23;
    }
    y += 14;
  }

  // Signature & Grayscale Platform Footer (uses clinic logo in letterhead if uploaded, grayscale UpcharDesk fallback if not)
  const sigY = height - 200;
  ctx.strokeStyle = '#cbd5e1';
  ctx.beginPath();
  ctx.moveTo(marginX, sigY - 24);
  ctx.lineTo(width - marginX, sigY - 24);
  ctx.stroke();

  if (!clinicLogoImg && grayLogoImg) {
    drawFittedImage(ctx, grayLogoImg, marginX, sigY - 8, 210, 56, false);
  } else if (clinicLogoImg) {
    ctx.fillStyle = '#64748b';
    ctx.font = '500 15px "DM Sans", "Noto Sans Gujarati", sans-serif';
    ctx.fillText(String(rx.clinic_name || ''), marginX, sigY + 12);
    ctx.font = '400 13px "DM Sans", sans-serif';
    ctx.fillText('Official Clinical Prescription', marginX, sigY + 34);
  }

  ctx.textAlign = 'right';
  ctx.fillStyle = '#0f172a';
  ctx.font = '700 18px "Plus Jakarta Sans", "Noto Sans Gujarati", sans-serif';
  ctx.fillText(String(rx.doctor_signature_label || rx.doctor_name || ''), width - marginX, sigY + 10);
  ctx.fillStyle = '#475569';
  ctx.font = '400 14px "IBM Plex Mono", monospace';
  ctx.fillText(
    rx.status === 'finalized'
      ? `Authenticated Clinician Approval · ${String(rx.signature_hash || '').slice(0, 18)}`
      : 'UNFINALIZED DRAFT — NOT VALID FOR DISPENSING',
    width - marginX,
    sigY + 36
  );
  ctx.textAlign = 'left';

  if (rx.prescription_footer_note) {
    ctx.fillStyle = '#64748b';
    ctx.font = '400 14px "DM Sans", "Noto Sans Gujarati", sans-serif';
    ctx.fillText(String(rx.prescription_footer_note), marginX, height - 74);
  }

  const imgData = canvas.toDataURL('image/png');
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  pdf.addImage(imgData, 'PNG', 0, 0, 210, 297);
  pdf.save(`${rx.prescription_number || 'prescription'}_v${rx.version || 1}.pdf`);
}

/**
 * Generates an A4 Clinic Operational Report PDF branded with the clinic's own uploaded logo
 * and theme color (falling back to the print-ready grayscale UpcharDesk logo when none is set).
 */
export async function downloadClinicReportPdf(data: PrintableClinicReportData): Promise<void> {
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    await document.fonts.ready;
  }

  const [clinicLogoImg, grayLogoImg] = await Promise.all([
    loadCanvasImage(data.branding?.logoUrl),
    loadCanvasImage(BRAND_ASSETS.logoHorizontalGrayscalePng),
  ]);

  const width = 1240;
  const height = 1754;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable.');

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  const primary = data.branding?.primaryColor || '#3A3F47';
  const marginX = 72;
  const contentW = width - marginX * 2;
  let y = 72;

  ctx.fillStyle = primary;
  ctx.fillRect(marginX, y, contentW, 6);
  y += 38;

  // Left: Clinic & Report Title
  ctx.fillStyle = '#1f2937';
  ctx.font = '700 30px "Plus Jakarta Sans", "Noto Sans Gujarati", sans-serif';
  ctx.fillText(data.clinicName || 'Clinic Operational Report', marginX, y);
  y += 30;
  ctx.fillStyle = '#4b5563';
  ctx.font = '500 18px "DM Sans", sans-serif';
  ctx.fillText(`Operational Report  ·  ${data.fromDate} to ${data.toDate}`, marginX, y);

  // Right: Clinic Custom Logo (when uploaded) or Dedicated Grayscale UpcharDesk Print Logo
  const headerLogo = clinicLogoImg || grayLogoImg;
  if (headerLogo) {
    drawFittedImage(ctx, headerLogo, width - marginX - 240, 82, 240, 74, true);
  }

  y += 38;
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(marginX, y);
  ctx.lineTo(width - marginX, y);
  ctx.stroke();
  y += 36;

  // KPI Boxes
  const kpis: Array<[string, string]> = [
    ['Total Appointments', String(data.summary?.totalAppointments ?? 0)],
    ['Completion Rate', `${data.summary?.completionRatePercent ?? 0}%`],
    ['No-Show Rate', `${data.summary?.noShowRatePercent ?? 0}%`],
    ['Signed Prescriptions', String(data.summary?.prescriptionsFinalized ?? 0)],
  ];
  const cardGap = 20;
  const cardW = (contentW - cardGap * 3) / 4;
  kpis.forEach(([label, val], idx) => {
    const x = marginX + idx * (cardW + cardGap);
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(x, y, cardW, 108);
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(x, y, cardW, 108);

    ctx.fillStyle = '#4b5563';
    ctx.font = '500 15px "DM Sans", sans-serif';
    ctx.fillText(label, x + 18, y + 34);
    ctx.fillStyle = primary;
    ctx.font = '700 32px "IBM Plex Mono", monospace';
    ctx.fillText(val, x + 18, y + 82);
  });

  y += 150;

  ctx.fillStyle = '#1f2937';
  ctx.font = '700 20px "Plus Jakarta Sans", sans-serif';
  ctx.fillText('Daily Appointment Volume', marginX, y);
  y += 22;

  ctx.fillStyle = '#f1f5f9';
  ctx.fillRect(marginX, y, contentW, 40);
  ctx.fillStyle = '#374151';
  ctx.font = '700 15px "DM Sans", sans-serif';
  ctx.fillText('Date', marginX + 16, y + 26);
  ctx.fillText('Total Scheduled', marginX + 360, y + 26);
  ctx.fillText('Completed', marginX + 680, y + 26);
  y += 58;

  const rows = (data.byDay ?? []).slice(0, 26);
  for (const r of rows) {
    ctx.fillStyle = '#1f2937';
    ctx.font = '400 16px "IBM Plex Mono", monospace';
    ctx.fillText(String(r.date || ''), marginX + 16, y);
    ctx.fillText(String(r.total ?? 0), marginX + 360, y);
    ctx.fillText(String(r.completed ?? 0), marginX + 680, y);
    ctx.strokeStyle = '#e2e8f0';
    ctx.beginPath();
    ctx.moveTo(marginX, y + 10);
    ctx.lineTo(width - marginX, y + 10);
    ctx.stroke();
    y += 34;
  }

  const footY = height - 150;
  ctx.strokeStyle = '#cbd5e1';
  ctx.beginPath();
  ctx.moveTo(marginX, footY);
  ctx.lineTo(width - marginX, footY);
  ctx.stroke();

  ctx.fillStyle = '#4b5563';
  ctx.font = '400 14px "DM Sans", sans-serif';
  if (data.metricDefinitions?.completionRatePercent) {
    ctx.fillText(`Calculation: ${data.metricDefinitions.completionRatePercent}`, marginX, footY + 32);
  }
  ctx.fillText(
    `${data.clinicName || 'UpcharDesk'} · Generated ${new Date().toISOString().slice(0, 10)}`,
    marginX,
    footY + 64
  );

  const imgData = canvas.toDataURL('image/png');
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  pdf.addImage(imgData, 'PNG', 0, 0, 210, 297);
  pdf.save(`clinic-report-${data.fromDate}-to-${data.toDate}.pdf`);
}

/**
 * Generates a multi-page, bilingual-safe A4 PDF export for any DataTable in the application.
 * Branded with the active clinic's own uploaded logo & theme color (or UpcharDesk grayscale fallback).
 */
export async function downloadDataTablePdf(data: PrintableTablePdfData): Promise<void> {
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    await document.fonts.ready;
  }

  const [clinicLogoImg, grayLogoImg] = await Promise.all([
    loadCanvasImage(data.branding?.logoUrl),
    loadCanvasImage(BRAND_ASSETS.logoHorizontalGrayscalePng),
  ]);

  const isLandscape = data.columns.length >= 5;
  const pageW = isLandscape ? 1754 : 1240;
  const pageH = isLandscape ? 1240 : 1754;
  const pdfW = isLandscape ? 297 : 210;
  const pdfH = isLandscape ? 210 : 297;

  const primary = data.branding?.primaryColor || '#0B2C66';
  const clinicTitle = data.branding?.clinicName || 'UpcharDesk';
  const marginX = 64;
  const contentW = pageW - marginX * 2;
  const colCount = Math.max(1, data.columns.length);
  const colW = contentW / colCount;
  const rowH = 38;

  const firstPageRowsY = 236;
  const maxRowsPerPage = Math.max(10, Math.floor((pageH - firstPageRowsY - 90) / rowH));
  const totalPages = Math.max(1, Math.ceil(data.rows.length / maxRowsPerPage));

  const pdf = new jsPDF({
    orientation: isLandscape ? 'landscape' : 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const exportDate = new Date().toISOString().slice(0, 16).replace('T', ' ');

  for (let pageIdx = 0; pageIdx < totalPages; pageIdx++) {
    const canvas = document.createElement('canvas');
    canvas.width = pageW;
    canvas.height = pageH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable.');

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, pageW, pageH);

    // Top Theme Accent Bar
    ctx.fillStyle = primary;
    ctx.fillRect(marginX, 52, contentW, 6);

    // Left Title & Clinic Name
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 26px "Plus Jakarta Sans", "Noto Sans Gujarati", sans-serif';
    ctx.fillText(clinicTitle, marginX, 94);

    ctx.fillStyle = primary;
    ctx.font = '600 19px "Plus Jakarta Sans", "Noto Sans Gujarati", sans-serif';
    ctx.fillText(data.title, marginX, 124);

    ctx.fillStyle = '#64748b';
    ctx.font = '400 14px "DM Sans", "Noto Sans Gujarati", sans-serif';
    const metaLine = [data.subtitle, `Total Records: ${data.rows.length}`, `Exported: ${exportDate}`]
      .filter(Boolean)
      .join('  ·  ');
    ctx.fillText(metaLine, marginX, 148);

    // Right Logo (Clinic's own uploaded logo or UpcharDesk grayscale print logo)
    const headerLogo = clinicLogoImg || grayLogoImg;
    if (headerLogo) {
      drawFittedImage(ctx, headerLogo, pageW - marginX - 220, 68, 220, 70, true);
    }

    // Table Header Row
    const headerY = 176;
    ctx.fillStyle = primary;
    ctx.fillRect(marginX, headerY, contentW, 42);
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 14px "DM Sans", "Noto Sans Gujarati", sans-serif';
    data.columns.forEach((col, i) => {
      const cellX = marginX + i * colW + 10;
      const truncated = truncateToWidth(ctx, col.header, colW - 18);
      ctx.fillText(truncated, cellX, headerY + 26);
    });

    // Data Rows
    const pageRows = data.rows.slice(pageIdx * maxRowsPerPage, (pageIdx + 1) * maxRowsPerPage);
    let y = firstPageRowsY;

    if (pageRows.length === 0) {
      ctx.fillStyle = '#64748b';
      ctx.font = '400 16px "DM Sans", sans-serif';
      ctx.fillText('No matching records found.', marginX + 12, y + 10);
    } else {
      pageRows.forEach((row, rIdx) => {
        if (rIdx % 2 === 1) {
          ctx.fillStyle = '#f8fafc';
          ctx.fillRect(marginX, y - 22, contentW, rowH);
        }
        ctx.fillStyle = '#1e293b';
        ctx.font = '400 14px "DM Sans", "Noto Sans Gujarati", sans-serif';
        row.forEach((cellVal, cIdx) => {
          const cellX = marginX + cIdx * colW + 10;
          const truncated = truncateToWidth(ctx, String(cellVal ?? '—'), colW - 18);
          ctx.fillText(truncated, cellX, y + 2);
        });
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(marginX, y + 15);
        ctx.lineTo(pageW - marginX, y + 15);
        ctx.stroke();
        y += rowH;
      });
    }

    // Footer
    ctx.strokeStyle = '#cbd5e1';
    ctx.beginPath();
    ctx.moveTo(marginX, pageH - 64);
    ctx.lineTo(pageW - marginX, pageH - 64);
    ctx.stroke();
    ctx.fillStyle = '#64748b';
    ctx.font = '400 13px "DM Sans", sans-serif';
    ctx.fillText(`${clinicTitle} · ${data.title}`, marginX, pageH - 38);
    ctx.textAlign = 'right';
    ctx.fillText(`Page ${pageIdx + 1} of ${totalPages}`, pageW - marginX, pageH - 38);
    ctx.textAlign = 'left';

    if (pageIdx > 0) pdf.addPage();
    pdf.addImage(canvas.toDataURL('image/png'), 'PNG', 0, 0, pdfW, pdfH);
  }

  const safeFile = data.fileName.replace(/[^a-zA-Z0-9_-]+/g, '-').toLowerCase();
  pdf.save(`${safeFile}.pdf`);
}

function truncateToWidth(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (ctx.measureText(clean).width <= maxW) return clean;
  let out = clean;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxW) {
    out = out.slice(0, -1);
  }
  return `${out}…`;
}
