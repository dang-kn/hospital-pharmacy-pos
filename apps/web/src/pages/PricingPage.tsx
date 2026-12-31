import React, { useEffect, useState, useCallback } from 'react';
import { Tag, CheckCircle2, AlertTriangle } from 'lucide-react';
import { PERMISSIONS } from '@pharmacy/shared';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';

export const PricingPage: React.FC = () => {
  const { locations, hasPermission } = useAuth();
  const units = locations.filter((l) => l.type === 'UNIT');

  const [selectedUnitId, setSelectedUnitId] = useState(units[0]?.id || '');
  const [statusFilter, setStatusFilter] = useState('');
  const [prices, setPrices] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Form
  const [prodId, setProdId] = useState('');
  const [unitPrice, setUnitPrice] = useState('35.00');
  const [reason, setReason] = useState('');

  const canSet = hasPermission(PERMISSIONS.PRICING_SET_UNIT);
  const canApprove = hasPermission(PERMISSIONS.PRICING_APPROVE);

  const loadAll = useCallback(async () => {
    setError('');
    try {
      const qs = new URLSearchParams();
      if (selectedUnitId) qs.set('unitId', selectedUnitId);
      if (statusFilter) qs.set('status', statusFilter);
      const [prRes, prodRes] = await Promise.all([
        apiRequest<{ items: any[] }>(`/api/pricing/unit-prices?${qs.toString()}`),
        apiRequest<{ items: any[] }>('/api/catalogue/products'),
      ]);
      setPrices(prRes.items);
      setProducts(prodRes.items);
      if (!prodId && prodRes.items[0]) setProdId(prodRes.items[0].id);
      if (!selectedUnitId && units[0]) setSelectedUnitId(units[0].id);
    } catch (err: any) {
      setError(err.message);
    }
  }, [selectedUnitId, statusFilter, prodId, units.length]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handlePropose = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      const created = await apiRequest<any>('/api/pricing/unit-prices', {
        method: 'POST',
        body: { unitId: selectedUnitId, productId: prodId, unitPrice, reason },
      });
      setSuccess(
        `Price version v${created.version_number} saved with status ${created.status}${created.below_cost_warning ? ' (WARNING: below reference cost)' : ''}.`,
      );
      setReason('');
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleDecision = async (id: string, reject: boolean) => {
    setError('');
    try {
      await apiRequest(`/api/pricing/unit-prices/${id}/approve`, {
        method: 'POST',
        body: { reject, reason: reject ? 'Rejected by Chief Pharmacist' : 'Approved' },
      });
      setSuccess(reject ? 'Price proposal rejected.' : 'Unit price approved and now active for dispensaries.');
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <div>
      <h1>Unit Dispensary Price Lists</h1>
      <p className="secondary-text">
        Units set the authoritative patient selling price for their dispensaries. Dispensary staff
        cannot override unit prices; past sales permanently preserve their historical price version.
      </p>

      {error && <div className="alert alert-error">{error}</div>}
      {success && (
        <div className="alert alert-success">
          <CheckCircle2 size={20} /> {success}
        </div>
      )}

      {canSet && units.length > 0 && products.length > 0 && (
        <section className="panel">
          <h2>Set / Propose Unit Selling Price</h2>
          <form onSubmit={handlePropose}>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="pr-unit">Pharmacy Unit</label>
                <select id="pr-unit" className="select" value={selectedUnitId} onChange={(e) => setSelectedUnitId(e.target.value)} required>
                  {units.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.code})</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="pr-prod">Product</label>
                <select id="pr-prod" className="select" value={prodId} onChange={(e) => setProdId(e.target.value)} required>
                  {products.map((p) => <option key={p.id} value={p.id}>{p.brand_name} {p.strength} ({p.base_unit})</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="pr-val">Selling Price per Base Unit (₦)</label>
                <input id="pr-val" type="number" step="0.01" min="0" className="input" value={unitPrice} onChange={(e) => setUnitPrice(e.target.value)} required />
              </div>
              <div className="field">
                <label htmlFor="pr-reason">Reason for Price Change</label>
                <input id="pr-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Updated Q1 supplier cost" required />
              </div>
            </div>
            <button type="submit" className="btn btn-primary">
              <Tag size={20} /> Submit Price Version
            </button>
          </form>
        </section>
      )}

      <div className="panel">
        <div className="form-grid">
          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="flt-status">Filter by Status</label>
            <select id="flt-status" className="select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="">All Versions</option>
              <option value="ACTIVE">ACTIVE</option>
              <option value="PENDING_APPROVAL">PENDING_APPROVAL</option>
              <option value="SUPERSEDED">SUPERSEDED</option>
            </select>
          </div>
        </div>
      </div>

      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Unit</th>
              <th>Product</th>
              <th className="tabular-num">Unit Price</th>
              <th className="tabular-num">Ref Cost</th>
              <th>Version & Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {prices.map((pv) => (
              <tr key={pv.id}>
                <td><strong>{pv.unit_name}</strong></td>
                <td>
                  <strong>{pv.brand_name} {pv.strength}</strong>
                  <div className="secondary-text">{pv.reason}</div>
                </td>
                <td className="tabular-num"><strong>₦{Number(pv.unit_price).toFixed(2)}</strong></td>
                <td className="tabular-num">
                  ₦{Number(pv.reference_cost).toFixed(2)}
                  {pv.below_cost_warning && (
                    <span className="badge badge-danger" style={{ marginLeft: 6 }}>
                      <AlertTriangle size={14} /> Below Cost
                    </span>
                  )}
                </td>
                <td>
                  <span
                    className={`badge ${
                      pv.status === 'ACTIVE'
                        ? 'badge-success'
                        : pv.status === 'PENDING_APPROVAL'
                          ? 'badge-warning'
                          : ''
                    }`}
                  >
                    v{pv.version_number} · {pv.status}
                  </span>
                </td>
                <td>
                  {pv.status === 'PENDING_APPROVAL' && canApprove && (
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button type="button" className="btn btn-sm" onClick={() => handleDecision(pv.id, false)}>
                        Approve
                      </button>
                      <button type="button" className="btn btn-sm btn-danger" onClick={() => handleDecision(pv.id, true)}>
                        Reject
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
