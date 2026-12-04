import React, { useEffect, useState } from 'react';
import { Check, CheckCircle2, Copy, Trash2, XCircle } from 'lucide-react';
import type { DriveAccessStatus, RoutingPolicy } from '@akaidrive/shared';
import { ConfirmModal } from '../components/Modal';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import { formatRelativeTime } from '../lib/format';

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

export function SettingsPage() {
  const { user, refreshUser } = useAuth();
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
  const [copiedUserKey, setCopiedUserKey] = useState<string | null>(null);
  const [removeUserTarget, setRemoveUserTarget] = useState<AdminUser | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (user) {
      setName(user.name);
      setRoutingPolicy(user.routingPolicy);
      setReserveMb(String(Math.round((user.minFreeReserveBytes ?? 0) / (1024 * 1024))));
    }
  }, [user]);

  useEffect(() => {
    if (user?.role === 'admin') {
      void apiRequest<{
        googleOAuth: { clientId: string; redirectUri: string; source: string };
        recycleRetentionDays: number;
        emailVerificationRequired: boolean;
      }>('/api/admin/settings')
        .then((res) => {
          setClientId(res.googleOAuth.clientId);
          setRedirectUri(res.googleOAuth.redirectUri);
          setOauthSource(res.googleOAuth.source);
          setRetentionDays(String(res.recycleRetentionDays));
          setEmailVerificationRequired(Boolean(res.emailVerificationRequired));
        })
        .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load admin settings'));

      void apiRequest<AdminUser[]>('/api/admin/users')
        .then(setAdminUsers)
        .catch(() => undefined);
    }
  }, [user?.role]);

  const savePreferences = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice('');
    setError('');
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
      setNotice('Profile and upload routing preferences saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save preferences');
    }
  };

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice('');
    setError('');
    try {
      await apiRequest('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: currentPassword || undefined, newPassword }),
      });
      setCurrentPassword('');
      setNewPassword('');
      setNotice('Password updated successfully.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update password');
    }
  };

  const saveRetention = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice('');
    setError('');
    try {
      await apiRequest('/api/admin/settings/retention', {
        method: 'PUT',
        body: JSON.stringify({ recycleRetentionDays: Number.parseInt(retentionDays, 10) || 30 }),
      });
      setNotice('Recycle bin retention policy saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save retention days');
    }
  };

  const saveGoogleOAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice('');
    setError('');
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
      setNotice('Google OAuth configuration encrypted and saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save Google OAuth settings');
    }
  };

  const toggleEmailVerification = async (next: boolean) => {
    setNotice('');
    setError('');
    try {
      await apiRequest('/api/admin/settings/auth', {
        method: 'PUT',
        body: JSON.stringify({ emailVerificationRequired: next }),
      });
      setEmailVerificationRequired(next);
      setNotice(
        next
          ? 'Email verification is now required for new registrations.'
          : 'Email verification is now optional for new registrations.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update auth setting');
    }
  };

  const toggleRole = async (target: AdminUser) => {
    setNotice('');
    setError('');
    try {
      const nextRole = target.role === 'admin' ? 'user' : 'admin';
      await apiRequest(`/api/admin/users/${target.id}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ role: nextRole }),
      });
      setAdminUsers((prev) =>
        prev.map((u) => (u.id === target.id ? { ...u, role: nextRole } : u)),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update user role');
    }
  };

  const reviewDriveAccess = async (target: AdminUser, status: 'approved' | 'rejected') => {
    setNotice('');
    setError('');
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
      setNotice(
        status === 'approved'
          ? `Approved Google Drive access for ${target.driveAccessEmail || target.email}.`
          : `Declined Google Drive access for ${target.driveAccessEmail || target.email}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update Drive access status');
    }
  };

  const removeUser = async (target: AdminUser) => {
    setNotice('');
    setError('');
    try {
      await apiRequest(`/api/admin/users/${target.id}`, { method: 'DELETE' });
      setAdminUsers((prev) => prev.filter((u) => u.id !== target.id));
      setNotice(`Removed user ${target.email}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove user');
    }
  };

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight">Settings</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Profile, upload routing preferences, security, and administration.
        </p>
      </div>

      {notice && (
        <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-600 dark:text-emerald-300 text-sm">
          {notice}
        </div>
      )}
      {error && (
        <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-500 text-sm">
          {error}
        </div>
      )}

      <form onSubmit={(e) => void savePreferences(e)} className="p-5 rounded-2xl glass-panel space-y-4">
        <h2 className="font-bold">Profile & Upload Routing Policy</h2>
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
            Display Name
          </label>
          <input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full px-3.5 py-2 rounded-xl border border-slate-300/80 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 text-sm"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
            Default Routing Policy
          </label>
          <select
            value={routingPolicy}
            onChange={(e) => setRoutingPolicy(e.target.value as RoutingPolicy)}
            className="w-full px-3.5 py-2 rounded-xl border border-slate-300/80 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 text-sm"
          >
            <option value="most_available">Policy A: Most Available Space</option>
            <option value="round_robin">Policy B: Round-Robin</option>
            <option value="priority">Policy C: Priority Order</option>
          </select>
        </div>
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
            Minimum Free-Space Reserve (MB)
          </label>
          <input
            type="number"
            min="0"
            value={reserveMb}
            onChange={(e) => setReserveMb(e.target.value)}
            className="w-full px-3.5 py-2 rounded-xl border border-slate-300/80 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 text-sm"
          />
        </div>
        <button
          type="submit"
          className="px-4 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 text-white text-sm font-semibold shadow-lg shadow-indigo-500/25"
        >
          Save Preferences
        </button>
      </form>

      <form onSubmit={(e) => void changePassword(e)} className="p-5 rounded-2xl glass-panel space-y-4">
        <h2 className="font-bold">Security: Password</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <input
            type="password"
            placeholder="Current password (if set)"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            className="w-full px-3.5 py-2 rounded-xl border border-slate-300/80 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 text-sm"
          />
          <input
            type="password"
            required
            minLength={8}
            placeholder="New password (min 8 chars)"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className="w-full px-3.5 py-2 rounded-xl border border-slate-300/80 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 text-sm"
          />
        </div>
        <button
          type="submit"
          className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-semibold hover:bg-slate-500/10"
        >
          Update Password
        </button>
      </form>

      {user?.role === 'admin' && (
        <>
          <div className="p-5 rounded-2xl glass-panel space-y-3">
            <h2 className="font-bold">Admin: Registration Verification</h2>
            <label className="flex items-center justify-between gap-3 text-sm cursor-pointer">
              <span>Require email confirmation before new accounts can sign in</span>
              <input
                type="checkbox"
                checked={emailVerificationRequired}
                onChange={(e) => void toggleEmailVerification(e.target.checked)}
                className="accent-indigo-600 w-4 h-4"
              />
            </label>
          </div>

          <form onSubmit={(e) => void saveRetention(e)} className="p-5 rounded-2xl glass-panel space-y-3">
            <h2 className="font-bold">Admin: Recycle Bin Retention</h2>
            <div className="flex flex-wrap items-center gap-3">
              <input
                type="number"
                min="1"
                max="3650"
                required
                value={retentionDays}
                onChange={(e) => setRetentionDays(e.target.value)}
                className="w-32 px-3.5 py-2 rounded-xl border border-slate-300/80 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 text-sm"
              />
              <span className="text-xs text-slate-500">days before trashed items are purged</span>
            </div>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-sm font-semibold"
            >
              Save Retention
            </button>
          </form>

          <form onSubmit={(e) => void saveGoogleOAuth(e)} className="p-5 rounded-2xl glass-panel space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-bold">Admin: Google OAuth Configuration</h2>
              <span className="text-xs text-slate-500">Source: {oauthSource}</span>
            </div>
            <input
              required
              placeholder="Google Client ID"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              className="w-full px-3.5 py-2 rounded-xl border border-slate-300/80 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 text-sm"
            />
            <input
              type="password"
              placeholder="Google Client Secret (leave blank to keep existing)"
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
              className="w-full px-3.5 py-2 rounded-xl border border-slate-300/80 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 text-sm"
            />
            <input
              required
              placeholder="Authorized Redirect URI"
              value={redirectUri}
              onChange={(e) => setRedirectUri(e.target.value)}
              className="w-full px-3.5 py-2 rounded-xl border border-slate-300/80 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 text-sm"
            />
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-sm font-semibold"
            >
              Save Google OAuth Settings
            </button>
          </form>

          <div className="p-5 rounded-2xl glass-panel space-y-3">
            {(() => {
              const driveRequests = adminUsers
                .filter((u) => u.role !== 'admin' && u.driveAccessStatus !== 'none')
                .sort((a, b) => {
                  const rank = { pending: 0, rejected: 1, approved: 2, none: 3 } as const;
                  return rank[a.driveAccessStatus] - rank[b.driveAccessStatus];
                });
              const pendingCount = driveRequests.filter((u) => u.driveAccessStatus === 'pending').length;

              return (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <h2 className="font-bold">Admin: Google Drive Access Requests</h2>
                        {pendingCount > 0 && (
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-600 dark:text-amber-300 border border-amber-500/30">
                            {pendingCount} Pending
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500">
                        1. Copy the user&apos;s Google email and add it under Google Cloud Console → Audience → Test users. 2. Click Approve.
                      </p>
                    </div>
                  </div>
                  {driveRequests.length === 0 ? (
                    <p className="text-xs text-slate-500 py-2">No Google Drive access requests yet.</p>
                  ) : (
                    <div className="divide-y divide-slate-200/50 dark:divide-slate-800/70 text-sm">
                      {driveRequests.map((u) => {
                        const reqEmail = u.driveAccessEmail || u.email;
                        return (
                          <div key={u.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-semibold">{u.name}</span>
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                    u.driveAccessStatus === 'approved'
                                      ? 'bg-emerald-500/15 text-emerald-500'
                                      : u.driveAccessStatus === 'pending'
                                        ? 'bg-amber-500/15 text-amber-500'
                                        : 'bg-rose-500/15 text-rose-500'
                                  }`}
                                >
                                  {u.driveAccessStatus === 'approved'
                                    ? 'Approved'
                                    : u.driveAccessStatus === 'pending'
                                      ? 'Pending'
                                      : 'Declined'}
                                </span>
                              </div>
                              <div className="text-xs text-slate-500 break-all">
                                Google email: <span className="font-medium text-slate-700 dark:text-slate-300">{reqEmail}</span>
                                {reqEmail !== u.email && <> · Account: {u.email}</>}
                                {u.driveAccessRequestedAt && <> · Requested {formatRelativeTime(u.driveAccessRequestedAt)}</>}
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-2.5">
                              <button
                                type="button"
                                onClick={() => {
                                  void navigator.clipboard.writeText(reqEmail);
                                  setCopiedUserKey(`drive:${u.id}`);
                                  setTimeout(() => setCopiedUserKey(null), 1600);
                                }}
                                className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-indigo-500"
                                title="Copy Google email for Test Users"
                              >
                                {copiedUserKey === `drive:${u.id}` ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                                {copiedUserKey === `drive:${u.id}` ? 'Copied' : 'Copy email'}
                              </button>
                              {u.driveAccessStatus !== 'approved' && (
                                <button
                                  type="button"
                                  onClick={() => void reviewDriveAccess(u, 'approved')}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  Approve
                                </button>
                              )}
                              {u.driveAccessStatus !== 'rejected' && (
                                <button
                                  type="button"
                                  onClick={() => void reviewDriveAccess(u, 'rejected')}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-500/30 text-rose-500 hover:bg-rose-500/10 text-xs font-semibold"
                                >
                                  <XCircle className="w-3.5 h-3.5" />
                                  {u.driveAccessStatus === 'approved' ? 'Revoke' : 'Decline'}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              );
            })()}
          </div>

          <div className="p-5 rounded-2xl glass-panel space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-bold">Admin: User Management ({adminUsers.length})</h2>
                <p className="text-xs text-slate-500">
                  Manage registered users, roles, and account removal.
                </p>
              </div>
              {adminUsers.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(adminUsers.map((u) => u.email).join('\n'));
                    setCopiedUserKey('all');
                    setTimeout(() => setCopiedUserKey(null), 1600);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold hover:bg-slate-500/10"
                >
                  {copiedUserKey === 'all' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedUserKey === 'all' ? 'Copied All' : 'Copy All Emails'}
                </button>
              )}
            </div>
            <div className="divide-y divide-slate-200/50 dark:divide-slate-800/70 text-sm">
              {[...adminUsers].reverse().map((u) => (
                <div key={u.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold">{u.name}</span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                          u.emailVerifiedAt
                            ? 'bg-emerald-500/15 text-emerald-500'
                            : 'bg-amber-500/15 text-amber-500'
                        }`}
                      >
                        {u.emailVerifiedAt ? 'Verified' : 'Unverified'}
                      </span>
                      {u.role !== 'admin' && u.driveAccessStatus !== 'none' && (
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                            u.driveAccessStatus === 'approved'
                              ? 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-300'
                              : u.driveAccessStatus === 'pending'
                                ? 'bg-amber-500/15 text-amber-500'
                                : 'bg-rose-500/15 text-rose-500'
                          }`}
                        >
                          Drive:{' '}
                          {u.driveAccessStatus === 'approved'
                            ? 'Approved'
                            : u.driveAccessStatus === 'pending'
                              ? 'Pending'
                              : 'Declined'}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500 break-all">
                      {u.email} · Joined {formatRelativeTime(u.createdAt)}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(u.email);
                        setCopiedUserKey(u.id);
                        setTimeout(() => setCopiedUserKey(null), 1600);
                      }}
                      className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-indigo-500"
                      title="Copy email for Google Test Users"
                    >
                      {copiedUserKey === u.id ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedUserKey === u.id ? 'Copied' : 'Copy email'}
                    </button>
                    <span className="text-xs uppercase font-semibold">{u.role}</span>
                    {u.id !== user.id && (
                      <>
                        <button
                          type="button"
                          onClick={() => void toggleRole(u)}
                          className="text-xs text-indigo-500 hover:underline font-semibold"
                        >
                          Make {u.role === 'admin' ? 'User' : 'Admin'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setRemoveUserTarget(u)}
                          className="inline-flex items-center gap-1 text-xs text-rose-500 hover:underline font-semibold"
                          title="Remove user completely"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Remove
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
      <ConfirmModal
        open={Boolean(removeUserTarget)}
        title="Remove User"
        message={`Permanently remove ${removeUserTarget?.name} (${removeUserTarget?.email}) and all of their AkaiDrive files, folders, shares, API keys, and connected storage accounts? This cannot be undone.`}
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
