import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  ShoppingCart,
  CreditCard,
  PauseCircle,
  Printer,
  Trash2,
  CheckCircle2,
  Clock,
  Search,
} from 'lucide-react';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';

interface CartLine {
  productId: string;
  sku: string;
  brandName: string;
  strength: string;
  baseUnit: string;
  packId: string | null;
  packLabel: string;
  unitsPerPack: number;
  quantity: number;
  unitPrice: number;
  packs: Array<{ id: string; pack_name: string; units_per_pack: string }>;
}

export const PosPage: React.FC = () => {
  const { user, locations } = useAuth();
  const locationId = user?.activeLocationId || locations.find((l) => l.type === 'DISPENSARY')?.id || '';

  const searchInputRef = useRef<HTMLInputElement>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [customerName, setCustomerName] = useState('Walk-in Customer');
  const [payMethod, setPayMethod] = useState<'CASH' | 'CARD' | 'TRANSFER'>('CASH');
  const [tendered, setTendered] = useState('');
  const [externalRef, setExternalRef] = useState('');

  const [openShift, setOpenShift] = useState<any | null>(null);
  const [shiftModal, setShiftModal] = useState<'OPEN' | 'CLOSE' | null>(null);
  const [floatOrCounted, setFloatOrCounted] = useState('5000.00');
  const [receiptModal, setReceiptModal] = useState<{
    saleId: string;
    receiptNumber: string;
    plainText: string;
    isDuplicate: boolean;
  } | null>(null);

  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);

  const loadShift = useCallback(async () => {
    if (!locationId) return;
    try {
      const res = await apiRequest<{ items: any[] }>(`/api/pos/shifts?locationId=${locationId}`);
      const mine = res.items.find((s) => s.status === 'OPEN' && s.cashier_user_id === user?.userId);
      setOpenShift(mine || null);
    } catch {
      // ignore
    }
  }, [locationId, user?.userId]);

  useEffect(() => {
    loadShift();
  }, [loadShift]);

  const addProductToCart = useCallback(
    async (prod: any, matchedPackId: string | null = null) => {
      if (!locationId) return;
      setError('');
      try {
        const priceRes = await apiRequest<{ unitPrice: string; packPrice: string | null }>(
          `/api/pricing/resolve?locationId=${locationId}&productId=${prod.id}${matchedPackId ? `&packId=${matchedPackId}` : ''}`,
        );
        const pack = matchedPackId
          ? (prod.packs || []).find((p: any) => p.id === matchedPackId)
          : null;
        const upp = pack ? Number(pack.units_per_pack) : 1;
        const sellPrice =
          pack && priceRes.packPrice
            ? Number(priceRes.packPrice)
            : Number(priceRes.unitPrice) * upp;

        setCart((prev) => {
          const idx = prev.findIndex((c) => c.productId === prod.id && c.packId === matchedPackId);
          if (idx >= 0) {
            return prev.map((c, i) => (i === idx ? { ...c, quantity: c.quantity + 1 } : c));
          }
          return [
            ...prev,
            {
              productId: prod.id,
              sku: prod.sku,
              brandName: prod.brand_name,
              strength: prod.strength || '',
              baseUnit: prod.base_unit,
              packId: matchedPackId,
              packLabel: pack ? pack.pack_name : prod.base_unit,
              unitsPerPack: upp,
              quantity: 1,
              unitPrice: sellPrice,
              packs: (prod.packs || []).filter((p: any) => p.is_active),
            },
          ];
        });
      } catch (err: any) {
        setError(err.message);
      }
    },
    [locationId],
  );

  // Spec Page 26: Keyboard shortcuts F2 (Search), F4 (Hold), F8 (Payment) + global barcode scanner capture
  useEffect(() => {
    let scanBuffer = '';
    let lastKeyTime = 0;

    const onKeyDown = async (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
      if (e.key === 'F4') {
        e.preventDefault();
        if (cart.length > 0) handleHoldSale();
        return;
      }
      if (e.key === 'F8') {
        e.preventDefault();
        if (cart.length > 0) handleTakePayment();
        return;
      }

      // Global hardware barcode scanner capture when focus is not inside an input
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const now = Date.now();
      if (now - lastKeyTime > 80) scanBuffer = '';
      lastKeyTime = now;

      if (e.key === 'Enter' && scanBuffer.length >= 4) {
        const code = scanBuffer;
        scanBuffer = '';
        try {
          const found = await apiRequest<{ product: any; matchedPackId: string | null }>(
            `/api/catalogue/products/barcode/${encodeURIComponent(code)}`,
          );
          if (found.product) await addProductToCart(found.product, found.matchedPackId);
        } catch (err: any) {
          setError(err.message);
        }
      } else if (e.key.length === 1) {
        scanBuffer += e.key;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const res = await apiRequest<{ items: any[] }>(
        `/api/catalogue/products?q=${encodeURIComponent(searchQuery)}`,
      );
      setSearchResults(res.items);
      if (res.items.length === 1) {
        await addProductToCart(res.items[0]);
      }
    } catch (err: any) {
      setError(err.message);
    }
  };

  const total = cart.reduce((acc, c) => acc + c.quantity * c.unitPrice, 0);
  const tenderedNum = tendered ? Number(tendered) : total;
  const change = Math.max(0, tenderedNum - total);

  const handleHoldSale = async () => {
    if (cart.length === 0 || !locationId) return;
    setError('');
    try {
      const res = await apiRequest<any>('/api/pos/held-sales', {
        method: 'POST',
        body: { locationId, customerName, payload: { cart } },
      });
      setSuccess(`Sale held as ${res.hold_ref} (no stock reserved).`);
      setCart([]);
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleTakePayment = async () => {
    if (cart.length === 0 || !locationId) return;
    setError('');
    setSuccess('');
    setBusy(true);
    try {
      const sale = await apiRequest<any>('/api/pos/sales', {
        method: 'POST',
        body: {
          locationId,
          shiftId: openShift?.id || null,
          customerName,
          lines: cart.map((c) => ({
            productId: c.productId,
            packId: c.packId,
            quantity: c.quantity,
          })),
          payments: [
            {
              method: payMethod,
              amount: (tendered ? Number(tendered) : total).toFixed(2),
              externalReference: externalRef,
            },
          ],
        },
      });
      const receipt = await apiRequest<{ receiptNumber: string; plainText: string; isDuplicate: boolean }>(
        `/api/print/receipt/${sale.id}`,
      );
      setReceiptModal({
        saleId: sale.id,
        receiptNumber: receipt.receiptNumber,
        plainText: receipt.plainText,
        isDuplicate: receipt.isDuplicate,
      });
      setCart([]);
      setTendered('');
      setExternalRef('');
      setSuccess(`Completed sale ${sale.receipt_number}.`);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleReprint = async () => {
    if (!receiptModal) return;
    const dup = await apiRequest<{ receiptNumber: string; plainText: string; isDuplicate: boolean }>(
      `/api/print/receipt/${receiptModal.saleId}`,
    );
    setReceiptModal({
      saleId: receiptModal.saleId,
      receiptNumber: dup.receiptNumber,
      plainText: dup.plainText,
      isDuplicate: dup.isDuplicate,
    });
  };

  const handleShiftSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      if (shiftModal === 'OPEN') {
        const sh = await apiRequest<any>('/api/pos/shifts/open', {
          method: 'POST',
          body: { locationId, openingFloat: floatOrCounted },
        });
        setOpenShift(sh);
        setSuccess(`Opened shift ${sh.shift_number}.`);
      } else if (shiftModal === 'CLOSE' && openShift) {
        const res = await apiRequest<any>(`/api/pos/shifts/${openShift.id}/close`, {
          method: 'POST',
          body: { countedCash: floatOrCounted },
        });
        setOpenShift(null);
        setSuccess(
          `Closed shift ${res.shift.shift_number}. Expected Cash: ₦${res.shift.expected_cash}, Variance: ₦${res.shift.cash_variance}.`,
        );
      }
      setShiftModal(null);
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 12 }}>
        <h1 style={{ margin: 0 }}>Point of Sale (POS)</h1>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <span className={`badge ${openShift ? 'badge-success' : 'badge-warning'}`}>
            <Clock size={18} />
            {openShift ? `Shift Open: ${openShift.shift_number}` : 'No Open Shift'}
          </span>
          {openShift ? (
            <button type="button" className="btn btn-sm" onClick={() => setShiftModal('CLOSE')}>
              Close Shift
            </button>
          ) : (
            <button type="button" className="btn btn-primary" onClick={() => setShiftModal('OPEN')}>
              Open Cashier Shift
            </button>
          )}
        </div>
      </div>

      {error && <div className="alert alert-error">{error}</div>}
      {success && (
        <div className="alert alert-success">
          <CheckCircle2 size={20} /> {success}
        </div>
      )}

      {/* Spec Page 26: Left 65% search & sale lines, Right 35% patient, 40px total, payment methods & Take Payment */}
      <div style={{ display: 'grid', gridTemplateColumns: '65fr 35fr', gap: 20, alignItems: 'start' }}>
        <div>
          <section className="panel">
            <form onSubmit={handleSearch} style={{ display: 'flex', gap: 10 }}>
              <input
                ref={searchInputRef}
                className="input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Scan barcode anywhere or search brand / generic name (F2)..."
                aria-label="Search medicine or scan barcode"
              />
              <button type="submit" className="btn">
                <Search size={20} /> Search
              </button>
            </form>

            {searchResults.length > 0 && (
              <div style={{ marginTop: 12, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {searchResults.slice(0, 8).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="btn btn-sm"
                    onClick={() => addProductToCart(p, null)}
                  >
                    + {p.brand_name} {p.strength} ({p.base_unit})
                  </button>
                ))}
              </div>
            )}
          </section>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Medicine</th>
                  <th>Unit / Pack</th>
                  <th className="tabular-num">Qty</th>
                  <th className="tabular-num">Price (Unit Set)</th>
                  <th className="tabular-num">Amount</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {cart.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="secondary-text">
                      Cart is empty. Scan a barcode or press F2 to search medicines.
                    </td>
                  </tr>
                ) : (
                  cart.map((line, idx) => (
                    <tr key={`${line.productId}-${line.packId || 'base'}`}>
                      <td>
                        <strong>{line.brandName} {line.strength}</strong>
                        <div className="secondary-text">{line.sku}</div>
                      </td>
                      <td>{line.packLabel}</td>
                      <td className="tabular-num">
                        <input
                          type="number"
                          min="1"
                          className="input"
                          style={{ width: 90, textAlign: 'right' }}
                          value={line.quantity}
                          onChange={(e) => {
                            const nextQ = Math.max(1, Number(e.target.value) || 1);
                            setCart((prev) => prev.map((c, i) => (i === idx ? { ...c, quantity: nextQ } : c)));
                          }}
                        />
                      </td>
                      <td className="tabular-num">₦{line.unitPrice.toFixed(2)}</td>
                      <td className="tabular-num"><strong>₦{(line.quantity * line.unitPrice).toFixed(2)}</strong></td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          aria-label="Remove item"
                          onClick={() => setCart((prev) => prev.filter((_, i) => i !== idx))}
                        >
                          <Trash2 size={18} />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <aside className="panel">
          <div className="field">
            <label htmlFor="pos-cust">Patient / Customer</label>
            <input
              id="pos-cust"
              className="input"
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
            />
          </div>

          <div style={{ borderTop: '2px solid #6B7280', borderBottom: '2px solid #6B7280', padding: '14px 0', margin: '14px 0' }}>
            <div className="secondary-text">TOTAL DUE</div>
            <div className="pos-total">₦{total.toFixed(2)}</div>
          </div>

          <div className="field">
            <label>Payment Method</label>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {(['CASH', 'CARD', 'TRANSFER'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`btn btn-sm ${payMethod === m ? 'btn-primary' : ''}`}
                  onClick={() => setPayMethod(m)}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <label htmlFor="pos-tender">Amount Tendered (₦)</label>
            <input
              id="pos-tender"
              type="number"
              step="0.01"
              className="input"
              value={tendered}
              onChange={(e) => setTendered(e.target.value)}
              placeholder={total.toFixed(2)}
            />
            {change > 0 && <div className="secondary-text">Change due: <strong>₦{change.toFixed(2)}</strong></div>}
          </div>

          {payMethod !== 'CASH' && (
            <div className="field">
              <label htmlFor="pos-ref">Terminal / Transfer Reference</label>
              <input id="pos-ref" className="input" value={externalRef} onChange={(e) => setExternalRef(e.target.value)} />
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <button
              type="button"
              className="btn btn-primary"
              style={{ width: '100%' }}
              disabled={busy || cart.length === 0}
              onClick={handleTakePayment}
            >
              <CreditCard size={22} /> {busy ? 'Posting Sale...' : 'Take Payment (F8)'}
            </button>
            <button
              type="button"
              className="btn"
              style={{ width: '100%' }}
              disabled={cart.length === 0}
              onClick={handleHoldSale}
            >
              <PauseCircle size={20} /> Hold Sale (F4)
            </button>
          </div>
          <div className="secondary-text" style={{ marginTop: 12 }}>
            Shortcuts: <code>F2</code> Search · <code>F4</code> Hold · <code>F8</code> Take Payment
          </div>
        </aside>
      </div>

      {shiftModal && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-box">
            <h2>{shiftModal === 'OPEN' ? 'Open Cashier Shift' : 'Close Cashier Shift'}</h2>
            <form onSubmit={handleShiftSubmit}>
              <div className="field">
                <label htmlFor="sh-amt">
                  {shiftModal === 'OPEN' ? 'Opening Cash Float (₦)' : 'Physical Counted Cash in Drawer (₦)'}
                </label>
                <input
                  id="sh-amt"
                  type="number"
                  step="0.01"
                  min="0"
                  className="input"
                  value={floatOrCounted}
                  onChange={(e) => setFloatOrCounted(e.target.value)}
                  required
                  autoFocus
                />
              </div>
              <div className="modal-actions">
                <button type="button" className="btn" onClick={() => setShiftModal(null)}>Cancel</button>
                <button type="submit" className="btn btn-primary">
                  <ShoppingCart size={20} /> {shiftModal === 'OPEN' ? 'Open Shift' : 'Close & Reconcile Cash'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {receiptModal && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-box">
            <h2>Receipt {receiptModal.receiptNumber}</h2>
            {receiptModal.isDuplicate && (
              <div className="alert alert-warning">DUPLICATE receipt — logged in print audit trail.</div>
            )}
            <pre style={{ background: '#F8FAFC', border: '2px solid #6B7280', padding: 14, fontSize: 15, overflowX: 'auto' }}>
              {receiptModal.plainText}
            </pre>
            <div className="modal-actions">
              <button type="button" className="btn" onClick={handleReprint}>
                <Printer size={18} /> Reprint (Marked DUPLICATE)
              </button>
              <button type="button" className="btn btn-primary" onClick={() => setReceiptModal(null)}>
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
