import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, Sliders, Building2, Users, MonitorSmartphone, ShieldCheck, Pill, Boxes } from 'lucide-react';
import { PERMISSIONS } from '@pharmacy/shared';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';

interface HealthPayload {
  status: string;
  dbDriver: string;
  configVersion: number;
  hospitalName: string;
  timestamp: string;
}

export const DashboardPage: React.FC = () => {
  const { user, locations, hasPermission } = useAuth();
  const [health, setHealth] = useState<HealthPayload | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    apiRequest<HealthPayload>('/api/health')
      .then(setHealth)
      .catch((err) => setError(err.message));
  }, []);

  const currentLoc = locations.find((l) => l.id === user?.activeLocationId);

  return (
    <div>
      <h1>Pharmacy Operations Home</h1>
      <p className="secondary-text">
        Welcome, <strong>{user?.fullName}</strong>. Active location:{' '}
        <strong>{currentLoc ? `${currentLoc.name} (${currentLoc.code})` : 'Hospital-wide'}</strong>.
      </p>

      {error && <div className="alert alert-error">{error}</div>}

      <div className="kpi-grid">
        <div className="kpi-box">
          <div className="kpi-label">System Status</div>
          <div className="kpi-value" style={{ color: '#166534', display: 'flex', alignItems: 'center', gap: 8 }}>
            <CheckCircle2 size={26} />
            {health?.status === 'ok' ? 'Operational' : 'Checking...'}
          </div>
          <div className="secondary-text">DB Engine: {health?.dbDriver || '—'}</div>
        </div>

        <div className="kpi-box">
          <div className="kpi-label">Active Locations</div>
          <div className="kpi-value">{locations.filter((l) => l.is_active).length}</div>
          <div className="secondary-text">Multi-department hierarchy</div>
        </div>

        <div className="kpi-box">
          <div className="kpi-label">Config Version</div>
          <div className="kpi-value">v{health?.configVersion ?? '—'}</div>
          <div className="secondary-text">Database-backed policy engine</div>
        </div>

        <div className="kpi-box">
          <div className="kpi-label">Assigned Roles</div>
          <div className="kpi-value">{user?.roles.join(', ')}</div>
          <div className="secondary-text">{user?.permissions.length ?? 0} active permissions</div>
        </div>
      </div>

      <section className="panel">
        <div className="panel-header">
          <h2 style={{ margin: 0 }}>Operational & Governance Modules</h2>
          <span className="badge badge-success">
            <CheckCircle2 size={18} /> Phase 1 Active
          </span>
        </div>

        <div className="form-grid">
          {hasPermission(PERMISSIONS.INVENTORY_VIEW) && (
            <div className="kpi-box">
              <h3>Inventory & Ledger</h3>
              <p className="secondary-text">
                Inspect batch balances, immutable ledger movements, opening stock imports, and
                balance rebuild verification.
              </p>
              <Link to="/inventory" className="btn btn-primary" style={{ textDecoration: 'none' }}>
                <Boxes size={20} /> Open Inventory
              </Link>
            </div>
          )}

          {hasPermission(PERMISSIONS.CATALOGUE_VIEW) && (
            <div className="kpi-box">
              <h3>Product Catalogue</h3>
              <p className="secondary-text">
                Manage generics, branded formulations, control classes, versioned pack conversions,
                and barcodes.
              </p>
              <Link to="/catalogue" className="btn" style={{ textDecoration: 'none' }}>
                <Pill size={20} /> Open Catalogue
              </Link>
            </div>
          )}

          {hasPermission(PERMISSIONS.SETTINGS_VIEW) && (
            <div className="kpi-box">
              <h3>Settings Centre</h3>
              <p className="secondary-text">
                Configure all 58+ hospital policies with system and location inheritance and full
                change history.
              </p>
              <Link to="/admin/settings" className="btn btn-primary" style={{ textDecoration: 'none' }}>
                <Sliders size={20} /> Open Settings Centre
              </Link>
            </div>
          )}

          {hasPermission(PERMISSIONS.LOCATIONS_VIEW) && (
            <div className="kpi-box">
              <h3>Location Hierarchy</h3>
              <p className="secondary-text">
                Manage Main Store, Pharmacy Units, Dispensaries, Wards, and supply-source policy
                checks.
              </p>
              <Link to="/admin/locations" className="btn" style={{ textDecoration: 'none' }}>
                <Building2 size={20} /> Manage Locations
              </Link>
            </div>
          )}

          {(hasPermission(PERMISSIONS.USERS_VIEW) || hasPermission(PERMISSIONS.ROLES_VIEW)) && (
            <div className="kpi-box">
              <h3>Users, Roles & RBAC</h3>
              <p className="secondary-text">
                Assign location-scoped roles and manage server-enforced permissions across 14
                clinical and finance roles.
              </p>
              <Link to="/admin/users" className="btn" style={{ textDecoration: 'none' }}>
                <Users size={20} /> Users & Roles
              </Link>
            </div>
          )}

          {hasPermission(PERMISSIONS.DEVICES_VIEW) && (
            <div className="kpi-box">
              <h3>Workstation Devices</h3>
              <p className="secondary-text">
                Register and approve POS/dispensary devices with collision-free offline receipt
                number blocks.
              </p>
              <Link to="/admin/devices" className="btn" style={{ textDecoration: 'none' }}>
                <MonitorSmartphone size={20} /> Manage Devices
              </Link>
            </div>
          )}

          {hasPermission(PERMISSIONS.AUDIT_VIEW) && (
            <div className="kpi-box">
              <h3>Tamper-Evident Audit Log</h3>
              <p className="secondary-text">
                Inspect append-only security and operational trails and verify SHA-256 hash-chain
                integrity.
              </p>
              <Link to="/admin/audit" className="btn" style={{ textDecoration: 'none' }}>
                <ShieldCheck size={20} /> Open Audit Log
              </Link>
            </div>
          )}
        </div>
      </section>
    </div>
  );
};
