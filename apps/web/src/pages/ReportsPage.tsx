import React, { useEffect, useState, useCallback } from 'react';
import { FileDown, FileSpreadsheet, RefreshCw } from 'lucide-react';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';

const REPORT_TYPES = [
  { key: 'daily-sales', label: 'Daily Sales Report' },
  { key: 'departmental-sales', label: 'Departmental Sales Summary' },
  { key: 'cashier-reconciliation', label: 'Cashier Shift Reconciliation' },
  { key: 'payment-reconciliation', label: 'Payment Reconciliation by Method' },
  { key: 'dispensary-accountability', label: 'Dispensary Accountability Report' },
  { key: 'eod-summaries', label: 'Dispensary EOD & Unit Daily Supply' },
  { key: 'stock-balances', label: 'Stock Balances by Location' },
  { key: 'valuation', label: 'Inventory Valuation (Cost)' },
  { key: 'movement', label: 'Inventory Movement Ledger' },
  { key: 'department-consumption', label: 'Departmental Medicine Consumption' },
  { key: 'expiry', label: 'Expiry & Near-Expiry Exposure' },
  { key: 'variance', label: 'Stocktake Variance Report' },
  { key: 'procurement', label: 'Procurement & Purchase Orders' },
  { key: 'supplier-liabilities', label: 'Supplier Liabilities & 3-Way Match' },
  { key: 'returns', label: 'Returns & Refunds Report' },
  { key: 'controlled-drugs', label: 'Controlled Drug (DDA) Register' },
  { key: 'patient-dispensing', label: 'Patient Dispensing Register' },
  { key: 'internal-invoices', label: 'Internal Transfer Invoice Register' },
  { key: 'unit-reconciliation', label: 'Unit-to-Unit Reconciliation Register' },
  { key: 'monthly-stock', label: 'Monthly Stock Report' },
  { key: 'management-summary', label: 'Management Executive Summary' },
];

export const ReportsPage: React.FC = () => {
  const { locations } = useAuth();
  const [reportType, setReportType] = useState('daily-sales');
  const [locationId, setLocationId] = useState('');
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [periodKey, setPeriodKey] = useState(new Date().toISOString().slice(0, 7));
  const [report, setReport] = useState<any | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const buildQs = useCallback(() => {
    const qs = new URLSearchParams();
    if (locationId) qs.set('locationId', locationId);
    if (date) qs.set('date', date);
    if (periodKey) qs.set('periodKey', periodKey);
    return qs.toString();
  }, [locationId, date, periodKey]);

  const loadReport = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await apiRequest<any>(`/api/reports/library/${reportType}?${buildQs()}`);
      setReport(data);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [reportType, buildQs]);

  useEffect(() => {
    loadReport();
  }, [loadReport]);

  const exportUrl = (fmt: 'pdf' | 'xlsx') =>
    `/api/reports/library/${reportType}/export?format=${fmt}&${buildQs()}`;

  return (
    <div>
      <h1>Report Library & Exports</h1>
      <p className="secondary-text">
        Consolidated and location-scoped pharmacy reports with matching server-side PDF and Excel
        exports.
      </p>

      {error && <div className="alert alert-error">{error}</div>}

      <div className="panel">
        <div className="form-grid" style={{ alignItems: 'end' }}>
          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="rpt-type">Report</label>
            <select id="rpt-type" className="select" value={reportType} onChange={(e) => setReportType(e.target.value)}>
              {REPORT_TYPES.map((r) => (
                <option key={r.key} value={r.key}>{r.label}</option>
              ))}
            </select>
          </div>
          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="rpt-loc">Location Scope</label>
            <select id="rpt-loc" className="select" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
              <option value="">All Locations (Consolidated)</option>
              {locations.filter((l) => l.type !== 'HOSPITAL').map((l) => (
                <option key={l.id} value={l.id}>{l.name} ({l.type})</option>
              ))}
            </select>
          </div>
          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="rpt-date">Date / Month</label>
            <input
              id="rpt-date"
              type={reportType === 'monthly-stock' ? 'month' : 'date'}
              className="input"
              value={reportType === 'monthly-stock' ? periodKey : date}
              onChange={(e) =>
                reportType === 'monthly-stock'
                  ? setPeriodKey(e.target.value)
                  : setDate(e.target.value)
              }
            />
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn" onClick={loadReport}>
              <RefreshCw size={18} /> Preview
            </button>
            <a href={exportUrl('pdf')} className="btn btn-primary" style={{ textDecoration: 'none' }}>
              <FileDown size={18} /> PDF
            </a>
            <a href={exportUrl('xlsx')} className="btn" style={{ textDecoration: 'none' }}>
              <FileSpreadsheet size={18} /> Excel
            </a>
          </div>
        </div>
      </div>

      {loading ? (
        <div className="panel">Generating report...</div>
      ) : report ? (
        <section className="panel">
          <div className="panel-header">
            <h2 style={{ margin: 0 }}>{report.title}</h2>
            <span className="badge badge-primary">Totals: {JSON.stringify(report.totals)}</span>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  {(report.columns || []).map((c: any) => (
                    <th key={c.key} className={c.align === 'right' ? 'tabular-num' : ''}>{c.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {report.rows.length === 0 ? (
                  <tr>
                    <td colSpan={report.columns.length} className="secondary-text">
                      No records match the selected filters.
                    </td>
                  </tr>
                ) : (
                  report.rows.map((r: any, i: number) => (
                    <tr key={i}>
                      {report.columns.map((c: any) => (
                        <td key={c.key} className={c.align === 'right' ? 'tabular-num' : ''}>
                          {String(r[c.key] ?? '—')}
                        </td>
                      ))}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
};
