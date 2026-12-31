import React, { useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import {
  Home,
  Sliders,
  Building2,
  Users,
  MonitorSmartphone,
  ShieldCheck,
  Wifi,
  WifiOff,
  LogOut,
  RefreshCw,
  Pill,
  Boxes,
  ClipboardList,
  Truck,
  ShoppingCart,
  Tag,
  BarChart3,
  ClipboardCheck,
  FileSpreadsheet,
  Stethoscope,
} from 'lucide-react';
import { PERMISSIONS } from '@pharmacy/shared';
import { useAuth } from '../context/AuthContext';

export const AppShell: React.FC = () => {
  const {
    user,
    locations,
    isOnline,
    logout,
    setTextScale,
    setActiveLocation,
    switchUser,
    hasPermission,
  } = useAuth();

  const [switchOpen, setSwitchOpen] = useState(false);
  const [switchUsername, setSwitchUsername] = useState('');
  const [switchSecret, setSwitchSecret] = useState('');
  const [switchError, setSwitchError] = useState('');
  const [switchBusy, setSwitchBusy] = useState(false);

  if (!user) return null;

  const navItems = [
    { to: '/', label: 'Home', icon: Home, visible: true },
    {
      to: '/pos',
      label: 'Sell (POS)',
      icon: ShoppingCart,
      visible: hasPermission(PERMISSIONS.POS_SALE_CREATE),
    },
    {
      to: '/clinical',
      label: 'Dispensing',
      icon: Stethoscope,
      visible:
        hasPermission(PERMISSIONS.PATIENTS_VIEW) ||
        hasPermission(PERMISSIONS.DISPENSE_PERFORM) ||
        hasPermission(PERMISSIONS.PRESCRIPTION_VERIFY),
    },
    {
      to: '/unit-eod',
      label: 'EOD & Daily Supply',
      icon: FileSpreadsheet,
      visible: hasPermission(PERMISSIONS.INVENTORY_VIEW),
    },
    {
      to: '/prices',
      label: 'Prices',
      icon: Tag,
      visible: hasPermission(PERMISSIONS.PRICING_VIEW),
    },
    {
      to: '/orders',
      label: 'Orders & Transfers',
      icon: ClipboardList,
      visible: hasPermission(PERMISSIONS.INVENTORY_VIEW),
    },
    {
      to: '/procurement',
      label: 'Procurement',
      icon: Truck,
      visible:
        hasPermission(PERMISSIONS.PROCUREMENT_PO_CREATE) ||
        hasPermission(PERMISSIONS.PROCUREMENT_GRN_CREATE) ||
        hasPermission(PERMISSIONS.PROCUREMENT_SUPPLIERS_MANAGE),
    },
    {
      to: '/inventory',
      label: 'Inventory & Ledger',
      icon: Boxes,
      visible: hasPermission(PERMISSIONS.INVENTORY_VIEW),
    },
    {
      to: '/control',
      label: 'Counts & Sync',
      icon: ClipboardCheck,
      visible: hasPermission(PERMISSIONS.INVENTORY_VIEW),
    },
    {
      to: '/reports',
      label: 'Reports & Export',
      icon: BarChart3,
      visible: hasPermission(PERMISSIONS.REPORTS_VIEW),
    },
    {
      to: '/catalogue',
      label: 'Product Catalogue',
      icon: Pill,
      visible: hasPermission(PERMISSIONS.CATALOGUE_VIEW),
    },
    {
      to: '/admin/settings',
      label: 'Settings Centre',
      icon: Sliders,
      visible: hasPermission(PERMISSIONS.SETTINGS_VIEW),
    },
    {
      to: '/admin/locations',
      label: 'Locations',
      icon: Building2,
      visible: hasPermission(PERMISSIONS.LOCATIONS_VIEW),
    },
    {
      to: '/admin/users',
      label: 'Users & Roles',
      icon: Users,
      visible: hasPermission(PERMISSIONS.USERS_VIEW) || hasPermission(PERMISSIONS.ROLES_VIEW),
    },
    {
      to: '/admin/devices',
      label: 'Devices',
      icon: MonitorSmartphone,
      visible: hasPermission(PERMISSIONS.DEVICES_VIEW),
    },
    {
      to: '/admin/audit',
      label: 'Audit Log',
      icon: ShieldCheck,
      visible: hasPermission(PERMISSIONS.AUDIT_VIEW),
    },
  ].filter((item) => item.visible);

  const handleQuickSwitch = async (e: React.FormEvent) => {
    e.preventDefault();
    setSwitchError('');
    setSwitchBusy(true);
    try {
      await switchUser(switchUsername, switchSecret);
      setSwitchOpen(false);
      setSwitchUsername('');
      setSwitchSecret('');
    } catch (err: any) {
      setSwitchError(err.message || 'Quick switch failed. Check username and PIN or password.');
    } finally {
      setSwitchBusy(false);
    }
  };

  return (
    <div className="app-shell">
      <aside className="sidebar" aria-label="Main navigation">
        <div className="sidebar-brand">
          <div className="sidebar-brand-title">Hospital Pharmacy</div>
          <div className="secondary-text">Multi-Location Platform</div>
        </div>
        <nav className="nav-list">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/'}
                className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}
              >
                <Icon size={22} />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </nav>
      </aside>

      <div className="main-column">
        <header className="topbar">
          <div className="topbar-group">
            <label htmlFor="active-location-select" style={{ fontWeight: 700 }}>
              Location:
            </label>
            <select
              id="active-location-select"
              className="select"
              style={{ width: 'auto', minWidth: 240 }}
              value={user.activeLocationId || ''}
              onChange={(e) => setActiveLocation(e.target.value)}
            >
              {locations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.name} ({loc.type})
                </option>
              ))}
            </select>

            <span className={`badge ${isOnline ? 'badge-success' : 'badge-warning'}`}>
              {isOnline ? <Wifi size={18} /> : <WifiOff size={18} />}
              {isOnline ? 'Online · Synced' : 'Offline Mode'}
            </span>
          </div>

          <div className="topbar-group">
            <div className="scale-group" role="group" aria-label="Text size">
              {([100, 115, 130] as const).map((scale) => (
                <button
                  key={scale}
                  type="button"
                  className={`scale-btn${user.textScale === scale ? ' active' : ''}`}
                  onClick={() => setTextScale(scale)}
                  aria-pressed={user.textScale === scale}
                >
                  {scale}%
                </button>
              ))}
            </div>

            <div style={{ textAlign: 'right' }}>
              <div style={{ fontWeight: 700 }}>{user.fullName}</div>
              <div className="secondary-text">Roles: {user.roles.join(', ')}</div>
            </div>

            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setSwitchOpen(true)}
              title="Quick switch user at shared counter"
            >
              <RefreshCw size={18} />
              Switch User
            </button>

            <button type="button" className="btn btn-sm" onClick={logout}>
              <LogOut size={18} />
              Sign Out
            </button>
          </div>
        </header>

        <main className="content-area">
          {!isOnline && (
            <div className="alert alert-warning" role="status">
              <WifiOff size={22} />
              <span>
                You are currently offline. Administrative changes require connection to the
                hospital server.
              </span>
            </div>
          )}
          <Outlet />
        </main>
      </div>

      {switchOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="switch-title">
          <div className="modal-box">
            <h2 id="switch-title">Quick Counter User Switch</h2>
            <p className="secondary-text">
              Sign in as another staff member on this shared workstation using username and password
              or counter PIN.
            </p>
            {switchError && <div className="alert alert-error">{switchError}</div>}
            <form onSubmit={handleQuickSwitch}>
              <div className="field">
                <label htmlFor="sw-user">Username</label>
                <input
                  id="sw-user"
                  className="input"
                  value={switchUsername}
                  onChange={(e) => setSwitchUsername(e.target.value)}
                  required
                  autoFocus
                />
              </div>
              <div className="field">
                <label htmlFor="sw-secret">Password or Counter PIN</label>
                <input
                  id="sw-secret"
                  type="password"
                  className="input"
                  value={switchSecret}
                  onChange={(e) => setSwitchSecret(e.target.value)}
                  required
                />
              </div>
              <div className="modal-actions">
                <button
                  type="button"
                  className="btn"
                  onClick={() => setSwitchOpen(false)}
                  disabled={switchBusy}
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={switchBusy}>
                  {switchBusy ? 'Switching...' : 'Switch Operator'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
