import React, { useEffect, useState, useCallback } from 'react';
import { CheckCircle2, FileSpreadsheet, RefreshCw } from 'lucide-react';
import { PERMISSIONS } from '@pharmacy/shared';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';

export const UnitEodPage: React.FC = () => {
  const { locations, user, hasPermission } = useAuth();
  const units = locations.filter((l) => l.type === 'UNIT');
  const [unitId, setUnitId] = useState(
    units.find((u) => u.id === user?.activeLocationId)?.id || units[0]?.id || '',
  );
  const [businessDate, setBusinessDate] = useState(new Date().toISOString().slice(0, 10));
  const [summaries, setSummaries] = useState<any[]>([]);
  const [dailySupply, setDailySupply] = useState<any | null>(null);
  const [selectedSummary, setSelectedSummary] = useState<any | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const loadData = useCallback(async () => {
    setError('');
    try {
      const [eodRes, supRes] = await Promise.all([
        apiRequest<{ items: any[] }>(
          `/api/pos/eod-summaries${unitId ? `?unitId=${unitId}` : ''}`,
        ),
        unitId
          ? apiRequest<any>(
              `/api/pos/unit-daily-supply?unitId=${unitId}&businessDate=${businessDate}`,
            )
          : Promise.resolve(null),
      ]);
      setSummaries(eodRes.items);
      setDailySupply(supRes);
    } catch (err: any) {
      setError(err.message);
    }
  }, [unitId, businessDate]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleAcknowledge = async (id: string) => {
    setError('');
    try {
      await apiRequest(`/api/pos/eod-summaries/${id}/acknowledge`, { method: 'POST' });
      setSuccess('End-of-Day summary acknowledged by Unit Head.');
      await loadData();
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <div>
      <h1>Dispensary End-of-Day Summaries & Unit Daily Supply</h1>
      <p className="secondary-text">
        Automated sales, cash, and stock summaries sent by dispensaries to their parent unit, paired
        with the unit's daily stock supply totals and amounts.
      </p>

      {error && <div className="alert alert-error">{error}</div>}
      {success && (
        <div className="alert alert-success">
          <CheckCircle2 size={20} /> {success}
        </div>
      )}

      <div className="panel">
        <div className="form-grid" style={{ alignItems: 'end' }}>
          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="eod-unit">Pharmacy Unit</label>
            <select id="eod-unit" className="select" value={unitId} onChange={(e) => setUnitId(e.target.value)}>
              {units.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name} ({u.code})
                </option>
              ))}
            </select>
          </div>
          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="eod-date">Supply Date</label>
            <input
              id="eod-date"
              type="date"
              className="input"
              value={businessDate}
              onChange={(e) => setBusinessDate(e.target.value)}
            />
          </div>
          <div>
            <button type="button" className="btn" onClick={loadData}>
              <RefreshCw size={18} /> Refresh
            </button>
          </div>
        </div>
      </div>

      {dailySupply && (
        <section className="panel">
          <div className="panel-header">
            <h2 style={{ margin: 0 }}>
              <FileSpreadsheet size={22} /> Unit's Daily Stock Supply to Dispensaries ({dailySupply.businessDate})
            </h2>
            <span className="badge badge-primary">
              Total Qty: {Number(dailySupply.totalQtyBase)} · Selling Value: ₦{dailySupply.totalSellingAmount} · Cost: ₦{dailySupply.totalCostAmount}
            </span>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Issue No</th>
                  <th>Dispensary</th>
                  <th>Medication & Batch</th>
                  <th className="tabular-num">Qty</th>
                  <th className="tabular-num">Cost Amount</th>
                  <th className="tabular-num">Selling Amount</th>
                </tr>
              </thead>
              <tbody>
                {dailySupply.lines.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="secondary-text">
                      No stock supplied from this unit to dispensaries on {dailySupply.businessDate}.
                    </td>
                  </tr>
                ) : (
                  dailySupply.lines.map((l: any, idx: number) => (
                    <tr key={idx}>
                      <td><code>{l.issue_number}</code></td>
                      <td><strong>{l.dispensary_name}</strong></td>
                      <td>{l.brand_name} ({l.lot_number})</td>
                      <td className="tabular-num"><strong>{Number(l.qty_base)}</strong></td>
                      <td className="tabular-num">₦{l.costAmount}</td>
                      <td className="tabular-num"><strong>₦{l.sellingAmount}</strong></td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="panel">
        <h2>Dispensary End-of-Day Summaries Received</h2>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Summary No</th>
                <th>Dispensary & Date</th>
                <th className="tabular-num">Net Sales</th>
                <th className="tabular-num">Cash / Variance</th>
                <th className="tabular-num">Unit Supply</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {summaries.length === 0 ? (
                <tr>
                  <td colSpan={6} className="secondary-text">
                    No dispensary End-of-Day summaries received yet. Summaries transmit automatically
                    when cashiers close their shift.
                  </td>
                </tr>
              ) : (
                summaries.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <code>{s.summary_number}</code>
                      <div className="secondary-text">{s.trigger_source}</div>
                    </td>
                    <td>
                      <strong>{s.dispensary_name}</strong>
                      <div className="secondary-text">{String(s.business_date).slice(0, 10)}</div>
                    </td>
                    <td className="tabular-num">
                      <strong>₦{Number(s.net_sales).toFixed(2)}</strong>
                      <div className="secondary-text">{s.sales_count} sale(s)</div>
                    </td>
                    <td className="tabular-num">
                      ₦{Number(s.cash_collected).toFixed(2)}
                      <div className="secondary-text">
                        Var: ₦{s.cash_variance !== null ? Number(s.cash_variance).toFixed(2) : '0.00'}
                      </div>
                    </td>
                    <td className="tabular-num">
                      <strong>{Number(s.unit_supply_qty_base)}</strong> units
                      <div className="secondary-text">₦{Number(s.unit_supply_selling_value).toFixed(2)}</div>
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button type="button" className="btn btn-sm" onClick={() => setSelectedSummary(s)}>
                          Details
                        </button>
                        {!s.acknowledged_at && hasPermission(PERMISSIONS.POS_SHIFT_RECONCILE) && (
                          <button type="button" className="btn btn-sm btn-primary" onClick={() => handleAcknowledge(s.id)}>
                            Acknowledge
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {selectedSummary && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-box" style={{ maxWidth: 820 }}>
            <h2>EOD Detail: {selectedSummary.summary_number}</h2>
            <p className="secondary-text">
              {selectedSummary.dispensary_name} → {selectedSummary.unit_name} ({String(selectedSummary.business_date).slice(0, 10)})
            </p>
            <div className="kpi-grid">
              <div className="kpi-box">
                <div className="kpi-label">Net Sales</div>
                <div className="kpi-value">₦{Number(selectedSummary.net_sales).toFixed(2)}</div>
              </div>
              <div className="kpi-box">
                <div className="kpi-label">Cash Collected</div>
                <div className="kpi-value">₦{Number(selectedSummary.cash_collected).toFixed(2)}</div>
              </div>
              <div className="kpi-box">
                <div className="kpi-label">Closing Stock Value</div>
                <div className="kpi-value">₦{Number(selectedSummary.closing_stock_selling_value).toFixed(2)}</div>
              </div>
              <div className="kpi-box">
                <div className="kpi-label">Unit Supply Today</div>
                <div className="kpi-value">₦{Number(selectedSummary.unit_supply_selling_value).toFixed(2)}</div>
              </div>
            </div>
            <h3>Closing Stock at Dispensary</h3>
            <div className="table-wrap" style={{ marginBottom: 16 }}>
              <table className="data-table">
                <thead><tr><th>Medication</th><th className="tabular-num">Closing Qty</th><th className="tabular-num">Selling Value</th></tr></thead>
                <tbody>
                  {(selectedSummary.stock_snapshot || []).map((st: any, i: number) => (
                    <tr key={i}>
                      <td>{st.brandName} ({st.sku})</td>
                      <td className="tabular-num">{Number(st.closingQtyBase)} {st.baseUnit}</td>
                      <td className="tabular-num">₦{st.closingSellingValue}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="modal-actions">
              <button type="button" className="btn btn-primary" onClick={() => setSelectedSummary(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
