import React, { useEffect, useState, useCallback } from 'react';
import { ShieldCheck, AlertTriangle, CheckCircle2, RefreshCw } from 'lucide-react';
import { PERMISSIONS } from '@pharmacy/shared';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';

interface AuditRow {
  seq: number | string;
  id: string;
  occurred_at: string;
  actor_username: string;
  actor_roles: string[];
  action: string;
  entity_type: string;
  entity_id: string | null;
  outcome: 'SUCCESS' | 'DENIED' | 'FAILURE';
  metadata: Record<string, unknown>;
}

export const AuditLogPage: React.FC = () => {
  const { hasPermission } = useAuth();
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [total, setTotal] = useState(0);
  const [outcomeFilter, setOutcomeFilter] = useState('');
  const [entityFilter, setEntityFilter] = useState('');
  const [verifyResult, setVerifyResult] = useState<{
    valid: boolean;
    totalChecked: number;
    brokenAtSeq?: number;
  } | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ limit: '50' });
      if (outcomeFilter) qs.set('outcome', outcomeFilter);
      if (entityFilter) qs.set('entityType', entityFilter);
      const res = await apiRequest<{ items: AuditRow[]; total: number }>(`/api/audit?${qs.toString()}`);
      setRows(res.items);
      setTotal(res.total);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [outcomeFilter, entityFilter]);

  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  const verifyIntegrity = async () => {
    setError('');
    try {
      const res = await apiRequest<{ valid: boolean; totalChecked: number; brokenAtSeq?: number }>(
        '/api/audit/verify',
      );
      setVerifyResult(res);
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <div>
      <h1>Tamper-Evident Audit Log</h1>
      <p className="secondary-text">
        Append-only database log ({total} total entries) protected by PostgreSQL immutability
        triggers and SHA-256 hash chaining.
      </p>

      {error && <div className="alert alert-error">{error}</div>}

      {verifyResult && (
        <div className={`alert ${verifyResult.valid ? 'alert-success' : 'alert-error'}`}>
          {verifyResult.valid ? <CheckCircle2 size={22} /> : <AlertTriangle size={22} />}
          <span>
            {verifyResult.valid
              ? `Integrity verified: all ${verifyResult.totalChecked} audit entries form an unbroken cryptographic chain.`
              : `Tampering detected at sequence #${verifyResult.brokenAtSeq}!`}
          </span>
        </div>
      )}

      <div className="panel">
        <div className="form-grid" style={{ alignItems: 'end' }}>
          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="audit-outcome">Outcome Filter</label>
            <select
              id="audit-outcome"
              className="select"
              value={outcomeFilter}
              onChange={(e) => setOutcomeFilter(e.target.value)}
            >
              <option value="">All Outcomes</option>
              <option value="SUCCESS">SUCCESS</option>
              <option value="DENIED">DENIED</option>
              <option value="FAILURE">FAILURE</option>
            </select>
          </div>
          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="audit-entity">Entity Type</label>
            <select
              id="audit-entity"
              className="select"
              value={entityFilter}
              onChange={(e) => setEntityFilter(e.target.value)}
            >
              <option value="">All Entities</option>
              <option value="setting_value">setting_value</option>
              <option value="session">session</option>
              <option value="user">user</option>
              <option value="role">role</option>
              <option value="location">location</option>
              <option value="device">device</option>
              <option value="http_endpoint">http_endpoint</option>
            </select>
          </div>
          <div style={{ display: 'flex', gap: 10 }}>
            <button type="button" className="btn" onClick={loadLogs}>
              <RefreshCw size={18} /> Refresh
            </button>
            {hasPermission(PERMISSIONS.AUDIT_VERIFY) && (
              <button type="button" className="btn btn-primary" onClick={verifyIntegrity}>
                <ShieldCheck size={20} /> Verify Hash Chain
              </button>
            )}
          </div>
        </div>
      </div>

      {loading ? (
        <div className="panel">Loading audit trail...</div>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Seq</th>
                <th>Timestamp</th>
                <th>Actor</th>
                <th>Action</th>
                <th>Entity</th>
                <th>Outcome</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="tabular-num">#{r.seq}</td>
                  <td>{new Date(r.occurred_at).toLocaleString()}</td>
                  <td>
                    <strong>{r.actor_username}</strong>
                  </td>
                  <td>
                    <code>{r.action}</code>
                  </td>
                  <td>
                    {r.entity_type}
                    {r.entity_id ? ` (${r.entity_id})` : ''}
                  </td>
                  <td>
                    <span
                      className={`badge ${
                        r.outcome === 'SUCCESS'
                          ? 'badge-success'
                          : r.outcome === 'DENIED'
                            ? 'badge-warning'
                            : 'badge-danger'
                      }`}
                    >
                      {r.outcome}
                    </span>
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
