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
  Sliders,
  WifiOff,
  Send,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { enqueueOfflineSale, saveOfflineCatalogSnapshot, getOfflineCatalogSnapshot } from '../offline/db';

interface AvailableStockItem {
  product_id: string;
  sku: string;
  brand_name: string;
  generic_name: string;
  strength: string;
  base_unit: string;
  control_class: string;
  available_qty_base: string;
  earliest_expiry: string | null;
  unit_price: string | null;
  pricingUnitName: string;
  packs: Array<{ id: string; pack_name: string; units_per_pack: string }>;
}

interface CartLine {
  productId: string;
  sku: string;
  brandName: string;
  strength: string;
  baseUnit: string;
  availableQtyBase: number;
  packId: string | null;
  packLabel: string;
  unitsPerPack: number;
  quantity: number;
  baseUnitPrice: number;
  packs: Array<{ id: string; pack_name: string; units_per_pack: string }>;
}

export const PosPage: React.FC = () => {
  const { user, locations, isOnline } = useAuth();
  const locationId =
    user?.activeLocationId || locations.find((l) => l.type === 'DISPENSARY')?.id || '';

  const searchInputRef = useRef<HTMLInputElement>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [availableItems, setAvailableItems] = useState<AvailableStockItem[]>([]);
  const [cart, setCart] = useState<CartLine[]>([]);

  // Walk-in customer fields (Name + Sex)
  const [customerName, setCustomerName] = useState('');
  const [customerSex, setCustomerSex] = useState<'MALE' | 'FEMALE' | 'OTHER' | 'UNSPECIFIED'>('UNSPECIFIED');

  const [payMethod, setPayMethod] = useState<'CASH' | 'CARD' | 'TRANSFER'>('CASH');
  const [tendered, setTendered] = useState('');
  const [externalRef, setExternalRef] = useState('');

  const [openShift, setOpenShift] = useState<any | null>(null);
  const [shiftModal, setShiftModal] = useState<'OPEN' | 'CLOSE' | null>(null);
  const [floatOrCounted, setFloatOrCounted] = useState('5000.00');

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [posSettings, setPosSettings] = useState<Record<string, { value: unknown; source: string }> | null>(null);

  const [receiptModal, setReceiptModal] = useState<{
    saleId: string | null;
    receiptNumber: string;
    plainText: string;
    isDuplicate: boolean;
  } | null>(null);

  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);

  const loadAvailableStock = useCallback(
    async (q = '') => {
      if (!locationId) return;
      try {
        if (navigator.onLine) {
          const res = await apiRequest<{ items: AvailableStockItem[] }>(
            `/api/pos/available-stock?locationId=${locationId}${q ? `&q=${encodeURIComponent(q)}` : ''}`,
          );
          setAvailableItems(res.items);
          if (!q) {
            await saveOfflineCatalogSnapshot(locationId, res.items);
          }
        } else {
          const cached = await getOfflineCatalogSnapshot(locationId);
          const lq = q.trim().toLowerCase();
          setAvailableItems(
            lq
              ? cached.filter(
                  (i) =>
                    i.brand_name.toLowerCase().includes(lq) ||
                    i.generic_name.toLowerCase().includes(lq) ||
                    i.sku.toLowerCase().includes(lq),
                )
              : cached,
          );
        }
      } catch (err: any) {
        const cached = await getOfflineCatalogSnapshot(locationId);
        if (cached.length > 0) setAvailableItems(cached);
        else setError(err.message);
      }
    },
    [locationId],
  );

  const loadShiftAndSettings = useCallback(async () => {
    if (!locationId) return;
    try {
      const [shRes, cfgRes] = await Promise.all([
        apiRequest<{ items: any[] }>(`/api/pos/shifts?locationId=${locationId}`),
        apiRequest<{ settings: Record<string, { value: unknown; source: string }> }>(
          `/api/pos/recommended-settings?locationId=${locationId}`,
        ),
      ]);
      const mine = shRes.items.find((s) => s.status === 'OPEN' && s.cashier_user_id === user?.userId);
      setOpenShift(mine || null);
      setPosSettings(cfgRes.settings);
    } catch {
      // Offline fallback — keep cached view
    }
  }, [locationId, user?.userId]);

  useEffect(() => {
    loadAvailableStock('');
    loadShiftAndSettings();
  }, [loadAvailableStock, loadShiftAndSettings]);

  const addAvailableItemToCart = useCallback((item: AvailableStockItem) => {
    setError('');
    if (!item.unit_price) {
      setError(
        `No active unit price set for ${item.brand_name} under ${item.pricingUnitName}. Ask the Unit Head to set its price.`,
      );
      return;
    }
    const maxAvail = Number(item.available_qty_base);
    if (maxAvail <= 0) {
      setError(`${item.brand_name} is out of available stock.`);
      return;
    }

    setCart((prev) => {
      const idx = prev.findIndex((c) => c.productId === item.product_id && c.packId === null);
      if (idx >= 0) {
        const current = prev[idx]!;
        if ((current.quantity + 1) * current.unitsPerPack > maxAvail) {
          setError(`Only ${maxAvail} ${item.base_unit}(s) available in stock.`);
          return prev;
        }
        return prev.map((c, i) => (i === idx ? { ...c, quantity: c.quantity + 1 } : c));
      }
      return [
        ...prev,
        {
          productId: item.product_id,
          sku: item.sku,
          brandName: item.brand_name,
          strength: item.strength || '',
          baseUnit: item.base_unit,
          availableQtyBase: maxAvail,
          packId: null,
          packLabel: item.base_unit,
          unitsPerPack: 1,
          quantity: 1,
          baseUnitPrice: Number(item.unit_price),
          packs: item.packs || [],
        },
      ];
    });
  }, []);

  // Keyboard shortcuts F2 (Search), F4 (Hold), F8 (Payment) + global scanner listener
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

      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const now = Date.now();
      if (now - lastKeyTime > 80) scanBuffer = '';
      lastKeyTime = now;

      if (e.key === 'Enter' && scanBuffer.length >= 4) {
        const code = scanBuffer;
        scanBuffer = '';
        await loadAvailableStock(code);
      } else if (e.key.length === 1) {
        scanBuffer += e.key;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    await loadAvailableStock(searchQuery);
  };

  const updateLineQuantity = (idx: number, nextQty: number) => {
    setError('');
    setCart((prev) =>
      prev.map((c, i) => {
        if (i !== idx) return c;
        const safeQty = Math.max(1, nextQty);
        if (safeQty * c.unitsPerPack > c.availableQtyBase) {
          setError(
            `Requested ${safeQty * c.unitsPerPack} ${c.baseUnit}(s) exceeds available stock (${c.availableQtyBase}) for ${c.brandName}.`,
          );
          return c;
        }
        return { ...c, quantity: safeQty };
      }),
    );
  };

  const updateLinePack = (idx: number, packId: string) => {
    setError('');
    setCart((prev) =>
      prev.map((c, i) => {
        if (i !== idx) return c;
        if (!packId) {
          return { ...c, packId: null, packLabel: c.baseUnit, unitsPerPack: 1 };
        }
        const pk = c.packs.find((p) => p.id === packId);
        if (!pk) return c;
        const upp = Number(pk.units_per_pack);
        if (c.quantity * upp > c.availableQtyBase) {
          setError(`Not enough available stock (${c.availableQtyBase}) for ${c.quantity} × ${pk.pack_name}.`);
          return c;
        }
        return { ...c, packId: pk.id, packLabel: pk.pack_name, unitsPerPack: upp };
      }),
    );
  };

  const total = cart.reduce((acc, c) => acc + c.quantity * c.unitsPerPack * c.baseUnitPrice, 0);
  const tenderedNum = tendered ? Number(tendered) : total;
  const change = Math.max(0, tenderedNum - total);

  const handleHoldSale = async () => {
    if (cart.length === 0 || !locationId) return;
    setError('');
    try {
      const res = await apiRequest<any>('/api/pos/held-sales', {
        method: 'POST',
        body: {
          locationId,
          customerName: customerName.trim() || 'Walk-in Customer',
          payload: { cart, customerSex },
        },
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

    const payload = {
      locationId,
      shiftId: openShift?.id || null,
      customerName: customerName.trim() || 'Walk-in Customer',
      customerSex,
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
    };

    try {
      if (!navigator.onLine) {
        const queued = await enqueueOfflineSale(locationId, payload);
        setReceiptModal({
          saleId: null,
          receiptNumber: queued.offlineReceiptNumber,
          plainText: `OFFLINE RECEIPT (QUEUED FOR SYNC)\nReceipt: ${queued.offlineReceiptNumber}\nCustomer: ${payload.customerName} (${customerSex})\nTotal: NGN ${total.toFixed(2)}\nPaid (${payMethod}): NGN ${(tendered ? Number(tendered) : total).toFixed(2)}`,
          isDuplicate: false,
        });
        setCart([]);
        setCustomerName('');
        setTendered('');
        setSuccess(`Offline sale queued (${queued.offlineReceiptNumber}). Will sync automatically when online.`);
        return;
      }

      const sale = await apiRequest<any>('/api/pos/sales', {
        method: 'POST',
        body: payload,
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
      setCustomerName('');
      setCustomerSex('UNSPECIFIED');
      setTendered('');
      setExternalRef('');
      setSuccess(`Completed sale ${sale.receipt_number}.`);
      await loadAvailableStock(searchQuery);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleReprint = async () => {
    if (!receiptModal?.saleId) return;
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
        const eodNote = res.eodSummary
          ? ` End-of-Day summary ${res.eodSummary.summary_number} automatically sent to ${res.eodSummary.unit_name}.`
          : '';
        setSuccess(
          `Closed shift ${res.shift.shift_number}. Expected Cash: ₦${res.shift.expected_cash}, Variance: ₦${res.shift.cash_variance}.${eodNote}`,
        );
      }
      setShiftModal(null);
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleManualEodSend = async () => {
    if (!locationId) return;
    setError('');
    try {
      const res = await apiRequest<any>('/api/pos/eod-summaries/send', {
        method: 'POST',
        body: { dispensaryLocationId: locationId, shiftId: openShift?.id || null },
      });
      setSuccess(
        `Sent End-of-Day Summary ${res.summary_number} to ${res.unit_name} (Net Sales: ₦${res.net_sales}, Unit Daily Supply: ${Number(res.unit_supply_qty_base)} units / ₦${res.unit_supply_selling_value}).`,
      );
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 12 }}>
        <h1 style={{ margin: 0 }}>Walk-In Outpatient Point of Sale</h1>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {!isOnline && (
            <span className="badge badge-warning">
              <WifiOff size={18} /> Offline Queue Active
            </span>
          )}
          <span className={`badge ${openShift ? 'badge-success' : 'badge-warning'}`}>
            <Clock size={18} />
            {openShift ? `Shift: ${openShift.shift_number}` : 'No Open Shift'}
          </span>
          <button type="button" className="btn btn-sm" onClick={() => setSettingsOpen(true)}>
            <Sliders size={18} /> POS Settings
          </button>
          <button type="button" className="btn btn-sm" onClick={handleManualEodSend}>
            <Send size={18} /> Send EOD to Unit
          </button>
          {openShift ? (
            <button type="button" className="btn btn-sm" onClick={() => setShiftModal('CLOSE')}>
              Close Shift & Send EOD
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

      {/* Spec Page 26: 65% left (available stock search + editable cart) / 35% right (walk-in name, sex, total, payment) */}
      <div style={{ display: 'grid', gridTemplateColumns: '65fr 35fr', gap: 20, alignItems: 'start' }}>
        <div>
          <section className="panel">
            <form onSubmit={handleSearch} style={{ display: 'flex', gap: 10 }}>
              <input
                ref={searchInputRef}
                className="input"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  loadAvailableStock(e.target.value);
                }}
                placeholder="Search available stock by medicine name, generic, SKU, or barcode (F2)..."
                aria-label="Search available stock"
              />
              <button type="submit" className="btn">
                <Search size={20} /> Search
              </button>
            </form>

            <div style={{ marginTop: 12 }}>
              <div className="secondary-text" style={{ marginBottom: 8 }}>
                Showing medications currently in <strong>available stock</strong> at this dispensary ({availableItems.length}):
              </div>
              {availableItems.length === 0 ? (
                <div className="secondary-text">No matching available stock at this dispensary.</div>
              ) : (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {availableItems.slice(0, 12).map((item) => (
                    <button
                      key={item.product_id}
                      type="button"
                      className="btn btn-sm"
                      onClick={() => addAvailableItemToCart(item)}
                    >
                      + {item.brand_name} {item.strength} · Avail: {Number(item.available_qty_base)} ·{' '}
                      {item.unit_price ? `₦${Number(item.unit_price).toFixed(2)}` : 'No Price'}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </section>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Medication</th>
                  <th>Pack / Unit</th>
                  <th className="tabular-num">Qty</th>
                  <th className="tabular-num">Price</th>
                  <th className="tabular-num">Amount</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {cart.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="secondary-text">
                      Select an available medication above or scan a barcode to start a walk-in sale.
                    </td>
                  </tr>
                ) : (
                  cart.map((line, idx) => {
                    const lineUnitPrice = line.baseUnitPrice * line.unitsPerPack;
                    const lineTotal = line.quantity * lineUnitPrice;
                    return (
                      <tr key={`${line.productId}-${line.packId || 'base'}-${idx}`}>
                        <td>
                          <strong>{line.brandName} {line.strength}</strong>
                          <div className="secondary-text">
                            In Stock: {line.availableQtyBase} {line.baseUnit}
                          </div>
                        </td>
                        <td>
                          <select
                            className="select"
                            style={{ minWidth: 130 }}
                            value={line.packId || ''}
                            onChange={(e) => updateLinePack(idx, e.target.value)}
                          >
                            <option value="">{line.baseUnit} (×1)</option>
                            {line.packs.map((pk) => (
                              <option key={pk.id} value={pk.id}>
                                {pk.pack_name} (×{Number(pk.units_per_pack)})
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="tabular-num">
                          <input
                            type="number"
                            min="1"
                            max={Math.floor(line.availableQtyBase / line.unitsPerPack)}
                            className="input"
                            style={{ width: 92, textAlign: 'right' }}
                            value={line.quantity}
                            onChange={(e) => updateLineQuantity(idx, Number(e.target.value) || 1)}
                            aria-label={`Quantity for ${line.brandName}`}
                          />
                        </td>
                        <td className="tabular-num">₦{lineUnitPrice.toFixed(2)}</td>
                        <td className="tabular-num">
                          <strong>₦{lineTotal.toFixed(2)}</strong>
                        </td>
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
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        <aside className="panel">
          <h2 style={{ marginBottom: 12 }}>Walk-In Customer</h2>
          <div className="field">
            <label htmlFor="pos-cust">Customer Name</label>
            <input
              id="pos-cust"
              className="input"
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              placeholder="Enter walk-in customer name"
            />
          </div>

          <div className="field">
            <label htmlFor="pos-sex">Sex</label>
            <select
              id="pos-sex"
              className="select"
              value={customerSex}
              onChange={(e) => setCustomerSex(e.target.value as any)}
            >
              <option value="UNSPECIFIED">Select sex...</option>
              <option value="FEMALE">Female</option>
              <option value="MALE">Male</option>
              <option value="OTHER">Other</option>
            </select>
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
            {change > 0 && (
              <div className="secondary-text">
                Change due: <strong>₦{change.toFixed(2)}</strong>
              </div>
            )}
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

      {settingsOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-box" style={{ maxWidth: 740 }}>
            <h2>Active Recommended POS Settings</h2>
            <p className="secondary-text">
              Live database-backed policies governing this POS counter. Authorised administrators
              can adjust any policy in the Settings Centre.
            </p>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr><th>Policy Setting</th><th>Active Value</th><th>Source</th></tr>
                </thead>
                <tbody>
                  {posSettings &&
                    Object.entries(posSettings).map(([key, item]) => (
                      <tr key={key}>
                        <td><code>{key}</code></td>
                        <td><strong>{typeof item.value === 'object' ? JSON.stringify(item.value) : String(item.value)}</strong></td>
                        <td><span className="badge">{item.source}</span></td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
            <div className="modal-actions">
              <Link to="/admin/settings" className="btn" style={{ textDecoration: 'none' }}>
                Configure in Settings Centre
              </Link>
              <button type="button" className="btn btn-primary" onClick={() => setSettingsOpen(false)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {shiftModal && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-box">
            <h2>{shiftModal === 'OPEN' ? 'Open Cashier Shift' : 'Close Shift & Send EOD to Unit'}</h2>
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
                  <ShoppingCart size={20} /> {shiftModal === 'OPEN' ? 'Open Shift' : 'Close Shift & Transmit EOD'}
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
              {receiptModal.saleId && (
                <button type="button" className="btn" onClick={handleReprint}>
                  <Printer size={18} /> Reprint (Marked DUPLICATE)
                </button>
              )}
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
