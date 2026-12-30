import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { apiRequest, setCsrfToken } from '../api/client';

export interface RoleAssignment {
  roleCode: string;
  roleName: string;
  locationId: string | null;
  locationName: string | null;
  permissions: string[];
}

export interface SessionUser {
  userId: string;
  username: string;
  fullName: string;
  textScale: 100 | 115 | 130;
  activeLocationId: string | null;
  deviceId: string | null;
  roles: string[];
  assignments: RoleAssignment[];
  permissions: string[];
  csrfToken: string;
}

export interface LocationItem {
  id: string;
  code: string;
  name: string;
  type: string;
  parent_id: string | null;
  parent_name: string | null;
  is_active: boolean;
  building: string;
}

interface AuthContextValue {
  user: SessionUser | null;
  locations: LocationItem[];
  loading: boolean;
  isOnline: boolean;
  login: (username: string, password: string) => Promise<void>;
  switchUser: (username: string, passwordOrPin: string) => Promise<void>;
  logout: () => Promise<void>;
  setTextScale: (scale: 100 | 115 | 130) => Promise<void>;
  setActiveLocation: (locationId: string) => Promise<void>;
  refreshLocations: () => Promise<void>;
  hasPermission: (perm: string) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [locations, setLocations] = useState<LocationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [isOnline, setIsOnline] = useState(navigator.onLine);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    const scale = user?.textScale ?? 100;
    document.documentElement.setAttribute('data-text-scale', String(scale));
  }, [user?.textScale]);

  const refreshLocations = useCallback(async () => {
    try {
      const res = await apiRequest<{ items: LocationItem[] }>('/api/locations');
      setLocations(res.items);
    } catch {
      // User may not have location view permission or is signed out
    }
  }, []);

  const bootstrap = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ user: SessionUser }>('/api/auth/me');
      if (res.user) {
        setCsrfToken(res.user.csrfToken);
        setUser(res.user);
        await refreshLocations();
      }
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, [refreshLocations]);

  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  const login = async (username: string, password: string) => {
    const res = await apiRequest<{ csrfToken: string; user: SessionUser }>('/api/auth/login', {
      method: 'POST',
      body: { username, password },
    });
    setCsrfToken(res.csrfToken);
    setUser(res.user);
    await refreshLocations();
  };

  const switchUser = async (username: string, passwordOrPin: string) => {
    const res = await apiRequest<{ csrfToken: string; user: SessionUser }>('/api/auth/switch-user', {
      method: 'POST',
      body: { username, passwordOrPin, locationId: user?.activeLocationId },
    });
    setCsrfToken(res.csrfToken);
    setUser(res.user);
    await refreshLocations();
  };

  const logout = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } finally {
      setCsrfToken('');
      setUser(null);
      setLocations([]);
    }
  };

  const setTextScale = async (scale: 100 | 115 | 130) => {
    document.documentElement.setAttribute('data-text-scale', String(scale));
    const res = await apiRequest<{ user: SessionUser }>('/api/auth/preferences', {
      method: 'PATCH',
      body: { textScale: scale },
    });
    if (res.user) {
      setCsrfToken(res.user.csrfToken);
      setUser(res.user);
    }
  };

  const setActiveLocation = async (locationId: string) => {
    const res = await apiRequest<{ user: SessionUser }>('/api/auth/preferences', {
      method: 'PATCH',
      body: { activeLocationId: locationId },
    });
    if (res.user) {
      setCsrfToken(res.user.csrfToken);
      setUser(res.user);
    }
  };

  const hasPermission = (perm: string) => {
    if (!user) return false;
    return user.permissions.includes(perm);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        locations,
        loading,
        isOnline,
        login,
        switchUser,
        logout,
        setTextScale,
        setActiveLocation,
        refreshLocations,
        hasPermission,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
