import React, { useEffect, useState, useCallback } from 'react';
import { ClipboardCheck, AlertTriangle, CheckCircle2, RefreshCw } from 'lucide-react';
import { PERMISSIONS } from '@pharmacy/shared';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';

export const ControlPage: React.FC = () => {
  const { locations, user, hasPermission } = useAuth();
  const [tab, setTab] = useState<'COUNTS' | 'EXPIRY' | 'SYNC_CONFLICTS'>('COUNTS');
  const [counts, setCounts] = useState<any[]>([]);
  const [expiry, setExpiry] = useState<any[]>([]);
  const [conflicts, setConflicts] = useState<any[]>([]);
  const [locId, setLocId] = useState(user?.activeLocationId || '');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const loadAll = useCallback(async () => {
    setError('');
    try {
      const [cRes, eRes, sRes] = await Promise.all([
        apiRequest<{ items: any[] }>('/api/control/stock-counts'),
        apiRequest<{ items: any[] }>('/api/control/expiry-monitor'),
        apiRequest<{ items: any[] }>('/api/sync/conflicts'),
      ]);
      setCounts(cRes.items);
      setExpiry(eRes.items);
      setConflicts(sRes.items);
    } catch (err: any) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleStartCount = async () => {
    if (!locId) return;
    setError('');
    try {
      const c = await apiRequest<any>('/api/control/stock-counts', {
        method: 'POST',
        body: { locationId: locId, countType: 'FULL', notes: 'Scheduled departmental stocktake' },
      });
      setSuccess(`Started stock count ${c.count_number} (${c.is_blind ? 'Blind Count' : 'Open Count'}).`);
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleResolveConflict = async (id: string) => {
    const notes = window.prompt('Enter supervisor resolution notes for this offline exception:');
    if (!notes || notes.trim().length < 3) return;
    try {
      await apiRequest(`/api/sync/conflicts/${id}/resolve`, {
        method: 'POST',
        body: { resolutionNotes: notes },
      });
      setSuccess('Offline sync conflict resolved.');
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <div>
      <h1>Stock Control, Expiry & Sync Reconciliation</h1>
      <p className="secondary-text">
        Departmental blind stocktakes, near-expiry alerts, and offline POS exception reconciliation.
      </p>

      {error && <div className="alert alert-error">{error}</div>}
      {success && (
        <div className="alert alert-success">
          <CheckCircle2 size={20} /> {success}
        </div>
      )}

      <div className="tabs">
        <button type="button" className={`tab-btn${tab === 'COUNTS' ? ' active' : ''}`} onClick={() => setTab('COUNTS')}>
          Stocktakes ({counts.length})
        </button>
        <button type="button" className={`tab-btn${tab === 'EXPIRY' ? ' active' : ''}`} onClick={() => setTab('EXPIRY')}>
          Expiry Monitor ({expiry.length})
        </button>
        <button
          type="button"
          className={`tab-btn${tab === 'SYNC_CONFLICTS' ? ' active' : ''}`}
          onClick={() => setTab('SYNC_CONFLICTS')}
        >
          Offline Sync Conflicts ({conflicts.filter((c) => c.status === 'OPEN').length} Open)
        </button>
      </div>

      {tab === 'COUNTS' && (
        <>
          {hasPermission(PERMISSIONS.STOCKCOUNT_ENTER) && (
            <div className="panel" style={{ display: 'flex', gap: 12, alignItems: 'end', flexWrap: 'wrap' }}>
              <div className="field" style={{ marginBottom: 0, minWidth: 260 }}>
                <label htmlFor="cnt-loc">Stocktake Location</label>
                <select id="cnt-loc" className="select" value={locId} onChange={(e) => setLocId(e.target.value)}>
                  {locations.filter((l) => l.type !== 'HOSPITAL').map((l) => (
                    <option key={l.id} value={l.id}>{l.name} ({l.type})</option>
                  ))}
                </select>
              </div>
              <button type="button" className="btn btn-primary" onClick={handleStartCount}>
                <ClipboardCheck size={20} /> Start New Stocktake
              </button>
              <button type="button" className="btn" onClick={loadAll}>
                <RefreshCw size={18} /> Refresh
              </button>
            </div>
          )}

          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>Count No</th><th>Location</th><th>Type</th><th>Blind</th><th>Status</th></tr></thead>
              <tbody>
                {counts.map((c) => (
                  <tr key={c.id}>
                    <td><code>{c.count_number}</code></td>
                    <td><strong>{c.location_name}</strong></td>
                    <td>{c.count_type}</td>
                    <td>{c.is_blind ? 'Yes (Blind)' : 'No'}</td>
                    <td><span className="badge badge-warning">{c.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'EXPIRY' && (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr><th>Location</th><th>Medication</th><th>Batch</th><th>Expiry</th><th className="tabular-num">Days Left</th><th className="tabular-num">Qty</th></tr>
            </thead>
            <tbody>
              {expiry.map((e, i) => (
                <tr key={i}>
                  <td>{e.location_name}</td>
                  <td><strong>{e.brand_name} {e.strength}</strong></td>
                  <td><code>{e.lot_number}</code></td>
                  <td>{String(e.expiry_date).slice(0, 10)}</td>
                  <td className="tabular-num">
                    <span className={`badge ${Number(e.days_remaining) <= 30 ? 'badge-danger' : 'badge-warning'}`}>
                      <AlertTriangle size={14} /> {e.days_remaining}d
                    </span>
                  </td>
                  <td className="tabular-num">{Number(e.quantity_base)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'SYNC_CONFLICTS' && (
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th>Device</th><th>Location</th><th>Type</th><th>Status</th><th>Details</th><th>Action</th></tr></thead>
            <tbody>
              {conflicts.map((c) => (
                <tr key={c.id}>
                  <td><code>{c.device_code}</code></td>
                  <td>{c.location_name}</td>
                  <td><span className="badge badge-danger">{c.conflict_type}</span></td>
                  <td><span className={`badge ${c.status === 'OPEN' ? 'badge-warning' : 'badge-success'}`}>{c.status}</span></td>
                  <td><code>{JSON.stringify(c.details)}</code></td>
                  <td>
                    {c.status === 'OPEN' && hasPermission(PERMISSIONS.SYNC_CONFLICT_RESOLVE) && (
                      <button type="button" className="btn btn-sm" onClick={() => handleResolveConflict(c.id)}>
                        Resolve
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
