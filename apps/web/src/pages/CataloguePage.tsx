import React, { useEffect, useState, useCallback } from 'react';
import { PackagePlus, Search, Barcode, CheckCircle2, Layers } from 'lucide-react';
import { PERMISSIONS } from '@pharmacy/shared';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';

interface MetaOption {
  id: string;
  code: string;
  name: string;
  base_unit?: string;
  therapeutic_class?: string;
}

interface ProductItem {
  id: string;
  sku: string;
  brand_name: string;
  generic_name: string;
  strength: string;
  dosage_form_name: string;
  category_name: string;
  base_unit: string;
  control_class: 'OTC' | 'PRESCRIPTION_ONLY' | 'CONTROLLED';
  packs: Array<{ id: string; pack_name: string; units_per_pack: string; version: number; is_active: boolean }>;
  barcodes: Array<{ id: string; barcode: string; pack_name: string | null; units_per_pack: string | null }>;
}

export const CataloguePage: React.FC = () => {
  const { hasPermission } = useAuth();
  const canManage = hasPermission(PERMISSIONS.CATALOGUE_MANAGE);

  const [tab, setTab] = useState<'PRODUCTS' | 'GENERICS'>('PRODUCTS');
  const [query, setQuery] = useState('');
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [categories, setCategories] = useState<MetaOption[]>([]);
  const [dosageForms, setDosageForms] = useState<MetaOption[]>([]);
  const [generics, setGenerics] = useState<MetaOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // New generic form
  const [genCode, setGenCode] = useState('');
  const [genName, setGenName] = useState('');
  const [genClass, setGenClass] = useState('');

  // New product form
  const [sku, setSku] = useState('');
  const [genericId, setGenericId] = useState('');
  const [brandName, setBrandName] = useState('');
  const [strength, setStrength] = useState('');
  const [dosageFormId, setDosageFormId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [controlClass, setControlClass] = useState<'OTC' | 'PRESCRIPTION_ONLY' | 'CONTROLLED'>('PRESCRIPTION_ONLY');
  const [packName, setPackName] = useState('Box of 100');
  const [unitsPerPack, setUnitsPerPack] = useState('100');
  const [packBarcode, setPackBarcode] = useState('');

  // Pack modal
  const [packTarget, setPackTarget] = useState<ProductItem | null>(null);
  const [newPackName, setNewPackName] = useState('');
  const [newPackUnits, setNewPackUnits] = useState('');
  const [newPackBarcode, setNewPackBarcode] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [meta, prodRes] = await Promise.all([
        apiRequest<{ categories: MetaOption[]; dosageForms: MetaOption[]; generics: MetaOption[] }>(
          '/api/catalogue/metadata',
        ),
        apiRequest<{ items: ProductItem[] }>(
          `/api/catalogue/products${query ? `?q=${encodeURIComponent(query)}` : ''}`,
        ),
      ]);
      setCategories(meta.categories);
      setDosageForms(meta.dosageForms);
      setGenerics(meta.generics);
      setProducts(prodRes.items);
      if (!categoryId && meta.categories[0]) setCategoryId(meta.categories[0].id);
      if (!dosageFormId && meta.dosageForms[0]) setDosageFormId(meta.dosageForms[0].id);
      if (!genericId && meta.generics[0]) setGenericId(meta.generics[0].id);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [query, categoryId, dosageFormId, genericId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleCreateGeneric = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      await apiRequest('/api/catalogue/generics', {
        method: 'POST',
        body: { code: genCode, name: genName, therapeuticClass: genClass },
      });
      setSuccess(`Added generic medicine ${genName}.`);
      setGenCode('');
      setGenName('');
      setGenClass('');
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleCreateProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      await apiRequest('/api/catalogue/products', {
        method: 'POST',
        body: {
          sku,
          genericId,
          brandName,
          strength,
          dosageFormId,
          categoryId,
          controlClass,
          initialPack: packName
            ? { packName, unitsPerPack, barcode: packBarcode || undefined }
            : undefined,
        },
      });
      setSuccess(`Created product ${brandName} (${sku.toUpperCase()}).`);
      setSku('');
      setBrandName('');
      setStrength('');
      setPackBarcode('');
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleAddPack = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!packTarget) return;
    setError('');
    try {
      await apiRequest(`/api/catalogue/products/${packTarget.id}/packs`, {
        method: 'POST',
        body: {
          packName: newPackName,
          unitsPerPack: newPackUnits,
          barcode: newPackBarcode || undefined,
        },
      });
      setSuccess(`Saved versioned pack conversion for ${packTarget.brand_name}.`);
      setPackTarget(null);
      setNewPackName('');
      setNewPackUnits('');
      setNewPackBarcode('');
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <div>
      <h1>Product Catalogue & Pack Conversions</h1>
      <p className="secondary-text">
        Manage generic medicines, branded formulations, control classifications, versioned pack
        conversions, and barcodes.
      </p>

      {error && <div className="alert alert-error">{error}</div>}
      {success && (
        <div className="alert alert-success">
          <CheckCircle2 size={20} /> {success}
        </div>
      )}

      <div className="tabs">
        <button
          type="button"
          className={`tab-btn${tab === 'PRODUCTS' ? ' active' : ''}`}
          onClick={() => setTab('PRODUCTS')}
        >
          Products ({products.length})
        </button>
        <button
          type="button"
          className={`tab-btn${tab === 'GENERICS' ? ' active' : ''}`}
          onClick={() => setTab('GENERICS')}
        >
          Generics ({generics.length})
        </button>
      </div>

      {tab === 'GENERICS' && (
        <>
          {canManage && (
            <section className="panel">
              <h2>Add Generic Medicine</h2>
              <form onSubmit={handleCreateGeneric}>
                <div className="form-grid">
                  <div className="field">
                    <label htmlFor="g-code">Generic Code</label>
                    <input
                      id="g-code"
                      className="input"
                      value={genCode}
                      onChange={(e) => setGenCode(e.target.value)}
                      placeholder="e.g. PARACETAMOL"
                      required
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="g-name">Generic Name (INN)</label>
                    <input
                      id="g-name"
                      className="input"
                      value={genName}
                      onChange={(e) => setGenName(e.target.value)}
                      placeholder="e.g. Paracetamol (Acetaminophen)"
                      required
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="g-class">Therapeutic Class</label>
                    <input
                      id="g-class"
                      className="input"
                      value={genClass}
                      onChange={(e) => setGenClass(e.target.value)}
                      placeholder="e.g. Analgesic / Antipyretic"
                    />
                  </div>
                </div>
                <button type="submit" className="btn btn-primary">
                  <PackagePlus size={20} /> Add Generic
                </button>
              </form>
            </section>
          )}

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Generic Name</th>
                  <th>Therapeutic Class</th>
                </tr>
              </thead>
              <tbody>
                {generics.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="secondary-text">
                      No generics registered yet. Add a generic medicine first before adding branded
                      products.
                    </td>
                  </tr>
                ) : (
                  generics.map((g) => (
                    <tr key={g.id}>
                      <td>
                        <code>{g.code}</code>
                      </td>
                      <td>
                        <strong>{g.name}</strong>
                      </td>
                      <td>{g.therapeutic_class || '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'PRODUCTS' && (
        <>
          {canManage && generics.length > 0 && (
            <section className="panel">
              <h2>Add Branded Product</h2>
              <form onSubmit={handleCreateProduct}>
                <div className="form-grid">
                  <div className="field">
                    <label htmlFor="p-sku">SKU</label>
                    <input
                      id="p-sku"
                      className="input"
                      value={sku}
                      onChange={(e) => setSku(e.target.value)}
                      placeholder="e.g. PCM-500-TAB"
                      required
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="p-gen">Generic Medicine</label>
                    <select
                      id="p-gen"
                      className="select"
                      value={genericId}
                      onChange={(e) => setGenericId(e.target.value)}
                      required
                    >
                      {generics.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="p-brand">Brand Name</label>
                    <input
                      id="p-brand"
                      className="input"
                      value={brandName}
                      onChange={(e) => setBrandName(e.target.value)}
                      placeholder="e.g. Emzor Paracetamol"
                      required
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="p-str">Strength</label>
                    <input
                      id="p-str"
                      className="input"
                      value={strength}
                      onChange={(e) => setStrength(e.target.value)}
                      placeholder="e.g. 500mg"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="p-df">Dosage Form</label>
                    <select
                      id="p-df"
                      className="select"
                      value={dosageFormId}
                      onChange={(e) => setDosageFormId(e.target.value)}
                      required
                    >
                      {dosageForms.map((df) => (
                        <option key={df.id} value={df.id}>
                          {df.name} (Base: {df.base_unit})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="p-cat">Category</label>
                    <select
                      id="p-cat"
                      className="select"
                      value={categoryId}
                      onChange={(e) => setCategoryId(e.target.value)}
                      required
                    >
                      {categories.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="p-ctrl">Control Class</label>
                    <select
                      id="p-ctrl"
                      className="select"
                      value={controlClass}
                      onChange={(e) => setControlClass(e.target.value as any)}
                    >
                      <option value="OTC">OTC (Over the Counter)</option>
                      <option value="PRESCRIPTION_ONLY">Prescription Only (POM)</option>
                      <option value="CONTROLLED">Controlled Drug (CD)</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="p-pack">Default Pack Name</label>
                    <input
                      id="p-pack"
                      className="input"
                      value={packName}
                      onChange={(e) => setPackName(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="p-upp">Base Units per Pack</label>
                    <input
                      id="p-upp"
                      type="number"
                      min="1"
                      className="input"
                      value={unitsPerPack}
                      onChange={(e) => setUnitsPerPack(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="p-bar">Pack Barcode (Optional)</label>
                    <input
                      id="p-bar"
                      className="input"
                      value={packBarcode}
                      onChange={(e) => setPackBarcode(e.target.value)}
                      placeholder="Scan or enter EAN/UPC"
                    />
                  </div>
                </div>
                <button type="submit" className="btn btn-primary">
                  <PackagePlus size={20} /> Create Product
                </button>
              </form>
            </section>
          )}

          <div className="panel">
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor="cat-search">Search Products by Brand, Generic, SKU, or Barcode</label>
              <div style={{ display: 'flex', gap: 10 }}>
                <input
                  id="cat-search"
                  className="input"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Type medicine name, generic, SKU, or scan barcode..."
                />
                <button type="button" className="btn" onClick={loadAll}>
                  <Search size={20} /> Search
                </button>
              </div>
            </div>
          </div>

          {loading ? (
            <div className="panel">Loading product catalogue...</div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>SKU</th>
                    <th>Medicine & Generic</th>
                    <th>Class</th>
                    <th>Active Packs</th>
                    <th>Barcodes</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {products.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="secondary-text">
                        No products match your search.
                      </td>
                    </tr>
                  ) : (
                    products.map((p) => (
                      <tr key={p.id}>
                        <td>
                          <code>{p.sku}</code>
                        </td>
                        <td>
                          <strong>
                            {p.brand_name} {p.strength}
                          </strong>
                          <div className="secondary-text">
                            {p.generic_name} · {p.dosage_form_name} (Base: {p.base_unit})
                          </div>
                        </td>
                        <td>
                          <span
                            className={`badge ${
                              p.control_class === 'CONTROLLED'
                                ? 'badge-danger'
                                : p.control_class === 'PRESCRIPTION_ONLY'
                                  ? 'badge-warning'
                                  : 'badge-success'
                            }`}
                          >
                            {p.control_class}
                          </span>
                        </td>
                        <td>
                          {p.packs
                            .filter((pk) => pk.is_active)
                            .map((pk) => (
                              <div key={pk.id}>
                                {pk.pack_name}: <strong>{Number(pk.units_per_pack)}</strong>{' '}
                                {p.base_unit}s (v{pk.version})
                              </div>
                            ))}
                        </td>
                        <td>
                          {p.barcodes.map((b) => (
                            <span key={b.id} className="badge" style={{ marginRight: 4 }}>
                              <Barcode size={16} /> {b.barcode}
                            </span>
                          ))}
                        </td>
                        <td>
                          {canManage && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => setPackTarget(p)}
                            >
                              <Layers size={16} /> Add Pack Version
                            </button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {packTarget && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-box">
            <h2>Add Pack Conversion: {packTarget.brand_name}</h2>
            <p className="secondary-text">
              Creating a pack with an existing pack name automatically increments its version while
              preserving historical transaction conversions.
            </p>
            <form onSubmit={handleAddPack}>
              <div className="field">
                <label htmlFor="np-name">Pack Name</label>
                <input
                  id="np-name"
                  className="input"
                  value={newPackName}
                  onChange={(e) => setNewPackName(e.target.value)}
                  placeholder="e.g. Blister Card of 10"
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="np-upp">Base Units per Pack ({packTarget.base_unit})</label>
                <input
                  id="np-upp"
                  type="number"
                  min="1"
                  className="input"
                  value={newPackUnits}
                  onChange={(e) => setNewPackUnits(e.target.value)}
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="np-bar">Barcode (Optional)</label>
                <input
                  id="np-bar"
                  className="input"
                  value={newPackBarcode}
                  onChange={(e) => setNewPackBarcode(e.target.value)}
                />
              </div>
              <div className="modal-actions">
                <button type="button" className="btn" onClick={() => setPackTarget(null)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary">
                  Save Pack Version
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
