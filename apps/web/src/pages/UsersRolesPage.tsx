import React, { useEffect, useState, useCallback } from 'react';
import { UserPlus, Shield, CheckCircle2 } from 'lucide-react';
import { PERMISSIONS } from '@pharmacy/shared';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';

interface UserRow {
  id: string;
  username: string;
  full_name: string;
  email: string | null;
  is_active: boolean;
  assignments: Array<{
    roleCode: string;
    roleName: string;
    locationId: string | null;
    locationName: string | null;
  }>;
}

interface RoleRow {
  id: string;
  code: string;
  name: string;
  description: string;
  permissions: string[];
}

interface PermCatalogItem {
  code: string;
  module: string;
  description: string;
}

export const UsersRolesPage: React.FC = () => {
  const { locations, hasPermission } = useAuth();
  const [tab, setTab] = useState<'USERS' | 'ROLES'>('USERS');
  const [users, setUsers] = useState<UserRow[]>([]);
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [catalog, setCatalog] = useState<PermCatalogItem[]>([]);
  const [selectedRoleCode, setSelectedRoleCode] = useState('UH');
  const [draftPerms, setDraftPerms] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);

  // Create user form
  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [roleCode, setRoleCode] = useState('DO');
  const [roleLocId, setRoleLocId] = useState('');

  const canManageUsers = hasPermission(PERMISSIONS.USERS_MANAGE);
  const canManageRoles = hasPermission(PERMISSIONS.ROLES_MANAGE);

  const loadData = useCallback(async () => {
    setError('');
    try {
      const [uRes, rRes] = await Promise.all([
        hasPermission(PERMISSIONS.USERS_VIEW)
          ? apiRequest<{ items: UserRow[] }>('/api/users')
          : Promise.resolve({ items: [] }),
        hasPermission(PERMISSIONS.ROLES_VIEW)
          ? apiRequest<{ roles: RoleRow[]; permissionCatalog: PermCatalogItem[] }>('/api/roles')
          : Promise.resolve({ roles: [], permissionCatalog: [] }),
      ]);
      setUsers(uRes.items);
      setRoles(rRes.roles);
      setCatalog(rRes.permissionCatalog);
      const activeRole = rRes.roles.find((r) => r.code === selectedRoleCode) || rRes.roles[0];
      if (activeRole) {
        setSelectedRoleCode(activeRole.code);
        setDraftPerms(new Set(activeRole.permissions));
      }
    } catch (err: any) {
      setError(err.message);
    }
  }, [hasPermission, selectedRoleCode]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleSelectRole = (code: string) => {
    setSelectedRoleCode(code);
    const found = roles.find((r) => r.code === code);
    setDraftPerms(new Set(found?.permissions || []));
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    setBusy(true);
    try {
      await apiRequest('/api/users', {
        method: 'POST',
        body: {
          username,
          fullName,
          email: email || undefined,
          password,
          defaultLocationId: roleLocId || null,
          roles: [{ roleCode, locationId: roleLocId || null }],
        },
      });
      setSuccess(`Created user ${username} with role ${roleCode}.`);
      setUsername('');
      setFullName('');
      setEmail('');
      setPassword('');
      await loadData();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const togglePerm = (code: string) => {
    setDraftPerms((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  };

  const saveRolePerms = async () => {
    setError('');
    setSuccess('');
    setBusy(true);
    try {
      await apiRequest(`/api/roles/${selectedRoleCode}/permissions`, {
        method: 'PUT',
        body: { permissions: Array.from(draftPerms) },
      });
      setSuccess(`Updated permissions for role ${selectedRoleCode}.`);
      await loadData();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <h1>Users, Roles & Server-Enforced RBAC</h1>
      <p className="secondary-text">
        Permissions are scoped by operation and location and strictly enforced by the server.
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
          className={`tab-btn${tab === 'USERS' ? ' active' : ''}`}
          onClick={() => setTab('USERS')}
        >
          Users ({users.length})
        </button>
        <button
          type="button"
          className={`tab-btn${tab === 'ROLES' ? ' active' : ''}`}
          onClick={() => setTab('ROLES')}
        >
          Role Permission Matrix ({roles.length})
        </button>
      </div>

      {tab === 'USERS' && (
        <>
          {canManageUsers && (
            <section className="panel">
              <h2>Create Staff Account</h2>
              <form onSubmit={handleCreateUser}>
                <div className="form-grid">
                  <div className="field">
                    <label htmlFor="u-name">Username</label>
                    <input
                      id="u-name"
                      className="input"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      required
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="u-full">Full Name</label>
                    <input
                      id="u-full"
                      className="input"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      required
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="u-email">Email</label>
                    <input
                      id="u-email"
                      type="email"
                      className="input"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="u-pass">Initial Password (min 8 chars)</label>
                    <input
                      id="u-pass"
                      type="password"
                      className="input"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      minLength={8}
                      required
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="u-role">Role</label>
                    <select
                      id="u-role"
                      className="select"
                      value={roleCode}
                      onChange={(e) => setRoleCode(e.target.value)}
                    >
                      {roles.map((r) => (
                        <option key={r.code} value={r.code}>
                          {r.code} — {r.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="u-loc">Location Scope</label>
                    <select
                      id="u-loc"
                      className="select"
                      value={roleLocId}
                      onChange={(e) => setRoleLocId(e.target.value)}
                    >
                      <option value="">All Hospital Locations (Global)</option>
                      {locations.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.name} ({l.type})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  <UserPlus size={20} /> {busy ? 'Creating...' : 'Create User'}
                </button>
              </form>
            </section>
          )}

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Username</th>
                  <th>Full Name</th>
                  <th>Role Assignments & Location Scope</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id}>
                    <td>
                      <code>{u.username}</code>
                    </td>
                    <td>
                      <strong>{u.full_name}</strong>
                      {u.email && <div className="secondary-text">{u.email}</div>}
                    </td>
                    <td>
                      {u.assignments.map((a, idx) => (
                        <span key={idx} className="badge" style={{ marginRight: 6, marginBottom: 4 }}>
                          {a.roleCode} · {a.locationName || 'Hospital-wide'}
                        </span>
                      ))}
                    </td>
                    <td>
                      <span className={`badge ${u.is_active ? 'badge-success' : 'badge-danger'}`}>
                        {u.is_active ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'ROLES' && (
        <section className="panel">
          <div className="panel-header">
            <div className="field" style={{ marginBottom: 0, minWidth: 320 }}>
              <label htmlFor="role-select">Select Role to Inspect / Edit</label>
              <select
                id="role-select"
                className="select"
                value={selectedRoleCode}
                onChange={(e) => handleSelectRole(e.target.value)}
              >
                {roles.map((r) => (
                  <option key={r.code} value={r.code}>
                    {r.code} — {r.name}
                  </option>
                ))}
              </select>
            </div>
            {canManageRoles && (
              <button type="button" className="btn btn-primary" onClick={saveRolePerms} disabled={busy}>
                <Shield size={20} /> {busy ? 'Saving...' : `Save ${selectedRoleCode} Permissions`}
              </button>
            )}
          </div>

          <p className="secondary-text">
            {roles.find((r) => r.code === selectedRoleCode)?.description}
          </p>

          <div className="form-grid">
            {catalog.map((perm) => (
              <label
                key={perm.code}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '10px 12px',
                  border: '2px solid #6B7280',
                  borderRadius: 6,
                  cursor: canManageRoles ? 'pointer' : 'default',
                }}
              >
                <input
                  type="checkbox"
                  checked={draftPerms.has(perm.code)}
                  disabled={!canManageRoles}
                  onChange={() => togglePerm(perm.code)}
                  style={{ width: 22, height: 22 }}
                />
                <span>
                  <strong style={{ display: 'block' }}>{perm.code}</strong>
                  <span className="secondary-text">{perm.description}</span>
                </span>
              </label>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
