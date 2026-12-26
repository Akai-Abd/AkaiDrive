import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { DriveAccessStatus, RoutingPolicy, UserRole } from '@akaidrive/shared';
import { ApiError, apiRequest } from '../lib/api';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  driveAccessStatus: DriveAccessStatus;
  driveAccessEmail: string | null;
  driveAccessRequestedAt: string | null;
  driveAccessReviewedAt: string | null;
  routingPolicy: RoutingPolicy;
  minFreeReserveBytes: number;
}

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  features: { allowRegistration: boolean; googleOAuthEnabled: boolean };
  theme: 'light' | 'dark';
  toggleTheme: () => void;
  refreshUser: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [features, setFeatures] = useState({
    allowRegistration: true,
    googleOAuthEnabled: false,
  });
  const [theme, setTheme] = useState<'light' | 'dark'>(() =>
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
      ? 'dark'
      : 'light',
  );

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem('akaidrive_theme', theme);
    } catch {
      // Ignore storage errors in restricted contexts
    }
  }, [theme]);

  const refreshUser = useCallback(async () => {
    try {
      const res = await apiRequest<{
        user: AuthUser;
        features: { allowRegistration: boolean; googleOAuthEnabled: boolean };
      }>('/api/auth/me');
      setUser(res.user);
      setFeatures(res.features);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setUser(null);
      }
      try {
        const pub = await apiRequest<{ allowRegistration: boolean; googleOAuthEnabled: boolean }>(
          '/api/auth/public-config',
        );
        setFeatures(pub);
      } catch {
        // Ignore
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshUser();
  }, [refreshUser]);

  const logout = useCallback(async () => {
    await apiRequest('/api/auth/logout', { method: 'POST' });
    setUser(null);
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const contextValue = useMemo(
    () => ({ user, loading, features, theme, toggleTheme, refreshUser, logout }),
    [user, loading, features, theme, toggleTheme, refreshUser, logout],
  );

  return <AuthContext.Provider value={contextValue}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
