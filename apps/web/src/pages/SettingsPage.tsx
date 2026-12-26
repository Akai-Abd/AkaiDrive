import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, CheckCircle2, Copy, Shield, Trash2, User as UserIcon, XCircle } from 'lucide-react';
import type { DriveAccessStatus, RoutingPolicy } from '@akaidrive/shared';
import { ConfirmModal } from '../components/Modal';
import { Alert, Badge, Button, PageHeader } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { apiRequest } from '../lib/api';
import { formatRelativeTime } from '../lib/format';
import { copyToClipboard } from '../lib/ui-helpers';

interface AdminUser {
  id: string;
  name: string;
  email: string;
  role: 'admin' | 'user';
  driveAccessStatus: DriveAccessStatus;
  driveAccessEmail: string | null;
  driveAccessRequestedAt: string | null;
  driveAccessReviewedAt: string | null;
  emailVerifiedAt: string | null;
  createdAt: string;
}

type SettingsTabId = 'profile' | 'security' | 'admin';

const DRIVE_ACCESS_RANK: Record<DriveAccessStatus, number> = {
  pending: 0,
  rejected: 1,
  approved: 2,
  none: 3,
};

export function SettingsPage() {
  const { user, refreshUser } = useAuth();
  const { toast } = useToast();
  const isAdmin = user?.role === 'admin';

  const tabIdPrefix = useId();
  const nameId = useId();
  const routingPolicyId = useId();
  const reserveMbId = useId();
  const currentPasswordId = useId();
  const newPasswordId = useId();
  const emailVerificationId = useId();
  const retentionDaysId = useId();
  const clientIdInputId = useId();
  const clientSecretId = useId();
  const redirectUriId = useId();

  const tabRefs = useRef<Partial<Record<SettingsTabId, HTMLButtonElement | null>>>({});
  const copyTimerRef = useRef<number | null>(null);

  const [activeTab, setActiveTab] = useState<SettingsTabId>('profile');
  const [name, setName] = useState(user?.name ?? '');
  const [routingPolicy, setRoutingPolicy] = useState<RoutingPolicy>(
    user?.routingPolicy ?? 'most_available',
  );
  const [reserveMb, setReserveMb] = useState(
    String(Math.round((user?.minFreeReserveBytes ?? 0) / (1024 * 1024))),
  );
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');

  const [retentionDays, setRetentionDays] = useState('30');
  const [emailVerificationRequired, setEmailVerificationRequired] = useState(false);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [redirectUri, setRedirectUri] = useState('');
  const [oauthSource, setOauthSource] = useState('');
  const [adminUsers, setAdminUsers] = useState<AdminUser[]>([]);
  const [adminLoading, setAdminLoading] = useState(false);
  const [adminError, setAdminError] = useState('');
  const [copiedUserKey, setCopiedUserKey] = useState<string | null>(null);
  const [removeUserTarget, setRemoveUserTarget] = useState<AdminUser | null>(null);

  const [savingPreferences, setSavingPreferences] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [savingRetention, setSavingRetention] = useState(false);
  const [savingOAuth, setSavingOAuth] = useState(false);
  const [togglingVerification, setTogglingVerification] = useState(false);
  const [busyRoleUserId, setBusyRoleUserId] = useState<string | null>(null);
  const [busyDriveUserId, setBusyDriveUserId] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (user) {
      setName(user.name);
      setRoutingPolicy(user.routingPolicy);
      setReserveMb(String(Math.round((user.minFreeReserveBytes ?? 0) / (1024 * 1024))));
    }
  }, [user]);

  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    setAdminLoading(true);
    setAdminError('');

    void Promise.allSettled([
      apiRequest<{
        googleOAuth: { clientId: string; redirectUri: string; source: string };
        recycleRetentionDays: number;
        emailVerificationRequired: boolean;
      }>('/api/admin/settings'),
      apiRequest<AdminUser[]>('/api/admin/users'),
    ]).then(([settingsResult, usersResult]) => {
      if (cancelled) return;
      const errors: string[] = [];

      if (settingsResult.status === 'fulfilled') {
        const res = settingsResult.value;
        setClientId(res.googleOAuth.clientId);
        setRedirectUri(res.googleOAuth.redirectUri);
        setOauthSource(res.googleOAuth.source);
        setRetentionDays(String(res.recycleRetentionDays));
        setEmailVerificationRequired(Boolean(res.emailVerificationRequired));
      } else {
        errors.push(
          settingsResult.reason instanceof Error
            ? settingsResult.reason.message
            : 'Failed to load admin settings',
        );
      }

      if (usersResult.status === 'fulfilled') {
        setAdminUsers(usersResult.value);
      } else {
        errors.push(
          usersResult.reason instanceof Error
            ? usersResult.reason.message
            : 'Failed to load users',
        );
      }

      if (errors.length > 0) {
        setAdminError(errors.join(' · '));
      }
      setAdminLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [isAdmin]);

  const driveRequests = useMemo(
    () =>
      adminUsers
        .filter((u) => u.role !== 'admin' && u.driveAccessStatus !== 'none')
        .sort((a, b) => DRIVE_ACCESS_RANK[a.driveAccessStatus] - DRIVE_ACCESS_RANK[b.driveAccessStatus]),
    [adminUsers],
  );

  const pendingDriveCount = useMemo(
    () => driveRequests.filter((u) => u.driveAccessStatus === 'pending').length,
    [driveRequests],
  );

  const currentTab: SettingsTabId = activeTab === 'admin' && !isAdmin ? 'profile' : activeTab;

  const tabs: Array<{ id: SettingsTabId; label: string; icon: React.ComponentType<{ className?: string }>; badge?: number }> = [
    { id: 'profile', label: 'Profile & Routing', icon: UserIcon },
    { id: 'security', label: 'Security', icon: Shield },
    ...(isAdmin
      ? [{ id: 'admin' as const, label: 'Administration', icon: CheckCircle2, badge: pendingDriveCount }]
      : []),
  ];

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex = -1;
    if (e.key === 'ArrowRight') {
      nextIndex = (index + 1) % tabs.length;
    } else if (e.key === 'ArrowLeft') {
      nextIndex = (index - 1 + tabs.length) % tabs.length;
    } else if (e.key === 'Home') {
      nextIndex = 0;
    } else if (e.key === 'End') {
      nextIndex = tabs.length - 1;
    }
    if (nextIndex === -1) return;
    e.preventDefault();
    const nextTab = tabs[nextIndex];
    setActiveTab(nextTab.id);
    tabRefs.current[nextTab.id]?.focus();
  };

  const handleCopy = async (text: string, key: string, successMessage: string) => {
    const ok = await copyToClipboard(text);
    if (!ok) {
      toast.error('Unable to copy to clipboard.');
      return;
    }
    setCopiedUserKey(key);
    toast.success(successMessage);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedUserKey((current) => (current === key ? null : current));
    }, 1600);
  };

  const savePreferences = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPreferences(true);
    try {
      await apiRequest('/api/auth/preferences', {
        method: 'PATCH',
        body: JSON.stringify({
          name: name.trim(),
          routingPolicy,
          minFreeReserveBytes: Math.max(0, Number(reserveMb) || 0) * 1024 * 1024,
        }),
      });
      await refreshUser();
      toast.success('Profile and upload routing preferences saved.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save preferences');
    } finally {
      setSavingPreferences(false);
    }
  };

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPassword(true);
    try {
      await apiRequest('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: currentPassword || undefined, newPassword }),
      });
      setCurrentPassword('');
      setNewPassword('');
      toast.success('Password updated successfully.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update password');
    } finally {
      setSavingPassword(false);
    }
  };

  const saveRetention = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingRetention(true);
    try {
      await apiRequest('/api/admin/settings/retention', {
        method: 'PUT',
        body: JSON.stringify({ recycleRetentionDays: Number.parseInt(retentionDays, 10) || 30 }),
      });
      toast.success('Recycle bin retention policy saved.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save retention days');
    } finally {
      setSavingRetention(false);
    }
  };

  const saveGoogleOAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingOAuth(true);
    try {
      await apiRequest('/api/admin/settings/google-oauth', {
        method: 'PUT',
        body: JSON.stringify({
          clientId,
          clientSecret: clientSecret || undefined,
          redirectUri,
        }),
      });
      await refreshUser();
      setClientSecret('');
      toast.success('Google OAuth configuration encrypted and saved.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save Google OAuth settings');
    } finally {
      setSavingOAuth(false);
    }
  };

  const toggleEmailVerification = async (next: boolean) => {
    setTogglingVerification(true);
    try {
      await apiRequest('/api/admin/settings/auth', {
        method: 'PUT',
        body: JSON.stringify({ emailVerificationRequired: next }),
      });
      setEmailVerificationRequired(next);
      toast.success(
        next
          ? 'Email verification is now required for new registrations.'
          : 'Email verification is now optional for new registrations.',
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update auth setting');
    } finally {
      setTogglingVerification(false);
    }
  };

  const toggleRole = async (target: AdminUser) => {
    setBusyRoleUserId(target.id);
    try {
      const nextRole = target.role === 'admin' ? 'user' : 'admin';
      await apiRequest(`/api/admin/users/${target.id}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ role: nextRole }),
      });
      setAdminUsers((prev) =>
        prev.map((u) => (u.id === target.id ? { ...u, role: nextRole } : u)),
      );
      toast.success(`Updated ${target.name} to ${nextRole}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update user role');
    } finally {
      setBusyRoleUserId(null);
    }
  };

  const reviewDriveAccess = async (target: AdminUser, status: 'approved' | 'rejected') => {
    setBusyDriveUserId(target.id);
    try {
      const updated = await apiRequest<{
        id: string;
        driveAccessStatus: DriveAccessStatus;
        driveAccessEmail: string | null;
        driveAccessReviewedAt: string | null;
      }>(`/api/admin/users/${target.id}/drive-access`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setAdminUsers((prev) =>
        prev.map((u) =>
          u.id === target.id
            ? {
                ...u,
                driveAccessStatus: updated.driveAccessStatus,
                driveAccessReviewedAt: updated.driveAccessReviewedAt,
              }
            : u,
        ),
      );
      toast.success(
        status === 'approved'
          ? `Approved Google Drive access for ${target.driveAccessEmail || target.email}.`
          : `Declined Google Drive access for ${target.driveAccessEmail || target.email}.`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update Drive access status');
    } finally {
      setBusyDriveUserId(null);
    }
  };

  const removeUser = async (target: AdminUser) => {
    try {
      await apiRequest(`/api/admin/users/${target.id}`, { method: 'DELETE' });
      setAdminUsers((prev) => prev.filter((u) => u.id !== target.id));
      toast.success(`Removed user ${target.email}.`);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to remove user';
      toast.error(message);
      throw err instanceof Error ? err : new Error(message);
    }
  };

  const tabDomId = (id: SettingsTabId) => `${tabIdPrefix}-tab-${id}`;
  const panelDomId = (id: SettingsTabId) => `${tabIdPrefix}-panel-${id}`;

  return (
    <div className="space-y-6 max-w-3xl">
      <PageHeader
        title="Settings"
        description={
          isAdmin
            ? 'Profile, upload routing preferences, security, and administration.'
            : 'Profile, upload routing preferences, and account security.'
        }
      />

      <div
        role="tablist"
        aria-label="Settings sections"
        className="flex items-center gap-1 overflow-x-auto border-b border-zinc-200 dark:border-white/10 pb-px"
      >
        {tabs.map((tab, index) => {
          const Icon = tab.icon;
          const isSelected = currentTab === tab.id;
          return (
            <button
              key={tab.id}
              ref={(el) => {
                tabRefs.current[tab.id] = el;
              }}
              id={tabDomId(tab.id)}
              type="button"
              role="tab"
              aria-selected={isSelected}
              aria-controls={panelDomId(tab.id)}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => setActiveTab(tab.id)}
              onKeyDown={(e) => handleTabKeyDown(e, index)}
              className={`relative inline-flex items-center gap-2 shrink-0 whitespace-nowrap min-h-[40px] px-3.5 py-2 text-sm font-semibold rounded-t-xl transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60 ${
                isSelected
                  ? 'text-indigo-600 dark:text-indigo-300 bg-indigo-500/5 dark:bg-white/[0.04]'
                  : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100/70 dark:hover:bg-white/[0.03]'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{tab.label}</span>
              {tab.badge !== undefined && tab.badge > 0 && (
                <Badge tone="warning" className="px-1.5 py-0 text-[11px]">
                  {tab.badge}
                </Badge>
              )}
              {isSelected && (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-indigo-600 dark:bg-indigo-400"
                />
              )}
            </button>
          );
        })}
      </div>

      {currentTab === 'profile' && (
        <div
          id={panelDomId('profile')}
          role="tabpanel"
          aria-labelledby={tabDomId('profile')}
          tabIndex={0}
          className="focus:outline-none"
        >
          <form onSubmit={(e) => void savePreferences(e)} className="p-5 sm:p-6 rounded-2xl surface-card space-y-4">
            <h2 className="font-bold text-zinc-900 dark:text-zinc-100">
              Profile &amp; Upload Routing Policy
            </h2>
            <div>
              <label
                htmlFor={nameId}
                className="block text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-1.5"
              >
                Display Name
              </label>
              <input
                id={nameId}
                required
                autoComplete="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="input-field py-2.5"
              />
            </div>
            <div>
              <label
                htmlFor={routingPolicyId}
                className="block text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-1.5"
              >
                Default Routing Policy
              </label>
              <select
                id={routingPolicyId}
                value={routingPolicy}
                onChange={(e) => setRoutingPolicy(e.target.value as RoutingPolicy)}
                className="input-field py-2.5"
              >
                <option value="most_available">Policy A: Most Available Space</option>
                <option value="round_robin">Policy B: Round-Robin</option>
                <option value="priority">Policy C: Priority Order</option>
              </select>
            </div>
            <div>
              <label
                htmlFor={reserveMbId}
                className="block text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-1.5"
              >
                Minimum Free-Space Reserve (MB)
              </label>
              <input
                id={reserveMbId}
                type="number"
                min="0"
                value={reserveMb}
                onChange={(e) => setReserveMb(e.target.value)}
                className="input-field py-2.5"
              />
            </div>
            <Button type="submit" variant="primary" loading={savingPreferences}>
              {savingPreferences ? 'Saving...' : 'Save Preferences'}
            </Button>
          </form>
        </div>
      )}

      {currentTab === 'security' && (
        <div
          id={panelDomId('security')}
          role="tabpanel"
          aria-labelledby={tabDomId('security')}
          tabIndex={0}
          className="focus:outline-none"
        >
          <form onSubmit={(e) => void changePassword(e)} className="p-5 sm:p-6 rounded-2xl surface-card space-y-4">
            <h2 className="font-bold text-zinc-900 dark:text-zinc-100">Password</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor={currentPasswordId}
                  className="block text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-1.5"
                >
                  Current Password
                </label>
                <input
                  id={currentPasswordId}
                  type="password"
                  autoComplete="current-password"
                  placeholder="If already set"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="input-field py-2.5"
                />
              </div>
              <div>
                <label
                  htmlFor={newPasswordId}
                  className="block text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-1.5"
                >
                  New Password
                </label>
                <input
                  id={newPasswordId}
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  placeholder="Minimum 8 characters"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="input-field py-2.5"
                />
              </div>
            </div>
            <Button type="submit" variant="secondary" loading={savingPassword}>
              {savingPassword ? 'Updating...' : 'Update Password'}
            </Button>
          </form>
        </div>
      )}

      {currentTab === 'admin' && isAdmin && (
        <div
          id={panelDomId('admin')}
          role="tabpanel"
          aria-labelledby={tabDomId('admin')}
          tabIndex={0}
          className="space-y-5 focus:outline-none"
        >
          {adminError && (
            <Alert tone="error" onDismiss={() => setAdminError('')}>
              {adminError}
            </Alert>
          )}

          <div className="p-5 sm:p-6 rounded-2xl surface-card space-y-3">
            <h2 className="font-bold text-zinc-900 dark:text-zinc-100">Registration Verification</h2>
            <div className="flex items-center justify-between gap-4 text-sm">
              <label
                htmlFor={emailVerificationId}
                className="flex-1 text-zinc-700 dark:text-zinc-300 cursor-pointer"
              >
                Require email confirmation before new accounts can sign in
              </label>
              <input
                id={emailVerificationId}
                type="checkbox"
                checked={emailVerificationRequired}
                disabled={togglingVerification || adminLoading}
                onChange={(e) => void toggleEmailVerification(e.target.checked)}
                className="accent-indigo-600 w-4 h-4 shrink-0 cursor-pointer disabled:opacity-50"
              />
            </div>
          </div>

          <form onSubmit={(e) => void saveRetention(e)} className="p-5 sm:p-6 rounded-2xl surface-card space-y-3">
            <h2 className="font-bold text-zinc-900 dark:text-zinc-100">Recycle Bin Retention</h2>
            <div>
              <label
                htmlFor={retentionDaysId}
                className="block text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-1.5"
              >
                Retention Window (Days)
              </label>
              <div className="flex flex-wrap items-center gap-3">
                <input
                  id={retentionDaysId}
                  type="number"
                  min="1"
                  max="3650"
                  required
                  value={retentionDays}
                  onChange={(e) => setRetentionDays(e.target.value)}
                  className="input-field w-32 py-2"
                />
                <span className="text-xs text-zinc-500 dark:text-zinc-400">
                  days before trashed items are purged
                </span>
              </div>
            </div>
            <Button type="submit" variant="primary" loading={savingRetention}>
              {savingRetention ? 'Saving...' : 'Save Retention'}
            </Button>
          </form>

          <form onSubmit={(e) => void saveGoogleOAuth(e)} className="p-5 sm:p-6 rounded-2xl surface-card space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-bold text-zinc-900 dark:text-zinc-100">
                Google OAuth Configuration
              </h2>
              {oauthSource && <Badge tone="neutral">Source: {oauthSource}</Badge>}
            </div>
            <div>
              <label
                htmlFor={clientIdInputId}
                className="block text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-1.5"
              >
                Google Client ID
              </label>
              <input
                id={clientIdInputId}
                required
                placeholder="Google Client ID"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                className="input-field py-2.5"
              />
            </div>
            <div>
              <label
                htmlFor={clientSecretId}
                className="block text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-1.5"
              >
                Google Client Secret
              </label>
              <input
                id={clientSecretId}
                type="password"
                autoComplete="off"
                placeholder="Leave blank to keep existing"
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                className="input-field py-2.5"
              />
            </div>
            <div>
              <label
                htmlFor={redirectUriId}
                className="block text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-1.5"
              >
                Authorized Redirect URI
              </label>
              <input
                id={redirectUriId}
                required
                placeholder="https://example.com/api/auth/google/callback"
                value={redirectUri}
                onChange={(e) => setRedirectUri(e.target.value)}
                className="input-field py-2.5"
              />
            </div>
            <Button type="submit" variant="primary" loading={savingOAuth}>
              {savingOAuth ? 'Saving...' : 'Save Google OAuth Settings'}
            </Button>
          </form>

          <div className="p-5 sm:p-6 rounded-2xl surface-card space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-bold text-zinc-900 dark:text-zinc-100">
                    Google Drive Access Requests
                  </h2>
                  {pendingDriveCount > 0 && (
                    <Badge tone="warning">{pendingDriveCount} Pending</Badge>
                  )}
                </div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  1. Copy the user&apos;s Google email and add it under Google Cloud Console → Audience → Test users. 2. Click Approve.
                </p>
              </div>
            </div>
            {adminLoading ? (
              <p className="text-xs text-zinc-500 dark:text-zinc-400 py-2">Loading access requests...</p>
            ) : driveRequests.length === 0 ? (
              <p className="text-xs text-zinc-500 dark:text-zinc-400 py-2">
                No Google Drive access requests yet.
              </p>
            ) : (
              <div className="divide-y divide-zinc-200/70 dark:divide-white/10 text-sm">
                {driveRequests.map((u) => {
                  const reqEmail = u.driveAccessEmail || u.email;
                  const isBusy = busyDriveUserId === u.id;
                  return (
                    <div key={u.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                            {u.name}
                          </span>
                          <Badge
                            tone={
                              u.driveAccessStatus === 'approved'
                                ? 'success'
                                : u.driveAccessStatus === 'pending'
                                  ? 'warning'
                                  : 'danger'
                            }
                          >
                            {u.driveAccessStatus === 'approved'
                              ? 'Approved'
                              : u.driveAccessStatus === 'pending'
                                ? 'Pending'
                                : 'Declined'}
                          </Badge>
                        </div>
                        <div className="text-xs text-zinc-500 dark:text-zinc-400 break-all mt-0.5">
                          Google email:{' '}
                          <span className="font-medium text-zinc-700 dark:text-zinc-300">
                            {reqEmail}
                          </span>
                          {reqEmail !== u.email && <> · Account: {u.email}</>}
                          {u.driveAccessRequestedAt && (
                            <> · Requested {formatRelativeTime(u.driveAccessRequestedAt)}</>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            void handleCopy(reqEmail, `drive:${u.id}`, `Copied ${reqEmail}`)
                          }
                          aria-label={`Copy Google email for ${u.name}`}
                          title="Copy Google email for Test Users"
                        >
                          {copiedUserKey === `drive:${u.id}` ? (
                            <Check className="w-3.5 h-3.5 text-emerald-500" aria-hidden="true" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                          )}
                          <span>{copiedUserKey === `drive:${u.id}` ? 'Copied' : 'Copy email'}</span>
                        </Button>
                        {u.driveAccessStatus !== 'approved' && (
                          <Button
                            size="sm"
                            variant="primary"
                            loading={isBusy}
                            onClick={() => void reviewDriveAccess(u, 'approved')}
                            aria-label={`Approve Drive access for ${u.name}`}
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Approve</span>
                          </Button>
                        )}
                        {u.driveAccessStatus !== 'rejected' && (
                          <Button
                            size="sm"
                            variant="outline-danger"
                            loading={isBusy}
                            onClick={() => void reviewDriveAccess(u, 'rejected')}
                            aria-label={`${u.driveAccessStatus === 'approved' ? 'Revoke' : 'Decline'} Drive access for ${u.name}`}
                          >
                            <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>{u.driveAccessStatus === 'approved' ? 'Revoke' : 'Decline'}</span>
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="p-5 sm:p-6 rounded-2xl surface-card space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-bold text-zinc-900 dark:text-zinc-100">
                  User Management ({adminUsers.length})
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Manage registered users, roles, and account removal.
                </p>
              </div>
              {adminUsers.length > 0 && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    void handleCopy(
                      adminUsers.map((u) => u.email).join('\n'),
                      'all',
                      `Copied ${adminUsers.length} email${adminUsers.length === 1 ? '' : 's'}`,
                    )
                  }
                >
                  {copiedUserKey === 'all' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-500" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>{copiedUserKey === 'all' ? 'Copied All' : 'Copy All Emails'}</span>
                </Button>
              )}
            </div>
            {adminLoading ? (
              <p className="text-xs text-zinc-500 dark:text-zinc-400 py-2">Loading users...</p>
            ) : (
              <div className="divide-y divide-zinc-200/70 dark:divide-white/10 text-sm">
                {[...adminUsers].reverse().map((u) => (
                  <div key={u.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                          {u.name}
                        </span>
                        <Badge tone={u.emailVerifiedAt ? 'success' : 'warning'}>
                          {u.emailVerifiedAt ? 'Verified' : 'Unverified'}
                        </Badge>
                        {u.role !== 'admin' && u.driveAccessStatus !== 'none' && (
                          <Badge
                            tone={
                              u.driveAccessStatus === 'approved'
                                ? 'indigo'
                                : u.driveAccessStatus === 'pending'
                                  ? 'warning'
                                  : 'danger'
                            }
                          >
                            Drive:{' '}
                            {u.driveAccessStatus === 'approved'
                              ? 'Approved'
                              : u.driveAccessStatus === 'pending'
                                ? 'Pending'
                                : 'Declined'}
                          </Badge>
                        )}
                      </div>
                      <div className="text-xs text-zinc-500 dark:text-zinc-400 break-all mt-0.5">
                        {u.email} · Joined {formatRelativeTime(u.createdAt)}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void handleCopy(u.email, u.id, `Copied ${u.email}`)}
                        aria-label={`Copy email for ${u.name}`}
                        title="Copy email for Google Test Users"
                      >
                        {copiedUserKey === u.id ? (
                          <Check className="w-3.5 h-3.5 text-emerald-500" aria-hidden="true" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        <span>{copiedUserKey === u.id ? 'Copied' : 'Copy email'}</span>
                      </Button>
                      <Badge tone={u.role === 'admin' ? 'indigo' : 'neutral'} className="uppercase">
                        {u.role}
                      </Badge>
                      {u.id !== user.id && (
                        <>
                          <Button
                            size="sm"
                            variant="secondary"
                            loading={busyRoleUserId === u.id}
                            onClick={() => void toggleRole(u)}
                            aria-label={`Make ${u.name} ${u.role === 'admin' ? 'User' : 'Admin'}`}
                          >
                            Make {u.role === 'admin' ? 'User' : 'Admin'}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline-danger"
                            onClick={() => setRemoveUserTarget(u)}
                            aria-label={`Remove ${u.name}`}
                            title="Remove user completely"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Remove</span>
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(removeUserTarget)}
        title="Remove User"
        message={
          removeUserTarget
            ? `Permanently remove ${removeUserTarget.name} (${removeUserTarget.email}) and all of their AkaiDrive files, folders, shares, API keys, and connected Google Drives? This cannot be undone.`
            : 'Permanently remove this user and all of their AkaiDrive data? This cannot be undone.'
        }
        confirmLabel="Remove User"
        danger
        onClose={() => setRemoveUserTarget(null)}
        onConfirm={async () => {
          if (!removeUserTarget) return;
          await removeUser(removeUserTarget);
        }}
      />
    </div>
  );
}
