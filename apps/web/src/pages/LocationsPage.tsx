import React, { useState } from 'react';
import { Plus, CheckCircle2, XCircle } from 'lucide-react';
import { PERMISSIONS } from '@pharmacy/shared';
import { apiRequest } from '../api/client';
import { useAuth, LocationItem } from '../context/AuthContext';

export const LocationsPage: React.FC = () => {
  const { locations, refreshLocations, hasPermission } = useAuth();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [type, setType] = useState('DISPENSARY');
  const [parentId, setParentId] = useState('');
  const [building, setBuilding] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);

  const [policyCheck, setPolicyCheck] = useState<{
    locName: string;
    allowed: boolean;
    reason?: string | null;
    sources: LocationItem[];
  } | null>(null);

  const canManage = hasPermission(PERMISSIONS.LOCATIONS_MANAGE);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    setBusy(true);
    try {
      await apiRequest('/api/locations', {
        method: 'POST',
        body: { code, name, type, parentId: parentId || null, building },
      });
      setSuccess(`Created location ${name} (${code.toUpperCase()}).`);
      setCode('');
      setName('');
      setBuilding('');
      await refreshLocations();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const toggleActive = async (loc: LocationItem) => {
    setError('');
    try {
      await apiRequest(`/api/locations/${loc.id}`, {
        method: 'PATCH',
        body: { isActive: !loc.is_active },
      });
      await refreshLocations();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const checkSupplyPolicy = async (loc: LocationItem) => {
    setError('');
    try {
      const res = await apiRequest<{ allowed: boolean; reason?: string; sources: LocationItem[] }>(
        `/api/locations/${loc.id}/supply-sources`,
      );
      setPolicyCheck({ locName: loc.name, ...res });
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <div>
      <h1>Hospital Locations & Stock Hierarchy</h1>
      <p className="secondary-text">
        Structure: Hospital → Main Store & Pharmacy Units → Dispensaries and Wards. Every location
        holds independent stock and inherits settings from its parent unit.
      </p>

      {error && <div className="alert alert-error">{error}</div>}
      {success && (
        <div className="alert alert-success">
          <CheckCircle2 size={20} /> {success}
        </div>
      )}

      {policyCheck && (
        <div className={`alert ${policyCheck.allowed ? 'alert-success' : 'alert-warning'}`}>
          <div>
            <strong>Supply Policy Check for {policyCheck.locName}:</strong>{' '}
            {policyCheck.allowed
              ? `Allowed supply sources: ${policyCheck.sources.map((s) => s.name).join(', ') || 'None'}`
              : policyCheck.reason}
          </div>
        </div>
      )}

      {canManage && (
        <section className="panel">
          <h2>Add Physical Location</h2>
          <form onSubmit={handleCreate}>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="loc-code">Location Code</label>
                <input
                  id="loc-code"
                  className="input"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="e.g. DISP-OPD-2"
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="loc-name">Location Name</label>
                <input
                  id="loc-name"
                  className="input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Paediatrics Dispensary"
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="loc-type">Type</label>
                <select
                  id="loc-type"
                  className="select"
                  value={type}
                  onChange={(e) => setType(e.target.value)}
                >
                  <option value="MAIN_STORE">MAIN_STORE</option>
                  <option value="UNIT">UNIT (Pharmacy Department)</option>
                  <option value="DISPENSARY">DISPENSARY (Selling Point)</option>
                  <option value="WARD">WARD (Ward Store)</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="loc-parent">Parent Location</label>
                <select
                  id="loc-parent"
                  className="select"
                  value={parentId}
                  onChange={(e) => setParentId(e.target.value)}
                >
                  <option value="">None / Hospital Root</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} ({l.type})
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="loc-bldg">Building / Wing</label>
                <input
                  id="loc-bldg"
                  className="input"
                  value={building}
                  onChange={(e) => setBuilding(e.target.value)}
                  placeholder="e.g. Outpatient Wing"
                />
              </div>
            </div>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              <Plus size={20} /> {busy ? 'Creating...' : 'Add Location'}
            </button>
          </form>
        </section>
      )}

      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Code</th>
              <th>Name</th>
              <th>Type</th>
              <th>Parent</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {locations.map((loc) => (
              <tr key={loc.id}>
                <td>
                  <code>{loc.code}</code>
                </td>
                <td>
                  <strong>{loc.name}</strong>
                  {loc.building && <div className="secondary-text">{loc.building}</div>}
                </td>
                <td>{loc.type}</td>
                <td>{loc.parent_name || '—'}</td>
                <td>
                  <span className={`badge ${loc.is_active ? 'badge-success' : 'badge-danger'}`}>
                    {loc.is_active ? <CheckCircle2 size={16} /> : <XCircle size={16} />}
                    {loc.is_active ? 'Active' : 'Inactive'}
                  </span>
                </td>
                <td>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {['UNIT', 'DISPENSARY', 'WARD'].includes(loc.type) && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => checkSupplyPolicy(loc)}
                      >
                        Check Supply Policy
                      </button>
                    )}
                    {canManage && loc.type !== 'HOSPITAL' && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => toggleActive(loc)}
                      >
                        {loc.is_active ? 'Deactivate' : 'Activate'}
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
