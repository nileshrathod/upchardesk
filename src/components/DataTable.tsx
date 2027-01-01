import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Download,
  FileSpreadsheet,
  Printer,
  Search,
  X,
} from 'lucide-react';
import { downloadDataTablePdf } from '../lib/pdf.ts';
import type { ClinicPrintBranding } from '../lib/pdf.ts';
import { UpcharDeskPrintLogo } from './UpcharDeskLogo.tsx';

export interface DataTableColumn<T> {
  key: string;
  header: string;
  /** Custom JSX cell renderer */
  render?: (row: T) => React.ReactNode;
  /** Plain-text string used for searching, sorting, CSV/PDF export, and printing */
  exportValue?: (row: T) => string | number | null | undefined;
  /** Optional custom sort key (falls back to exportValue or row[key]) */
  sortValue?: (row: T) => string | number;
  /** Allow clicking column header to sort (default: true unless isAction) */
  sortable?: boolean;
  /** Include in global search matching (default: true unless isAction) */
  searchable?: boolean;
  /** Action column excluded from CSV/PDF export and print view */
  isAction?: boolean;
  align?: 'left' | 'right';
  className?: string;
}

export interface DataTableProps<T> {
  title: string;
  subtitle?: string;
  exportFileName?: string;
  data: T[];
  columns: Array<DataTableColumn<T>>;
  getRowKey: (row: T, index: number) => string;
  searchPlaceholder?: string;
  emptyMessage?: string;
  initialPageSize?: number | 'all';
  branding?: ClinicPrintBranding;
  headerRight?: React.ReactNode;
  compact?: boolean;
}

/**
 * Neutralizes CSV formula injection (Excel/Sheets cells starting with =, +, -, @, tab, or CR)
 * and wraps values cleanly according to RFC 4180.
 */
