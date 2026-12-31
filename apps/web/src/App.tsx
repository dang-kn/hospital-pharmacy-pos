import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AppShell } from './components/AppShell';
import { SignInPage } from './pages/SignInPage';
import { DashboardPage } from './pages/DashboardPage';
import { SettingsCentrePage } from './pages/SettingsCentrePage';
import { LocationsPage } from './pages/LocationsPage';
import { UsersRolesPage } from './pages/UsersRolesPage';
import { DevicesPage } from './pages/DevicesPage';
import { AuditLogPage } from './pages/AuditLogPage';
import { CataloguePage } from './pages/CataloguePage';
import { InventoryPage } from './pages/InventoryPage';
import { ProcurementPage } from './pages/ProcurementPage';
import { OrdersPage } from './pages/OrdersPage';
import { PricingPage } from './pages/PricingPage';
import { PosPage } from './pages/PosPage';
import { UnitEodPage } from './pages/UnitEodPage';
import { ControlPage } from './pages/ControlPage';
import { ReportsPage } from './pages/ReportsPage';
import { ClinicalPage } from './pages/ClinicalPage';

const AppRoutes: React.FC = () => {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="signin-wrap">
        <div className="signin-box">
          <h1>Loading Hospital Pharmacy Platform...</h1>
          <p className="secondary-text">Verifying session and loading configuration.</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return <SignInPage />;
  }

  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/pos" element={<PosPage />} />
        <Route path="/clinical" element={<ClinicalPage />} />
        <Route path="/unit-eod" element={<UnitEodPage />} />
        <Route path="/prices" element={<PricingPage />} />
        <Route path="/orders" element={<OrdersPage />} />
        <Route path="/procurement" element={<ProcurementPage />} />
        <Route path="/catalogue" element={<CataloguePage />} />
        <Route path="/inventory" element={<InventoryPage />} />
        <Route path="/control" element={<ControlPage />} />
        <Route path="/reports" element={<ReportsPage />} />
        <Route path="/admin/settings" element={<SettingsCentrePage />} />
        <Route path="/admin/locations" element={<LocationsPage />} />
        <Route path="/admin/users" element={<UsersRolesPage />} />
        <Route path="/admin/devices" element={<DevicesPage />} />
        <Route path="/admin/audit" element={<AuditLogPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
};

export const App: React.FC = () => (
  <BrowserRouter>
    <AuthProvider>
      <AppRoutes />
    </AuthProvider>
  </BrowserRouter>
);
