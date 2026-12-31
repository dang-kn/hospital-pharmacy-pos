import React, { useEffect, useState, useCallback } from 'react';
import { ClipboardList, Printer, CheckCircle2, Send, FileText } from 'lucide-react';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';

export const OrdersPage: React.FC = () => {
  const { locations, user } = useAuth();
  const [tab, setTab] = useState<'ORDERS' | 'INVOICES'>('ORDERS');
  const [orders, setOrders] = useState<any[]>([]);
  const [invoices, setInvoices] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Create requisition form
  const [orderKind, setOrderKind] = useState('UNIT_TO_STORE');
  const [reqLocId, setReqLocId] = useState(user?.activeLocationId || '');
  const [supLocId, setSupLocId] = useState('');
  const [prodId, setProdId] = useState('');
  const [qty, setQty] = useState('20');
  const [priority, setPriority] = useState<'ROUTINE' | 'EMERGENCY'>('ROUTINE');

  // Thermal slip / Invoice preview modal
  const [slipPreview, setSlipPreview] = useState<{ title: string; text: string; isDuplicate: boolean } | null>(null);

  const loadAll = useCallback(async () => {
    setError('');
    try {
      const [oRes, iRes, pRes] = await Promise.all([
        apiRequest<{ items: any[] }>('/api/orders/requisitions'),
        apiRequest<{ items: any[] }>('/api/orders/internal-invoices'),
        apiRequest<{ items: any[] }>('/api/catalogue/products'),
      ]);
      setOrders(oRes.items);
      setInvoices(iRes.items);
      setProducts(pRes.items);
      if (!prodId && pRes.items[0]) setProdId(pRes.items[0].id);
      if (!supLocId) {
        const ms = locations.find((l) => l.type === 'MAIN_STORE');
        if (ms) setSupLocId(ms.id);
      }
    } catch (err: any) {
      setError(err.message);
    }
  }, [locations, prodId, supLocId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleCreateOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      const created = await apiRequest<any>('/api/orders/requisitions', {
        method: 'POST',
        body: {
          orderKind,
          requestingLocationId: reqLocId,
          supplyingLocationId: supLocId,
          priority,
          submitNow: true,
          lines: [{ productId: prodId, quantity: qty }],
        },
      });
      setSuccess(`Submitted order ${created.document_number}.`);
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleApprove = async (id: string) => {
    setError('');
    try {
      await apiRequest(`/api/orders/requisitions/${id}/approve`, { method: 'POST', body: {} });
      setSuccess('Order approved.');
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleIssue = async (id: string) => {
    setError('');
    try {
      const iss = await apiRequest<any>(`/api/orders/requisitions/${id}/issue`, { method: 'POST', body: {} });
      setSuccess(`Issued stock via ${iss.document_number} (in transit pending receipt confirmation).`);
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handlePrintSlip = async (id: string) => {
    setError('');
    try {
      const res = await apiRequest<{ plainText: string; documentNumber: string; isDuplicate: boolean }>(
        `/api/print/order-slip/${id}`,
      );
      setSlipPreview({
        title: `Thermal Order Slip — ${res.documentNumber}`,
        text: res.plainText,
        isDuplicate: res.isDuplicate,
      });
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handlePrintInvoice = async (id: string) => {
    setError('');
    try {
      const res = await apiRequest<{ html: string }>(`/api/print/internal-invoice/${id}`);
      const w = window.open('', '_blank', 'width=900,height=700');
      if (w) {
        w.document.write(res.html);
        w.document.close();
      }
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <div>
      <h1>Departmental Requisitions, Transfers & Internal Invoices</h1>
      <p className="secondary-text">
        Unified order workflow: Unit → Main Store, Dispensary → Unit, Ward orders, and Unit-to-Unit
        transfers with FEFO picking and in-transit confirmation.
      </p>

      {error && <div className="alert alert-error">{error}</div>}
      {success && (
        <div className="alert alert-success">
          <CheckCircle2 size={20} /> {success}
        </div>
      )}

      <div className="tabs">
        <button type="button" className={`tab-btn${tab === 'ORDERS' ? ' active' : ''}`} onClick={() => setTab('ORDERS')}>
          Requisitions & Transfers ({orders.length})
        </button>
        <button type="button" className={`tab-btn${tab === 'INVOICES' ? ' active' : ''}`} onClick={() => setTab('INVOICES')}>
          Internal Invoices ({invoices.length})
        </button>
      </div>

      {tab === 'ORDERS' && (
        <>
          {products.length > 0 && (
            <section className="panel">
              <h2>New Requisition or Unit Transfer</h2>
              <form onSubmit={handleCreateOrder}>
                <div className="form-grid">
                  <div className="field">
                    <label htmlFor="o-kind">Order Type</label>
                    <select id="o-kind" className="select" value={orderKind} onChange={(e) => setOrderKind(e.target.value)}>
                      <option value="UNIT_TO_STORE">Unit → Main Store Requisition</option>
                      <option value="DISPENSARY_TO_UNIT">Dispensary → Parent Unit</option>
                      <option value="DISPENSARY_TO_STORE">Dispensary → Main Store (if enabled)</option>
                      <option value="UNIT_TRANSFER_REQUEST">Unit-to-Unit Transfer Request</option>
                      <option value="WARD_TO_UNIT">Ward Stock Requisition</option>
                      <option value="EMERGENCY">Emergency Requisition</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="o-req">Requesting Location</label>
                    <select id="o-req" className="select" value={reqLocId} onChange={(e) => setReqLocId(e.target.value)} required>
                      <option value="">Select...</option>
                      {locations.filter((l) => l.type !== 'HOSPITAL').map((l) => (
                        <option key={l.id} value={l.id}>{l.name} ({l.type})</option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="o-sup">Supplying Location</label>
                    <select id="o-sup" className="select" value={supLocId} onChange={(e) => setSupLocId(e.target.value)} required>
                      <option value="">Select...</option>
                      {locations.filter((l) => l.type !== 'HOSPITAL').map((l) => (
                        <option key={l.id} value={l.id}>{l.name} ({l.type})</option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="o-prod">Product</label>
                    <select id="o-prod" className="select" value={prodId} onChange={(e) => setProdId(e.target.value)}>
                      {products.map((p) => <option key={p.id} value={p.id}>{p.brand_name} {p.strength}</option>)}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="o-qty">Quantity (Base Units)</label>
                    <input id="o-qty" type="number" min="1" className="input" value={qty} onChange={(e) => setQty(e.target.value)} required />
                  </div>
                  <div className="field">
                    <label htmlFor="o-prio">Priority</label>
                    <select id="o-prio" className="select" value={priority} onChange={(e) => setPriority(e.target.value as any)}>
                      <option value="ROUTINE">ROUTINE</option>
                      <option value="EMERGENCY">EMERGENCY</option>
                    </select>
                  </div>
                </div>
                <button type="submit" className="btn btn-primary">
                  <Send size={20} /> Submit Requisition
                </button>
              </form>
            </section>
          )}

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr><th>Order No</th><th>Type</th><th>From → To</th><th>Priority</th><th>Status</th><th>Actions</th></tr>
              </thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.id}>
                    <td><code>{o.document_number}</code></td>
                    <td>{o.order_kind}</td>
                    <td>{o.requesting_location_code} ← {o.supplying_location_code}</td>
                    <td>
                      <span className={`badge ${o.priority === 'EMERGENCY' ? 'badge-danger' : ''}`}>
                        {o.priority}
                      </span>
                    </td>
                    <td><span className="badge badge-warning">{o.status}</span></td>
                    <td>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {o.status === 'SUBMITTED' && (
                          <button type="button" className="btn btn-sm" onClick={() => handleApprove(o.id)}>Approve</button>
                        )}
                        {['APPROVED', 'PARTIALLY_APPROVED', 'PARTIALLY_ISSUED'].includes(o.status) && (
                          <button type="button" className="btn btn-sm" onClick={() => handleIssue(o.id)}>Pick & Issue (FEFO)</button>
                        )}
                        <button type="button" className="btn btn-sm" onClick={() => handlePrintSlip(o.id)}>
                          <Printer size={16} /> Order Slip
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'INVOICES' && (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr><th>Invoice No</th><th>Order Ref</th><th>From → To</th><th>Basis</th><th className="tabular-num">Total</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {invoices.length === 0 ? (
                <tr><td colSpan={6} className="secondary-text">No internal invoices generated yet.</td></tr>
              ) : (
                invoices.map((inv) => (
                  <tr key={inv.id}>
                    <td><code>{inv.invoice_number}</code></td>
                    <td><code>{inv.order_reference}</code></td>
                    <td>{inv.from_location_name} → {inv.to_location_name}</td>
                    <td>{inv.price_basis}</td>
                    <td className="tabular-num"><strong>₦{Number(inv.total_amount).toFixed(2)}</strong></td>
                    <td>
                      <button type="button" className="btn btn-sm" onClick={() => handlePrintInvoice(inv.id)}>
                        <FileText size={16} /> Print A4
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {slipPreview && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-box">
            <h2><ClipboardList size={22} /> {slipPreview.title}</h2>
            {slipPreview.isDuplicate && (
              <div className="alert alert-warning">Marked DUPLICATE and recorded in audit log.</div>
            )}
            <pre style={{ background: '#F8FAFC', border: '2px solid #6B7280', padding: 16, fontSize: 15, overflowX: 'auto' }}>
              {slipPreview.text}
            </pre>
            <div className="modal-actions">
              <button type="button" className="btn btn-primary" onClick={() => setSlipPreview(null)}>Close</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
