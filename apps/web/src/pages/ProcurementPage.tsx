import React, { useEffect, useState, useCallback } from 'react';
import { Truck, CheckCircle2, Plus, PackageCheck } from 'lucide-react';
import { PERMISSIONS } from '@pharmacy/shared';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';

export const ProcurementPage: React.FC = () => {
  const { locations, hasPermission } = useAuth();
  const [tab, setTab] = useState<'SUPPLIERS' | 'POS' | 'GRNS'>('POS');
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [pos, setPos] = useState<any[]>([]);
  const [grns, setGrns] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Supplier form
  const [supCode, setSupCode] = useState('');
  const [supName, setSupName] = useState('');
  const [supPhone, setSupPhone] = useState('');

  // PO form
  const [poSupId, setPoSupId] = useState('');
  const [poLocId, setPoLocId] = useState('');
  const [poProdId, setPoProdId] = useState('');
  const [poQty, setPoQty] = useState('100');
  const [poCost, setPoCost] = useState('15.00');

  // GRN form
  const [grnSupId, setGrnSupId] = useState('');
  const [grnLocId, setGrnLocId] = useState('');
  const [grnProdId, setGrnProdId] = useState('');
  const [grnLot, setGrnLot] = useState('');
  const [grnExp, setGrnExp] = useState('2028-12-31');
  const [grnAcc, setGrnAcc] = useState('100');
  const [grnCost, setGrnCost] = useState('15.00');

  const mainStore = locations.find((l) => l.type === 'MAIN_STORE');

  const loadAll = useCallback(async () => {
    setError('');
    try {
      const [sRes, poRes, gRes, pRes] = await Promise.all([
        apiRequest<{ items: any[] }>('/api/procurement/suppliers'),
        apiRequest<{ items: any[] }>('/api/procurement/purchase-orders'),
        apiRequest<{ items: any[] }>('/api/procurement/grns'),
        apiRequest<{ items: any[] }>('/api/catalogue/products'),
      ]);
      setSuppliers(sRes.items);
      setPos(poRes.items);
      setGrns(gRes.items);
      setProducts(pRes.items);
      if (!poSupId && sRes.items[0]) {
        setPoSupId(sRes.items[0].id);
        setGrnSupId(sRes.items[0].id);
      }
      if (!poLocId && mainStore) {
        setPoLocId(mainStore.id);
        setGrnLocId(mainStore.id);
      }
      if (!poProdId && pRes.items[0]) {
        setPoProdId(pRes.items[0].id);
        setGrnProdId(pRes.items[0].id);
      }
    } catch (err: any) {
      setError(err.message);
    }
  }, [poSupId, poLocId, poProdId, mainStore]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleCreateSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      await apiRequest('/api/procurement/suppliers', {
        method: 'POST',
        body: { code: supCode, name: supName, phone: supPhone },
      });
      setSuccess(`Registered supplier ${supName}.`);
      setSupCode('');
      setSupName('');
      setSupPhone('');
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleCreatePo = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      const created = await apiRequest<any>('/api/procurement/purchase-orders', {
        method: 'POST',
        body: {
          supplierId: poSupId,
          locationId: poLocId,
          lines: [{ productId: poProdId, quantity: poQty, unitCostBase: poCost }],
        },
      });
      setSuccess(`Created Purchase Order ${created.document_number}.`);
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleApprovePo = async (id: string) => {
    setError('');
    try {
      await apiRequest(`/api/procurement/purchase-orders/${id}/approve`, { method: 'POST' });
      setSuccess('Purchase order approved.');
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handlePostGrn = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      const created = await apiRequest<any>('/api/procurement/grns', {
        method: 'POST',
        body: {
          supplierId: grnSupId,
          locationId: grnLocId,
          lines: [
            {
              productId: grnProdId,
              lotNumber: grnLot,
              expiryDate: grnExp,
              acceptedQty: grnAcc,
              unitCostBase: grnCost,
            },
          ],
        },
      });
      setSuccess(`Posted GRN ${created.document_number} into Main Store ledger.`);
      setGrnLot('');
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <div>
      <h1>Main Store Procurement & Receiving</h1>
      <p className="secondary-text">
        Supplier register, Purchase Orders (with SoD approval), and batch-tracked Goods Received
        Notes (GRN).
      </p>

      {error && <div className="alert alert-error">{error}</div>}
      {success && (
        <div className="alert alert-success">
          <CheckCircle2 size={20} /> {success}
        </div>
      )}

      <div className="tabs">
        <button type="button" className={`tab-btn${tab === 'POS' ? ' active' : ''}`} onClick={() => setTab('POS')}>
          Purchase Orders ({pos.length})
        </button>
        <button type="button" className={`tab-btn${tab === 'GRNS' ? ' active' : ''}`} onClick={() => setTab('GRNS')}>
          Goods Received Notes ({grns.length})
        </button>
        <button
          type="button"
          className={`tab-btn${tab === 'SUPPLIERS' ? ' active' : ''}`}
          onClick={() => setTab('SUPPLIERS')}
        >
          Suppliers ({suppliers.length})
        </button>
      </div>

      {tab === 'SUPPLIERS' && (
        <>
          {hasPermission(PERMISSIONS.PROCUREMENT_SUPPLIERS_MANAGE) && (
            <section className="panel">
              <h2>Register Supplier</h2>
              <form onSubmit={handleCreateSupplier}>
                <div className="form-grid">
                  <div className="field">
                    <label htmlFor="s-code">Supplier Code</label>
                    <input id="s-code" className="input" value={supCode} onChange={(e) => setSupCode(e.target.value)} required />
                  </div>
                  <div className="field">
                    <label htmlFor="s-name">Supplier Name</label>
                    <input id="s-name" className="input" value={supName} onChange={(e) => setSupName(e.target.value)} required />
                  </div>
                  <div className="field">
                    <label htmlFor="s-phone">Phone</label>
                    <input id="s-phone" className="input" value={supPhone} onChange={(e) => setSupPhone(e.target.value)} />
                  </div>
                </div>
                <button type="submit" className="btn btn-primary">
                  <Truck size={20} /> Register Supplier
                </button>
              </form>
            </section>
          )}
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr><th>Code</th><th>Name</th><th>Phone</th><th>Terms</th><th>Status</th></tr>
              </thead>
              <tbody>
                {suppliers.map((s) => (
                  <tr key={s.id}>
                    <td><code>{s.code}</code></td>
                    <td><strong>{s.name}</strong></td>
                    <td>{s.phone || '—'}</td>
                    <td>{s.payment_terms_days} days</td>
                    <td><span className="badge badge-success">{s.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'POS' && (
        <>
          {hasPermission(PERMISSIONS.PROCUREMENT_PO_CREATE) && suppliers.length > 0 && products.length > 0 && (
            <section className="panel">
              <h2>Raise Purchase Order</h2>
              <form onSubmit={handleCreatePo}>
                <div className="form-grid">
                  <div className="field">
                    <label htmlFor="po-sup">Supplier</label>
                    <select id="po-sup" className="select" value={poSupId} onChange={(e) => setPoSupId(e.target.value)}>
                      {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="po-prod">Product</label>
                    <select id="po-prod" className="select" value={poProdId} onChange={(e) => setPoProdId(e.target.value)}>
                      {products.map((p) => <option key={p.id} value={p.id}>{p.brand_name} {p.strength}</option>)}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="po-qty">Quantity (Base Units)</label>
                    <input id="po-qty" type="number" min="1" className="input" value={poQty} onChange={(e) => setPoQty(e.target.value)} required />
                  </div>
                  <div className="field">
                    <label htmlFor="po-cost">Unit Cost (₦)</label>
                    <input id="po-cost" type="number" step="0.01" className="input" value={poCost} onChange={(e) => setPoCost(e.target.value)} required />
                  </div>
                </div>
                <button type="submit" className="btn btn-primary">
                  <Plus size={20} /> Create Purchase Order
                </button>
              </form>
            </section>
          )}
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr><th>PO Number</th><th>Supplier</th><th>Store</th><th className="tabular-num">Total</th><th>Status</th><th>Actions</th></tr>
              </thead>
              <tbody>
                {pos.map((po) => (
                  <tr key={po.id}>
                    <td><code>{po.document_number}</code></td>
                    <td><strong>{po.supplier_name}</strong></td>
                    <td>{po.location_name}</td>
                    <td className="tabular-num">₦{Number(po.total_amount).toFixed(2)}</td>
                    <td><span className="badge badge-warning">{po.status}</span></td>
                    <td>
                      {po.status === 'SUBMITTED' && hasPermission(PERMISSIONS.PROCUREMENT_PO_APPROVE) && (
                        <button type="button" className="btn btn-sm" onClick={() => handleApprovePo(po.id)}>
                          Approve PO
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'GRNS' && (
        <>
          {hasPermission(PERMISSIONS.PROCUREMENT_GRN_CREATE) && suppliers.length > 0 && products.length > 0 && (
            <section className="panel">
              <h2>Post Goods Received Note (GRN)</h2>
              <form onSubmit={handlePostGrn}>
                <div className="form-grid">
                  <div className="field">
                    <label htmlFor="grn-sup">Supplier</label>
                    <select id="grn-sup" className="select" value={grnSupId} onChange={(e) => setGrnSupId(e.target.value)}>
                      {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="grn-prod">Product</label>
                    <select id="grn-prod" className="select" value={grnProdId} onChange={(e) => setGrnProdId(e.target.value)}>
                      {products.map((p) => <option key={p.id} value={p.id}>{p.brand_name} {p.strength}</option>)}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="grn-lot">Batch / Lot</label>
                    <input id="grn-lot" className="input" value={grnLot} onChange={(e) => setGrnLot(e.target.value)} required />
                  </div>
                  <div className="field">
                    <label htmlFor="grn-exp">Expiry Date</label>
                    <input id="grn-exp" type="date" className="input" value={grnExp} onChange={(e) => setGrnExp(e.target.value)} required />
                  </div>
                  <div className="field">
                    <label htmlFor="grn-acc">Accepted Qty (Base)</label>
                    <input id="grn-acc" type="number" min="1" className="input" value={grnAcc} onChange={(e) => setGrnAcc(e.target.value)} required />
                  </div>
                  <div className="field">
                    <label htmlFor="grn-cost">Unit Cost (₦)</label>
                    <input id="grn-cost" type="number" step="0.01" className="input" value={grnCost} onChange={(e) => setGrnCost(e.target.value)} required />
                  </div>
                </div>
                <button type="submit" className="btn btn-primary">
                  <PackageCheck size={20} /> Post GRN to Stock Ledger
                </button>
              </form>
            </section>
          )}
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr><th>GRN Number</th><th>Supplier</th><th>PO Ref</th><th className="tabular-num">Accepted Value</th><th>Posted</th></tr>
              </thead>
              <tbody>
                {grns.map((g) => (
                  <tr key={g.id}>
                    <td><code>{g.document_number}</code></td>
                    <td><strong>{g.supplier_name}</strong></td>
                    <td>{g.po_number || 'Direct'}</td>
                    <td className="tabular-num">₦{Number(g.total_accepted_value).toFixed(2)}</td>
                    <td>{g.posted_at ? new Date(g.posted_at).toLocaleString() : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
};
