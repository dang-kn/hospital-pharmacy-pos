import React, { useEffect, useState, useCallback } from 'react';
import { MonitorSmartphone, CheckCircle2, Clock, XCircle } from 'lucide-react';
import { PERMISSIONS } from '@pharmacy/shared';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { ConfirmModal } from '../components/ConfirmModal';

interface DeviceRow {
  id: string;
  device_code: string;
  name: string;
  location_id: string;
  location_name: string;
  location_code: string;
  status: 'PENDING' | 'APPROVED' | 'REVOKED';
  receipt_block_prefix: string;
  receipt_next_seq: string | number;
  created_at: string;
}

export const DevicesPage: React.FC = () => {
  const { locations, hasPermission } = useAuth();
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [name, setName] = useState('');
  const [locationId, setLocationId] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<DeviceRow | null>(null);

  const canRegister = hasPermission(PERMISSIONS.DEVICES_REGISTER);
  const canApprove = hasPermission(PERMISSIONS.DEVICES_APPROVE);

  const loadDevices = useCallback(async () => {
    setError('');
    try {
      const res = await apiRequest<{ items: DeviceRow[] }>('/api/devices');
      setDevices(res.items);
    } catch (err: any) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    loadDevices();
  }, [loadDevices]);

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    setBusy(true);
    try {
      const fingerprint = `${navigator.platform}-${window.screen.width}x${window.screen.height}-${Date.now()}`;
      const res = await apiRequest<{ device: DeviceRow; offlineToken: string }>('/api/devices', {
        method: 'POST',
        body: { name, locationId, publicFingerprint: fingerprint },
      });
      setSuccess(
        `Registered device ${res.device.device_code} (${res.device.status}). Offline receipt block: ${res.device.receipt_block_prefix}.`,
      );
      setName('');
      await loadDevices();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleApprove = async (id: string) => {
    setError('');
    try {
      await apiRequest(`/api/devices/${id}/approve`, { method: 'POST' });
      setSuccess('Device approved for online and offline sync operations.');
      await loadDevices();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const confirmRevoke = async () => {
    if (!revokeTarget) return;
    setBusy(true);
    try {
      await apiRequest(`/api/devices/${revokeTarget.id}/revoke`, {
        method: 'POST',
        body: { reason: 'Revoked via Devices admin screen' },
      });
      setSuccess(`Revoked device ${revokeTarget.device_code}.`);
      setRevokeTarget(null);
      await loadDevices();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <h1>Registered Workstation Devices</h1>
      <p className="secondary-text">
        Device identity and collision-free offline receipt number blocks are governed by{' '}
        <code>SYNC.DEVICE_REGISTRATION</code>.
      </p>

      {error && <div className="alert alert-error">{error}</div>}
      {success && (
        <div className="alert alert-success">
          <CheckCircle2 size={20} /> {success}
        </div>
      )}

      {canRegister && (
        <section className="panel">
          <h2>Register Workstation / POS Terminal</h2>
          <form onSubmit={handleRegister}>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="dev-name">Workstation Name</label>
                <input
                  id="dev-name"
                  className="input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. OPD Counter 1 POS"
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="dev-loc">Assigned Location</label>
                <select
                  id="dev-loc"
                  className="select"
                  value={locationId}
                  onChange={(e) => setLocationId(e.target.value)}
                  required
                >
                  <option value="">Select location...</option>
                  {locations
                    .filter((l) => l.is_active)
                    .map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name} ({l.type})
                      </option>
                    ))}
                </select>
              </div>
            </div>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              <MonitorSmartphone size={20} /> {busy ? 'Registering...' : 'Register Device'}
            </button>
          </form>
        </section>
      )}

      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Device Code</th>
              <th>Name</th>
              <th>Location</th>
              <th>Offline Receipt Block</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {devices.length === 0 ? (
              <tr>
                <td colSpan={6} className="secondary-text">
                  No workstation devices registered yet.
                </td>
              </tr>
            ) : (
              devices.map((d) => (
                <tr key={d.id}>
                  <td>
                    <code>{d.device_code}</code>
                  </td>
                  <td>
                    <strong>{d.name}</strong>
                  </td>
                  <td>{d.location_name}</td>
                  <td>
                    <code>{d.receipt_block_prefix}</code> (next #{d.receipt_next_seq})
                  </td>
                  <td>
                    <span
                      className={`badge ${
                        d.status === 'APPROVED'
                          ? 'badge-success'
                          : d.status === 'PENDING'
                            ? 'badge-warning'
                            : 'badge-danger'
                      }`}
                    >
                      {d.status === 'APPROVED' ? (
                        <CheckCircle2 size={16} />
                      ) : d.status === 'PENDING' ? (
                        <Clock size={16} />
                      ) : (
                        <XCircle size={16} />
                      )}
                      {d.status}
                    </span>
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 8 }}>
                      {canApprove && d.status === 'PENDING' && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => handleApprove(d.id)}
                        >
                          Approve
                        </button>
                      )}
                      {canApprove && d.status !== 'REVOKED' && (
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          onClick={() => setRevokeTarget(d)}
                        >
                          Revoke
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

      <ConfirmModal
        open={Boolean(revokeTarget)}
        title="Revoke Workstation Device"
        summary={`Revoking ${revokeTarget?.device_code} (${revokeTarget?.name}) immediately blocks it from synchronising offline transactions.`}
        confirmLabel="Revoke Device"
        danger
        busy={busy}
        onConfirm={confirmRevoke}
        onCancel={() => setRevokeTarget(null)}
      />
    </div>
  );
};
