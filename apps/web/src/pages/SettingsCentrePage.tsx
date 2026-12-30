import React, { useEffect, useState, useCallback } from 'react';
import { History, Save, RotateCcw, Lock, CheckCircle2, AlertTriangle } from 'lucide-react';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { ConfirmModal } from '../components/ConfirmModal';

interface SettingItem {
  definition: {
    id: string;
    setting_group: string;
    label: string;
    description: string;
    data_type: 'BOOLEAN' | 'INTEGER' | 'DECIMAL' | 'STRING' | 'ENUM' | 'STRING_LIST' | 'JSON';
    allowed_scopes: ('SYSTEM' | 'LOCATION')[];
    allowed_values: string[] | null;
    default_value: unknown;
    edit_permission: string;
    security_sensitive: boolean;
  };
  effective: {
    id: string;
    value: unknown;
    source: 'LOCATION' | 'PARENT_UNIT' | 'SYSTEM' | 'DEFAULT';
    sourceLocationId: string | null;
    version: number;
  };
  hasLocationOverride: boolean;
  canEdit: boolean;
}

interface HistoryRow {
  id: string;
  scope: string;
  old_value: unknown;
  new_value: unknown;
  version: number;
  changed_by_name: string | null;
  changed_by_username: string | null;
  location_name: string | null;
  reason: string;
  changed_at: string;
}

const GROUPS = [
  { key: 'ALL', label: 'All Groups' },
  { key: 'GENERAL', label: 'General' },
  { key: 'WORKFLOW', label: 'Workflow' },
  { key: 'INVENTORY_PRICING', label: 'Inventory & Pricing' },
  { key: 'POS_FINANCE', label: 'POS & Finance' },
  { key: 'SYNC', label: 'Synchronisation' },
  { key: 'TRANSFERS_PRINT_CLOSE', label: 'Transfers, Print & Close' },
];