function escapeCsvCell(raw: unknown): string {
  let str = String(raw ?? '').replace(/\r?\n/g, ' ').trim();
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function DataTable<T extends Record<string, any>>({
  title,
  subtitle,
  exportFileName,
  data,
  columns,
  getRowKey,
  searchPlaceholder = 'Search any name, phone, ID, or field...',
  emptyMessage = 'No matching records found.',
  initialPageSize = 10,
  branding,
  headerRight,
  compact = false,
}: DataTableProps<T>) {
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [pageSize, setPageSize] = useState<number | 'all'>(initialPageSize);
  const [page, setPage] = useState(1);
  const [exportingPdf, setExportingPdf] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const exportableColumns = useMemo(
    () => columns.filter((col) => !col.isAction),
    [columns]
  );

  const getPlainValue = (row: T, col: DataTableColumn<T>): string => {
    const raw = col.exportValue ? col.exportValue(row) : row[col.key];
    if (raw === null || raw === undefined) return '';
    return String(raw);
  };

  // 1. Multi-column instant search (supports English & Gujarati Unicode, 10-digit mobile numbers, IDs, etc.)
  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return data;
    const tokens = q.split(/\s+/).filter(Boolean);
    return data.filter((row) => {
      const values = columns
        .filter((c) => !c.isAction && c.searchable !== false)
        .map((c) => getPlainValue(row, c).toLowerCase());
      const haystack = values.join(' ');
      const compactDigits = values.map((v) => v.replace(/\D/g, '')).filter(Boolean).join(' ');
      return tokens.every((tok) => {
        if (haystack.includes(tok)) return true;
        const tokDigits = tok.replace(/\D/g, '');
        if (tokDigits.length >= 3) {
          const stripped = tokDigits.length === 12 && tokDigits.startsWith('91') ? tokDigits.slice(2) : tokDigits;
          return compactDigits.includes(stripped);
        }
        return false;
      });
    });
  }, [data, columns, search]);

  // 2. Column sorting
  const sortedRows = useMemo(() => {
    if (!sortKey) return filteredRows;
    const col = columns.find((c) => c.key === sortKey);
    if (!col) return filteredRows;
    const copy = [...filteredRows];
    copy.sort((a, b) => {
      const va = col.sortValue ? col.sortValue(a) : getPlainValue(a, col);
      const vb = col.sortValue ? col.sortValue(b) : getPlainValue(b, col);

      if (typeof va === 'number' && typeof vb === 'number') {
        return sortDir === 'asc' ? va - vb : vb - va;
      }
      const sa = String(va ?? '');
      const sb = String(vb ?? '');
      const cmp = sa.localeCompare(sb, undefined, { numeric: true, sensitivity: 'base' });
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return copy;
  }, [filteredRows, sortKey, sortDir, columns]);

  // 3. Pagination & View All
  const totalFiltered = sortedRows.length;
  const effectivePageSize = pageSize === 'all' ? Math.max(1, totalFiltered) : pageSize;
  const totalPages = pageSize === 'all' ? 1 : Math.max(1, Math.ceil(totalFiltered / effectivePageSize));
  const safePage = Math.min(page, totalPages);

  const visibleRows = useMemo(() => {
    if (pageSize === 'all') return sortedRows;
    const start = (safePage - 1) * effectivePageSize;
    return sortedRows.slice(start, start + effectivePageSize);
  }, [sortedRows, pageSize, safePage, effectivePageSize]);

  const startIdx = totalFiltered === 0 ? 0 : pageSize === 'all' ? 1 : (safePage - 1) * effectivePageSize + 1;
  const endIdx = totalFiltered === 0 ? 0 : pageSize === 'all' ? totalFiltered : Math.min(totalFiltered, safePage * effectivePageSize);

  const toggleSort = (col: DataTableColumn<T>) => {
    if (col.isAction || col.sortable === false) return;
    if (sortKey === col.key) {
      if (sortDir === 'asc') setSortDir('desc');
      else setSortKey(null);
    } else {
      setSortKey(col.key);
      setSortDir('asc');
    }
    setPage(1);
  };

  // Export CSV (UTF-8 BOM for clean Excel Gujarati/Unicode migration)
  const handleExportCsv = () => {
    const headerLine = exportableColumns.map((c) => escapeCsvCell(c.header)).join(',');
    const bodyLines = sortedRows.map((row) =>
      exportableColumns.map((c) => escapeCsvCell(getPlainValue(row, c))).join(',')
    );
    const csvContent = `\uFEFF${[headerLine, ...bodyLines].join('\r\n')}`;
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const baseName = (exportFileName || title).replace(/[^a-zA-Z0-9_-]+/g, '-').toLowerCase();
    a.download = `${baseName}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Export Branded PDF (all currently filtered & sorted rows)
  const handleExportPdf = async () => {
    setExportingPdf(true);
    try {
      await downloadDataTablePdf({
        title,
        subtitle: search.trim() ? `Filtered by "${search.trim()}"` : subtitle,
        fileName: `${exportFileName || title}-${new Date().toISOString().slice(0, 10)}`,
        columns: exportableColumns.map((c) => ({ header: c.header })),
        rows: sortedRows.map((row) => exportableColumns.map((c) => getPlainValue(row, c) || '—')),
        branding,
      });
    } finally {
      setExportingPdf(false);
    }
  };

  // Print only this DataTable with Clinic Logo / Theme Header
  const handlePrintTable = () => {
    const el = containerRef.current;
    if (!el) {
      window.print();
      return;
    }
    el.classList.add('datatable-print-target');
    document.body.classList.add('printing-datatable');

    const cleanup = () => {
      el.classList.remove('datatable-print-target');
      document.body.classList.remove('printing-datatable');
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    window.print();
    // Fallback cleanup for browsers where afterprint doesn't fire
    window.setTimeout(cleanup, 1500);
  };

  const cellPad = compact ? 'py-2.5 px-3.5' : 'py-3 px-4';

  return (
    <div
      ref={containerRef}
      className="clinic-card-surface bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden"
    >
      {/* Print-Only Branded Header (Clinic Uploaded Logo + Theme Color or UpcharDesk Grayscale Fallback) */}
      <div className="hidden print:flex items-center justify-between gap-4 pb-4 mb-4 border-b-2" style={{ borderColor: branding?.primaryColor || '#0B2C66' }}>
        <div>
          <p className="text-lg font-bold text-slate-900">{branding?.clinicName || 'UpcharDesk'}</p>
          <p className="text-sm font-semibold text-slate-700">{title}</p>
          <p className="text-xs text-slate-500 font-mono-num">
            {totalFiltered} records · Printed {new Date().toISOString().slice(0, 16).replace('T', ' ')}
          </p>
        </div>
        {branding?.logoUrl ? (
          <img
            src={branding.logoUrl}
            alt={branding.clinicName || 'Clinic logo'}
            className="h-11 max-w-[180px] object-contain"
          />
        ) : (
          <UpcharDeskPrintLogo layout="horizontal" className="h-8 w-auto" />
        )}
      </div>

      {/* Top Title & Export Toolbar (hidden on print) */}
      <div className="no-print px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white truncate">{title}</h3>
          {subtitle && <p className="text-xs text-slate-500 dark:text-slate-400 truncate">{subtitle}</p>}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {headerRight}
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
            title="Export filtered rows to CSV (Excel & data migration compatible)"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            CSV
          </button>
          <button
            type="button"
            disabled={exportingPdf}
            onClick={handleExportPdf}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap disabled:opacity-50"
            title="Export filtered rows to branded A4 PDF"
          >
            <Download className="w-3.5 h-3.5" />
            {exportingPdf ? 'PDF...' : 'PDF'}
          </button>
          <button
            type="button"
            onClick={handlePrintTable}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
            title="Print table with clinic header"
          >
            <Printer className="w-3.5 h-3.5" />
            Print
          </button>
        </div>
      </div>

      {/* DataTables Controls Strip: Show [10/25/50/100/View All] entries + Instant Global Search */}
      <div className="no-print px-5 py-3 border-b border-slate-100 dark:border-slate-800/80 bg-slate-50/70 dark:bg-slate-950/40 flex flex-wrap items-center justify-between gap-3 text-xs">
        <label className="inline-flex items-center gap-2 text-slate-600 dark:text-slate-300">
          <span>Show</span>
          <select
            value={pageSize === 'all' ? 'all' : String(pageSize)}
            onChange={(e) => {
              const v = e.target.value;
              setPageSize(v === 'all' ? 'all' : Number(v));
              setPage(1);
            }}
            aria-label="Rows per page"
            className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-num text-slate-900 dark:text-white"
          >
            <option value="10">10</option>
            <option value="25">25</option>
            <option value="50">50</option>
            <option value="100">100</option>
            <option value="all">View All ({data.length})</option>
          </select>
          <span>entries</span>
        </label>

        <div className="relative flex-1 sm:flex-initial sm:w-72 min-w-[200px]">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder={searchPlaceholder}
            aria-label={`Search ${title}`}
            className="w-full pl-8 pr-7 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
          />
          {search && (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setPage(1);
              }}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-white"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Responsive Table */}
      <div className="overflow-x-auto">
        <table className={`w-full text-left border-collapse ${compact ? 'text-xs' : 'text-sm'}`}>
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 bg-slate-50/40 dark:bg-slate-950/30">
              {columns.map((col) => {
                const canSort = !col.isAction && col.sortable !== false;
                const isSorted = sortKey === col.key;
                return (
                  <th
                    key={col.key}
                    className={`${cellPad} font-semibold whitespace-nowrap ${col.align === 'right' ? 'text-right' : 'text-left'} ${col.isAction ? 'no-print' : ''}`}
                  >
                    {canSort ? (
                      <button
                        type="button"
                        onClick={() => toggleSort(col)}
                        className={`inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white transition-colors ${
                          col.align === 'right' ? 'flex-row-reverse' : ''
                        }`}
                      >
                        <span>{col.header}</span>
                        {isSorted ? (
                          sortDir === 'asc' ? (
                            <ArrowUp className="w-3.5 h-3.5 clinic-brand-text" />
                          ) : (
                            <ArrowDown className="w-3.5 h-3.5 clinic-brand-text" />
                          )
                        ) : (
                          <ArrowUpDown className="w-3 h-3 opacity-45" />
                        )}
                      </button>
                    ) : (
                      <span>{col.header}</span>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
            {visibleRows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="py-10 px-4 text-center text-sm text-slate-500 dark:text-slate-400">
                  {emptyMessage}
                </td>
              </tr>
            ) : (
              visibleRows.map((row, idx) => (
                <tr key={getRowKey(row, idx)} className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors">
                  {columns.map((col) => (
                    <td
                      key={col.key}
                      className={`${cellPad} ${col.align === 'right' ? 'text-right' : 'text-left'} ${col.isAction ? 'no-print' : ''} ${col.className || ''}`}
                    >
                      {col.render ? col.render(row) : getPlainValue(row, col) || '—'}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination Footer */}
      <div className="no-print px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-400">
        <p className="font-mono-num">
          Showing <strong>{startIdx}</strong> to <strong>{endIdx}</strong> of <strong>{totalFiltered}</strong> entries
          {search.trim() && data.length !== totalFiltered ? ` (filtered from ${data.length} total)` : ''}
        </p>

        {pageSize !== 'all' && totalPages > 1 && (
          <div className="inline-flex items-center gap-1">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage(1)}
              aria-label="First page"
              className="p-1.5 rounded-md border border-slate-300 dark:border-slate-700 disabled:opacity-40 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <ChevronsLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              aria-label="Previous page"
              className="p-1.5 rounded-md border border-slate-300 dark:border-slate-700 disabled:opacity-40 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <span className="px-2.5 font-mono-num text-slate-700 dark:text-slate-200">
              Page {safePage} / {totalPages}
            </span>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              aria-label="Next page"
              className="p-1.5 rounded-md border border-slate-300 dark:border-slate-700 disabled:opacity-40 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setPage(totalPages)}
              aria-label="Last page"
              className="p-1.5 rounded-md border border-slate-300 dark:border-slate-700 disabled:opacity-40 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <ChevronsRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
