import React, { useEffect, useState, useCallback } from 'react';
import { CheckCircle2, AlertTriangle, Upload, ShieldCheck, RefreshCw } from 'lucide-react';
import { PERMISSIONS } from '@pharmacy/shared';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';

interface StockRow {
  id: string;
  location_name: string;
  location_code: string;
  sku: string;
  brand_name: string;
  strength: string;
  base_unit: string;
  lot_number: string;
  expiry_date: string | null;
  batch_status: string;
  state: string;
  quantity_base: string;
  avg_unit_cost: string;
  total_cost_value: string;
}

interface MovementRow {
  seq: number | string;
  id: string;
  posted_at: string;
  movement_type: string;
  reference_number: string;
  brand_name: string;
  lot_number: string;
  from_location_code: string;
  from_state: string;
  to_location_code: string;
  to_state: string;
  quantity_base: string;
  before_from_balance: string;
  after_from_balance: string;
  before_to_balance: string;
  after_to_balance: string;
  actor_username: string;
}

interface SimpleProduct {
  id: string;
  sku: string;
  brand_name: string;
  strength: string;
  base_unit: string;
  packs: Array<{ id: string; pack_name: string; units_per_pack: string; is_active: boolean }>;
}

export const InventoryPage: React.FC = () => {
  const { locations, user, hasPermission } = useAuth();
  const [tab, setTab] = useState<'BALANCES' | 'LEDGER' | 'OPENING' | 'INTEGRITY'>('BALANCES');
  const [filterLocId, setFilterLocId] = useState<string>(user?.activeLocationId || '');
  const [balances, setBalances] = useState<StockRow[]>([]);
  const [movements, setMovements] = useState<MovementRow[]>([]);
  const [valuation, setValuation] = useState<{ valuationMethod: string; totalCostValue: string } | null>(null);
  const [products, setProducts] = useState<SimpleProduct[]>([]);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Opening import form
  const [impLocId, setImpLocId] = useState(user?.activeLocationId || '');
  const [impProductId, setImpProductId] = useState('');
  const [impPackId, setImpPackId] = useState('');
  const [impLot, setImpLot] = useState('');
  const [impExpiry, setImpExpiry] = useState('2028-12-31');
  const [impQty, setImpQty] = useState('10');
  const [impUnitCost, setImpUnitCost] = useState('25.00');
  const [impNotes, setImpNotes] = useState('Initial physical opening stock count');

  // Integrity check result
  const [verifyRes, setVerifyRes] = useState<{
    matches: boolean;
    discrepancyCount: number;
    totalBalancesChecked: number;
    rebuilt: boolean;
  } | null>(null);

  const canImport = hasPermission(PERMISSIONS.INVENTORY_OPENING_IMPORT);
  const canVerify = hasPermission(PERMISSIONS.INVENTORY_REBUILD_VERIFY);

  const loadInventory = useCallback(async () => {
    setError('');
    try {
      const qs = filterLocId ? `?locationId=${filterLocId}` : '';
      const [valRes, mvRes, prodRes] = await Promise.all([
        apiRequest<{ valuationMethod: string; totalCostValue: string; items: StockRow[] }>(
          `/api/inventory/valuation${qs}`,
        ),
        apiRequest<{ items: MovementRow[] }>(`/api/inventory/movements${qs}`),
        apiRequest<{ items: SimpleProduct[] }>('/api/catalogue/products'),
      ]);
      setBalances(valRes.items);
      setValuation({ valuationMethod: valRes.valuationMethod, totalCostValue: valRes.totalCostValue });
      setMovements(mvRes.items);
      setProducts(prodRes.items);
      if (!impProductId && prodRes.items[0]) setImpProductId(prodRes.items[0].id);
    } catch (err: any) {
      setError(err.message);
    }
  }, [filterLocId, impProductId]);

  useEffect(() => {
    loadInventory();
  }, [loadInventory]);

  const handleOpeningImport = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      const res = await apiRequest<{ documentNumber: string; totalValue: string }>(
        '/api/inventory/opening-import',
        {
          method: 'POST',
          body: {
            locationId: impLocId,
            notes: impNotes,
            lines: [
              {
                productId: impProductId,
                lotNumber: impLot,
                expiryDate: impExpiry || null,
                quantity: impQty,
                packId: impPackId || null,
                unitCostBase: impUnitCost,
              },
            ],
          },
        },
      );
      setSuccess(`Posted Opening Stock Import ${res.documentNumber} (Value: ${res.totalValue}).`);
      setImpLot('');
      await loadInventory();
      setTab('BALANCES');
    } catch (err: any) {
      setError(err.message);
    }
  };

  const runIntegrityVerify = async (rebuild: boolean) => {
    setError('');
    try {
      const res = await apiRequest<{
        matches: boolean;
        discrepancyCount: number;
        totalBalancesChecked: number;
        rebuilt: boolean;
      }>(rebuild ? '/api/inventory/rebuild-balances' : '/api/inventory/verify-ledger', {
        method: rebuild ? 'POST' : 'GET',
      });
      setVerifyRes(res);
      if (rebuild) await loadInventory();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const selectedProduct = products.find((p) => p.id === impProductId);

  return (
    <div>
      <h1>Inventory Ledger & Stock Balances</h1>
      <p className="secondary-text">
        Every balance is strictly derived from immutable batch-level ledger movements.
      </p>

      {error && <div className="alert alert-error">{error}</div>}
      {success && (
        <div className="alert alert-success">
          <CheckCircle2 size={20} /> {success}
        </div>
      )}

      <div className="kpi-grid">
        <div className="kpi-box">
          <div className="kpi-label">Stock Valuation (Cost)</div>
          <div className="kpi-value">₦{valuation?.totalCostValue ?? '0.00'}</div>
          <div className="secondary-text">Method: {valuation?.valuationMethod || '—'}</div>
        </div>
        <div className="kpi-box">
          <div className="kpi-label">Active Stock Lines</div>
          <div className="kpi-value">{balances.length}</div>
          <div className="secondary-text">Location × Batch × State</div>
        </div>
        <div className="kpi-box">
          <div className="kpi-label">Recent Ledger Movements</div>
          <div className="kpi-value">{movements.length}</div>
          <div className="secondary-text">Append-only audit trail</div>
        </div>
      </div>

      <div className="panel">
        <div className="form-grid" style={{ alignItems: 'end' }}>
          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="inv-loc">Filter by Location</label>
            <select
              id="inv-loc"
              className="select"
              value={filterLocId}
              onChange={(e) => setFilterLocId(e.target.value)}
            >
              <option value="">All Hospital Locations</option>
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name} ({l.type})
                </option>
              ))}
            </select>
          </div>
          <div>
            <button type="button" className="btn" onClick={loadInventory}>
              <RefreshCw size={18} /> Refresh Ledger
            </button>
          </div>
        </div>
      </div>

      <div className="tabs">
        <button
          type="button"
          className={`tab-btn${tab === 'BALANCES' ? ' active' : ''}`}
          onClick={() => setTab('BALANCES')}
        >
          Stock on Hand ({balances.length})
        </button>
        <button
          type="button"
          className={`tab-btn${tab === 'LEDGER' ? ' active' : ''}`}
          onClick={() => setTab('LEDGER')}
        >
          Movement Ledger ({movements.length})
        </button>
        {canImport && (
          <button
            type="button"
            className={`tab-btn${tab === 'OPENING' ? ' active' : ''}`}
            onClick={() => setTab('OPENING')}
          >
            Opening Stock Import
          </button>
        )}
        {canVerify && (
          <button
            type="button"
            className={`tab-btn${tab === 'INTEGRITY' ? ' active' : ''}`}
            onClick={() => setTab('INTEGRITY')}
          >
            Ledger Rebuild & Audit
          </button>
        )}
      </div>

      {tab === 'BALANCES' && (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Location</th>
                <th>Medicine</th>
                <th>Batch & Expiry</th>
                <th>State</th>
                <th className="tabular-num">Qty (Base)</th>
                <th className="tabular-num">Unit Cost</th>
                <th className="tabular-num">Value</th>
              </tr>
            </thead>
            <tbody>
              {balances.length === 0 ? (
                <tr>
                  <td colSpan={7} className="secondary-text">
                    No stock balances recorded for this filter. Use Opening Stock Import or
                    Procurement GRN to receive stock.
                  </td>
                </tr>
              ) : (
                balances.map((b) => (
                  <tr key={b.id}>
                    <td>
                      <strong>{b.location_name}</strong>
                    </td>
                    <td>
                      <strong>
                        {b.brand_name} {b.strength}
                      </strong>
                      <div className="secondary-text">{b.sku}</div>
                    </td>
                    <td>
                      <code>{b.lot_number}</code>
                      <div className="secondary-text">
                        Exp: {b.expiry_date ? String(b.expiry_date).slice(0, 10) : 'N/A'}
                      </div>
                    </td>
                    <td>
                      <span
                        className={`badge ${
                          b.state === 'AVAILABLE'
                            ? 'badge-success'
                            : b.state === 'RESERVED' || b.state === 'IN_TRANSIT'
                              ? 'badge-warning'
                              : 'badge-danger'
                        }`}
                      >
                        {b.state}
                      </span>
                    </td>
                    <td className="tabular-num">
                      <strong>{Number(b.quantity_base)}</strong> {b.base_unit}
                    </td>
                    <td className="tabular-num">₦{Number(b.avg_unit_cost).toFixed(2)}</td>
                    <td className="tabular-num">
                      <strong>₦{Number(b.total_cost_value).toFixed(2)}</strong>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'LEDGER' && (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Seq</th>
                <th>When</th>
                <th>Type & Ref</th>
                <th>Medicine & Batch</th>
                <th>Route</th>
                <th className="tabular-num">Qty Base</th>
                <th>Actor</th>
              </tr>
            </thead>
            <tbody>
              {movements.map((m) => (
                <tr key={m.id}>
                  <td className="tabular-num">#{m.seq}</td>
                  <td>{new Date(m.posted_at).toLocaleString()}</td>
                  <td>
                    <code>{m.movement_type}</code>
                    <div className="secondary-text">{m.reference_number}</div>
                  </td>
                  <td>
                    <strong>{m.brand_name}</strong>
                    <div className="secondary-text">Lot: {m.lot_number}</div>
                  </td>
                  <td>
                    {m.from_location_code} ({m.from_state}) → {m.to_location_code} ({m.to_state})
                  </td>
                  <td className="tabular-num">
                    <strong>{Number(m.quantity_base)}</strong>
                  </td>
                  <td>{m.actor_username}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'OPENING' && canImport && (
        <section className="panel">
          <h2>Post Opening Stock Balance to Ledger</h2>
          <form onSubmit={handleOpeningImport}>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="imp-loc">Target Location</label>
                <select
                  id="imp-loc"
                  className="select"
                  value={impLocId}
                  onChange={(e) => setImpLocId(e.target.value)}
                  required
                >
                  <option value="">Select location...</option>
                  {locations
                    .filter((l) => l.type !== 'HOSPITAL')
                    .map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name} ({l.type})
                      </option>
                    ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="imp-prod">Product</label>
                <select
                  id="imp-prod"
                  className="select"
                  value={impProductId}
                  onChange={(e) => {
                    setImpProductId(e.target.value);
                    setImpPackId('');
                  }}
                  required
                >
                  <option value="">Select product...</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.brand_name} {p.strength} ({p.sku})
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="imp-pack">Unit / Pack Conversion</label>
                <select
                  id="imp-pack"
                  className="select"
                  value={impPackId}
                  onChange={(e) => setImpPackId(e.target.value)}
                >
                  <option value="">Base Unit ({selectedProduct?.base_unit || 'Unit'})</option>
                  {(selectedProduct?.packs || [])
                    .filter((pk) => pk.is_active)
                    .map((pk) => (
                      <option key={pk.id} value={pk.id}>
                        {pk.pack_name} (×{Number(pk.units_per_pack)} {selectedProduct?.base_unit})
                      </option>
                    ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="imp-lot">Batch / Lot Number</label>
                <input
                  id="imp-lot"
                  className="input"
                  value={impLot}
                  onChange={(e) => setImpLot(e.target.value)}
                  placeholder="e.g. LOT-2026-001"
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="imp-exp">Expiry Date</label>
                <input
                  id="imp-exp"
                  type="date"
                  className="input"
                  value={impExpiry}
                  onChange={(e) => setImpExpiry(e.target.value)}
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="imp-qty">Quantity</label>
                <input
                  id="imp-qty"
                  type="number"
                  min="1"
                  className="input"
                  value={impQty}
                  onChange={(e) => setImpQty(e.target.value)}
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="imp-cost">Unit Cost (per Base Unit, ₦)</label>
                <input
                  id="imp-cost"
                  type="number"
                  step="0.01"
                  min="0"
                  className="input"
                  value={impUnitCost}
                  onChange={(e) => setImpUnitCost(e.target.value)}
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="imp-notes">Import Notes</label>
                <input
                  id="imp-notes"
                  className="input"
                  value={impNotes}
                  onChange={(e) => setImpNotes(e.target.value)}
                />
              </div>
            </div>
            <button type="submit" className="btn btn-primary">
              <Upload size={20} /> Post Opening Stock to Ledger
            </button>
          </form>
        </section>
      )}

      {tab === 'INTEGRITY' && canVerify && (
        <section className="panel">
          <h2>Ledger-to-Balance Mathematical Integrity Verification</h2>
          <p className="secondary-text">
            Recomputes every location, batch, and state balance directly from immutable{' '}
            <code>stock_movement</code> rows and compares with <code>stock_balance</code>.
          </p>
          <div style={{ display: 'flex', gap: 12, marginBottom: 16 }}>
            <button type="button" className="btn btn-primary" onClick={() => runIntegrityVerify(false)}>
              <ShieldCheck size={20} /> Verify Balances Against Ledger
            </button>
            <button type="button" className="btn" onClick={() => runIntegrityVerify(true)}>
              Rebuild Balances from Ledger
            </button>
          </div>
          {verifyRes && (
            <div className={`alert ${verifyRes.matches ? 'alert-success' : 'alert-error'}`}>
              {verifyRes.matches ? <CheckCircle2 size={22} /> : <AlertTriangle size={22} />}
              <span>
                Checked {verifyRes.totalBalancesChecked} balance entries:{' '}
                {verifyRes.matches
                  ? '100% exact match with immutable stock ledger.'
                  : `${verifyRes.discrepancyCount} discrepancy(ies) found.`}
                {verifyRes.rebuilt ? ' Balances rebuilt cleanly from ledger.' : ''}
              </span>
            </div>
          )}
        </section>
      )}
    </div>
  );
};