export const SettingsCentrePage: React.FC = () => {
  const { locations } = useAuth();
  const [group, setGroup] = useState('WORKFLOW');
  const [selectedLocationId, setSelectedLocationId] = useState<string>('');
  const [items, setItems] = useState<SettingItem[]>([]);
  const [configVersion, setConfigVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Edit modal state
  const [editing, setEditing] = useState<SettingItem | null>(null);
  const [draftRaw, setDraftRaw] = useState<string>('');
  const [draftBool, setDraftBool] = useState<boolean>(false);
  const [reason, setReason] = useState('');
  const [saveBusy, setSaveBusy] = useState(false);
  const [confirmSensitive, setConfirmSensitive] = useState(false);

  // History modal state
  const [historySettingId, setHistorySettingId] = useState<string | null>(null);
  const [historyRows, setHistoryRows] = useState<HistoryRow[]>([]);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (selectedLocationId) qs.set('locationId', selectedLocationId);
      if (group !== 'ALL') qs.set('group', group);
      const res = await apiRequest<{ configVersion: number; items: SettingItem[] }>(
        `/api/settings?${qs.toString()}`,
      );
      setItems(res.items);
      setConfigVersion(res.configVersion);
    } catch (err: any) {
      setError(err.message || 'Failed to load settings.');
    } finally {
      setLoading(false);
    }
  }, [group, selectedLocationId]);

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  const openEditor = (item: SettingItem) => {
    setEditing(item);
    setReason('');
    setError('');
    setSuccess('');
    if (item.definition.data_type === 'BOOLEAN') {
      setDraftBool(Boolean(item.effective.value));
    } else if (
      item.definition.data_type === 'JSON' ||
      item.definition.data_type === 'STRING_LIST'
    ) {
      setDraftRaw(JSON.stringify(item.effective.value, null, 2));
    } else {
      setDraftRaw(String(item.effective.value ?? ''));
    }
  };

  const openHistory = async (settingId: string) => {
    setHistorySettingId(settingId);
    setHistoryRows([]);
    try {
      const qs = selectedLocationId ? `?locationId=${selectedLocationId}` : '';
      const res = await apiRequest<{ items: HistoryRow[] }>(
        `/api/settings/${encodeURIComponent(settingId)}/history${qs}`,
      );
      setHistoryRows(res.items);
    } catch (err: any) {
      setError(err.message);
    }
  };

  const parseEditedValue = (): unknown => {
    if (!editing) return null;
    const dt = editing.definition.data_type;
    if (dt === 'BOOLEAN') return draftBool;
    if (dt === 'INTEGER') return Number.parseInt(draftRaw, 10);
    if (dt === 'DECIMAL') return draftRaw.trim();
    if (dt === 'JSON' || dt === 'STRING_LIST') return JSON.parse(draftRaw);
    return draftRaw.trim();
  };

  const commitSave = async () => {
    if (!editing) return;
    setSaveBusy(true);
    setError('');
    try {
      const parsedValue = parseEditedValue();
      const targetScope =
        selectedLocationId && editing.definition.allowed_scopes.includes('LOCATION')
          ? 'LOCATION'
          : 'SYSTEM';

      await apiRequest(`/api/settings/${encodeURIComponent(editing.definition.id)}`, {
        method: 'PUT',
        body: {
          scope: targetScope,
          locationId: targetScope === 'LOCATION' ? selectedLocationId : null,
          value: parsedValue,
          reason,
        },
      });
      setSuccess(`Saved ${editing.definition.id} (${targetScope} scope).`);
      setEditing(null);
      setConfirmSensitive(false);
      await loadSettings();
    } catch (err: any) {
      setError(err.message || 'Could not save setting.');
      setConfirmSensitive(false);
    } finally {
      setSaveBusy(false);
    }
  };

  const handleSaveSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    if (reason.trim().length < 3) {
      setError('Please enter a clear reason (at least 3 characters) for audit history.');
      return;
    }
    try {
      parseEditedValue();
    } catch {
      setError('Invalid JSON or numeric format. Correct the value and try again.');
      return;
    }
    if (editing.definition.security_sensitive) {
      setConfirmSensitive(true);
    } else {
      commitSave();
    }
  };

  const clearOverride = async (item: SettingItem) => {
    if (!selectedLocationId) return;
    const clearReason = window.prompt(
      `Enter reason for removing location override on ${item.definition.id}:`,
      'Revert to inherited hospital policy',
    );
    if (!clearReason || clearReason.trim().length < 3) return;
    try {
      await apiRequest(
        `/api/settings/${encodeURIComponent(item.definition.id)}/override?locationId=${selectedLocationId}`,
        {
          method: 'DELETE',
          body: { reason: clearReason },
        },
      );
      setSuccess(`Removed location override for ${item.definition.id}.`);
      await loadSettings();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const renderValue = (val: unknown) => {
    if (typeof val === 'boolean') {
      return (
        <span className={`badge ${val ? 'badge-success' : 'badge-warning'}`}>
          {val ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
          {val ? 'ON' : 'OFF'}
        </span>
      );
    }
    if (typeof val === 'object' && val !== null) {
      return <code style={{ fontSize: '0.88em' }}>{JSON.stringify(val)}</code>;
    }
    return <strong>{String(val)}</strong>;
  };

  return (
    <div>
      <h1>Settings Centre</h1>
      <p className="secondary-text">
        Central database-backed configuration engine (v{configVersion}). Resolution order: Location →
        Parent Unit → System → Default.
      </p>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      {success && (
        <div className="alert alert-success" role="status">
          <CheckCircle2 size={20} /> {success}
        </div>
      )}

      <div className="panel">
        <div className="form-grid" style={{ alignItems: 'end' }}>
          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="scope-location">Viewing / Editing Scope</label>
            <select
              id="scope-location"
              className="select"
              value={selectedLocationId}
              onChange={(e) => setSelectedLocationId(e.target.value)}
            >
              <option value="">System-wide (Hospital Global)</option>
              {locations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.name} [{loc.type}]
                </option>
              ))}
            </select>
          </div>
          <div className="secondary-text">
            {selectedLocationId
              ? 'Location-scoped settings saved here override parent/system defaults for this location only.'
              : 'System-wide settings apply across all departments unless overridden at a location.'}
          </div>
        </div>
      </div>

      <div className="tabs" role="tablist" aria-label="Setting groups">
        {GROUPS.map((g) => (
          <button
            key={g.key}
            type="button"
            role="tab"
            aria-selected={group === g.key}
            className={`tab-btn${group === g.key ? ' active' : ''}`}
            onClick={() => setGroup(g.key)}
          >
            {g.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="panel">Loading configuration definitions...</div>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Setting</th>
                <th>Effective Value</th>
                <th>Source</th>
                <th>Scope</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const canEditThisScope =
                  item.canEdit &&
                  (!selectedLocationId || item.definition.allowed_scopes.includes('LOCATION'));
                return (
                  <tr key={item.definition.id}>
                    <td>
                      <div style={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
                        {item.definition.security_sensitive && (
                          <Lock size={16} color="#92400E" aria-label="Security-sensitive setting" />
                        )}
                        {item.definition.label}
                      </div>
                      <div className="secondary-text">
                        <code>{item.definition.id}</code> — {item.definition.description}
                      </div>
                    </td>
                    <td>{renderValue(item.effective.value)}</td>
                    <td>
                      <span
                        className={`badge ${
                          item.effective.source === 'LOCATION'
                            ? 'badge-primary'
                            : item.effective.source === 'PARENT_UNIT'
                              ? 'badge-warning'
                              : ''
                        }`}
                      >
                        {item.effective.source}
                      </span>
                    </td>
                    <td>{item.definition.allowed_scopes.includes('LOCATION') ? 'Location' : 'System'}</td>
                    <td>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={!canEditThisScope}
                          onClick={() => openEditor(item)}
                          title={
                            !item.canEdit
                              ? `Requires permission: ${item.definition.edit_permission}`
                              : !canEditThisScope
                                ? 'This setting is System-wide only. Switch scope to System-wide to edit.'
                                : 'Edit setting'
                          }
                        >
                          Edit
                        </button>
                        {item.hasLocationOverride && item.canEdit && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => clearOverride(item)}
                            title="Revert to inherited value"
                          >
                            <RotateCcw size={16} /> Reset
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => openHistory(item.definition.id)}
                        >
                          <History size={16} /> History
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {editing && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="edit-setting-title">
          <div className="modal-box">
            <h2 id="edit-setting-title">Edit {editing.definition.label}</h2>
            <p className="secondary-text">
              <code>{editing.definition.id}</code> · Type: {editing.definition.data_type} · Scope:{' '}
              {selectedLocationId && editing.definition.allowed_scopes.includes('LOCATION')
                ? 'LOCATION OVERRIDE'
                : 'SYSTEM GLOBAL'}
            </p>

            <form onSubmit={handleSaveSubmit}>
              {editing.definition.data_type === 'BOOLEAN' ? (
                <div className="field">
                  <label>Policy Value</label>
                  <div style={{ display: 'flex', gap: 12 }}>
                    <button
                      type="button"
                      className={`btn ${draftBool ? 'btn-primary' : ''}`}
                      onClick={() => setDraftBool(true)}
                    >
                      ON (Enabled)
                    </button>
                    <button
                      type="button"
                      className={`btn ${!draftBool ? 'btn-primary' : ''}`}
                      onClick={() => setDraftBool(false)}
                    >
                      OFF (Disabled)
                    </button>
                  </div>
                </div>
              ) : editing.definition.data_type === 'ENUM' ? (
                <div className="field">
                  <label htmlFor="setting-enum">Policy Value</label>
                  <select
                    id="setting-enum"
                    className="select"
                    value={draftRaw}
                    onChange={(e) => setDraftRaw(e.target.value)}
                  >
                    {(editing.definition.allowed_values || []).map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </select>
                </div>
              ) : editing.definition.data_type === 'JSON' ||
                editing.definition.data_type === 'STRING_LIST' ? (
                <div className="field">
                  <label htmlFor="setting-json">JSON Value</label>
                  <textarea
                    id="setting-json"
                    className="textarea"
                    rows={6}
                    value={draftRaw}
                    onChange={(e) => setDraftRaw(e.target.value)}
                    style={{ fontFamily: 'monospace' }}
                  />
                </div>
              ) : (
                <div className="field">
                  <label htmlFor="setting-val">Value</label>
                  <input
                    id="setting-val"
                    className="input"
                    value={draftRaw}
                    onChange={(e) => setDraftRaw(e.target.value)}
                    required
                  />
                </div>
              )}

              <div className="field">
                <label htmlFor="setting-reason">Reason for Change (Required for Audit)</label>
                <input
                  id="setting-reason"
                  className="input"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g., Approved by Pharmacy Committee memo #2026-12"
                  required
                />
              </div>

              <div className="modal-actions">
                <button
                  type="button"
                  className="btn"
                  onClick={() => setEditing(null)}
                  disabled={saveBusy}
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={saveBusy}>
                  <Save size={20} /> {saveBusy ? 'Saving...' : 'Save Setting'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmModal
        open={confirmSensitive}
        title="Confirm Security-Sensitive Policy Change"
        summary={`You are changing security-sensitive setting ${editing?.definition.id}. This takes effect immediately across dependent modules and is permanently recorded in the audit log.`}
        confirmLabel="Confirm & Apply Policy"
        busy={saveBusy}
        onConfirm={commitSave}
        onCancel={() => setConfirmSensitive(false)}
      />

      {historySettingId && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="hist-title">
          <div className="modal-box" style={{ maxWidth: 820 }}>
            <h2 id="hist-title">Setting History: {historySettingId}</h2>
            {historyRows.length === 0 ? (
              <p className="secondary-text">No changes recorded yet — currently using default value.</p>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>User</th>
                      <th>Scope</th>
                      <th>Old → New</th>
                      <th>Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {historyRows.map((h) => (
                      <tr key={h.id}>
                        <td>{new Date(h.changed_at).toLocaleString()}</td>
                        <td>{h.changed_by_name || h.changed_by_username || 'SYSTEM'}</td>
                        <td>{h.location_name ? `Location: ${h.location_name}` : h.scope}</td>
                        <td>
                          <code>{JSON.stringify(h.old_value)}</code> →{' '}
                          <code>{JSON.stringify(h.new_value)}</code>
                        </td>
                        <td>{h.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="modal-actions">
              <button type="button" className="btn btn-primary" onClick={() => setHistorySettingId(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
