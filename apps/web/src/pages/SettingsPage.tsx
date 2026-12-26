import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Pencil,
  Plus,
  Route,
  Shield,
  Trash2,
  User as UserIcon,
  XCircle,
} from 'lucide-react';
import type { DriveAccessStatus, RoutingPolicy } from '@akaidrive/shared';
import { ConfirmModal, Modal } from '../components/Modal';
import { Alert, Badge, Button, EmptyState, PageHeader } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { apiRequest } from '../lib/api';
import { formatBytes, formatRelativeTime } from '../lib/format';
import {
  buildFolderPathOptions,
  copyToClipboard,
  type FolderPathInput,
} from '../lib/ui-helpers';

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

interface RoutingRuleItem {
  id: string;
  name: string;
  priority: number;
  isEnabled: boolean;
  matchFolderId: string | null;
  matchMimePrefix: string | null;
  matchExtension: string | null;
  minSizeBytes: number | null;
  maxSizeBytes: number | null;
  targetAccountId: string | null;
  policyOverride: RoutingPolicy | null;
  createdAt: string;
}

interface StorageAccountOption {
  id: string;
  displayName: string;
  status: string;
  isEnabled: boolean;
}

const POLICY_LABELS: Record<RoutingPolicy, string> = {
  most_available: 'Most Available',
  round_robin: 'Round-Robin',
  priority: 'Priority Order',
};

const MB_BYTES = 1024 * 1024;

function parseMbToBytes(raw: string): number | null | 'invalid' {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return 'invalid';
  const bytes = Math.round(parsed * MB_BYTES);
  return Number.isSafeInteger(bytes) ? bytes : 'invalid';
}

function bytesToMbInput(bytes: number | null): string {
  if (bytes === null) return '';
  const mb = bytes / MB_BYTES;
  return Number.isInteger(mb) ? String(mb) : String(Number(mb.toFixed(2)));
}

function RoutingRulesSection() {
  const { toast } = useToast();
  const nameId = useId();
  const priorityId = useId();
  const enabledId = useId();
  const folderId = useId();
  const mimeId = useId();
  const extId = useId();
  const minSizeId = useId();
  const maxSizeId = useId();
  const targetAccountId = useId();
  const policyOverrideId = useId();

  const [rules, setRules] = useState<RoutingRuleItem[]>([]);
  const [accounts, setAccounts] = useState<StorageAccountOption[]>([]);
  const [folders, setFolders] = useState<FolderPathInput[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [busyRuleId, setBusyRuleId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<RoutingRuleItem | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<RoutingRuleItem | null>(null);
  const [formName, setFormName] = useState('');
  const [formPriority, setFormPriority] = useState('100');
  const [formEnabled, setFormEnabled] = useState(true);
  const [formFolderId, setFormFolderId] = useState('');
  const [formMimePrefix, setFormMimePrefix] = useState('');
  const [formExtension, setFormExtension] = useState('');
  const [formMinMb, setFormMinMb] = useState('');
  const [formMaxMb, setFormMaxMb] = useState('');
  const [formTargetAccountId, setFormTargetAccountId] = useState('');
  const [formPolicyOverride, setFormPolicyOverride] = useState('');
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  const folderOptions = useMemo(() => buildFolderPathOptions(folders), [folders]);
  const folderLabelMap = useMemo(
    () => new Map(folderOptions.map((option) => [option.id, option.label])),
    [folderOptions],
  );
  const accountLabelMap = useMemo(
    () => new Map(accounts.map((account) => [account.id, account.displayName])),
    [accounts],
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError('');

    void Promise.all([
      apiRequest<RoutingRuleItem[]>('/api/routing-rules'),
      apiRequest<StorageAccountOption[]>('/api/storage-accounts').catch(() => [] as StorageAccountOption[]),
      apiRequest<FolderPathInput[]>('/api/folders/tree').catch(() => [] as FolderPathInput[]),
    ])
      .then(([ruleRows, accountRows, folderRows]) => {
        if (cancelled) return;
        setRules(ruleRows);
        setAccounts(accountRows);
        setFolders(folderRows);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : 'Failed to load routing rules');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const openCreateModal = () => {
    setEditingRule(null);
    setFormName('');
    setFormPriority('100');
    setFormEnabled(true);
    setFormFolderId('');
    setFormMimePrefix('');
    setFormExtension('');
    setFormMinMb('');
    setFormMaxMb('');
    setFormTargetAccountId('');
    setFormPolicyOverride('');
    setFormError('');
    setModalOpen(true);
  };

  const openEditModal = (rule: RoutingRuleItem) => {
    setEditingRule(rule);
    setFormName(rule.name);
    setFormPriority(String(rule.priority));
    setFormEnabled(rule.isEnabled);
    setFormFolderId(rule.matchFolderId ?? '');
    setFormMimePrefix(rule.matchMimePrefix ?? '');
    setFormExtension(rule.matchExtension ?? '');
    setFormMinMb(bytesToMbInput(rule.minSizeBytes));
    setFormMaxMb(bytesToMbInput(rule.maxSizeBytes));
    setFormTargetAccountId(rule.targetAccountId ?? '');
    setFormPolicyOverride(rule.policyOverride ?? '');
    setFormError('');
    setModalOpen(true);
  };

  const sortRules = (list: RoutingRuleItem[]) =>
    [...list].sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    });

  const handleSaveRule = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = formName.trim();
    if (!trimmedName) {
      setFormError('Rule name is required.');
      return;
    }

    const parsedPriority = Number.parseInt(formPriority, 10);
    if (!Number.isFinite(parsedPriority) || parsedPriority < 0 || parsedPriority > 10_000) {
      setFormError('Priority must be an integer between 0 and 10000.');
      return;
    }

    const minSizeBytes = parseMbToBytes(formMinMb);
    const maxSizeBytes = parseMbToBytes(formMaxMb);
    if (minSizeBytes === 'invalid' || maxSizeBytes === 'invalid') {
      setFormError('Size bounds must be non-negative numbers.');
      return;
    }
    if (minSizeBytes !== null && maxSizeBytes !== null && minSizeBytes > maxSizeBytes) {
      setFormError('Minimum size must be less than or equal to maximum size.');
      return;
    }

    if (!formTargetAccountId && !formPolicyOverride) {
      setFormError('Select a target Drive, a policy override, or both.');
      return;
    }

    setSaving(true);
    setFormError('');
    const payload = {
      name: trimmedName,
      priority: parsedPriority,
      isEnabled: formEnabled,
      matchFolderId: formFolderId || null,
      matchMimePrefix: formMimePrefix.trim() || null,
      matchExtension: formExtension.trim() || null,
      minSizeBytes,
      maxSizeBytes,
      targetAccountId: formTargetAccountId || null,
      policyOverride: (formPolicyOverride as RoutingPolicy) || null,
    };

    try {
      if (editingRule) {
        const updated = await apiRequest<RoutingRuleItem>(`/api/routing-rules/${editingRule.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setRules((prev) => sortRules(prev.map((r) => (r.id === updated.id ? updated : r))));
        toast.success(`Updated routing rule "${updated.name}".`);
      } else {
        const created = await apiRequest<RoutingRuleItem>('/api/routing-rules', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setRules((prev) => sortRules([...prev, created]));
        toast.success(`Created routing rule "${created.name}".`);
      }
      setModalOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save routing rule');
    } finally {
      setSaving(false);
    }
  };

  const toggleRuleEnabled = async (rule: RoutingRuleItem) => {
    setBusyRuleId(rule.id);
    try {
      const updated = await apiRequest<RoutingRuleItem>(`/api/routing-rules/${rule.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isEnabled: !rule.isEnabled }),
      });
      setRules((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      toast.success(`${updated.isEnabled ? 'Enabled' : 'Paused'} rule "${updated.name}".`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update routing rule');
    } finally {
      setBusyRuleId(null);
    }
  };

  const deleteRule = async (rule: RoutingRuleItem) => {
    try {
      await apiRequest(`/api/routing-rules/${rule.id}`, { method: 'DELETE' });
      setRules((prev) => prev.filter((r) => r.id !== rule.id));
      toast.success(`Deleted routing rule "${rule.name}".`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to delete routing rule';
      toast.error(msg);
      throw err instanceof Error ? err : new Error(msg);
    }
  };

  const formatMatchSummary = (rule: RoutingRuleItem) => {
    const parts: string[] = [];
    if (rule.matchFolderId) {
      parts.push(`Folder: ${folderLabelMap.get(rule.matchFolderId) ?? 'Folder'}`);
    }
    if (rule.matchMimePrefix) {
      parts.push(`MIME: ${rule.matchMimePrefix}`);
    }
    if (rule.matchExtension) {
      parts.push(`Ext: .${rule.matchExtension}`);
    }
    if (rule.minSizeBytes !== null && rule.maxSizeBytes !== null) {
      parts.push(`${formatBytes(rule.minSizeBytes)}–${formatBytes(rule.maxSizeBytes)}`);
    } else if (rule.minSizeBytes !== null) {
      parts.push(`≥ ${formatBytes(rule.minSizeBytes)}`);
    } else if (rule.maxSizeBytes !== null) {
      parts.push(`≤ ${formatBytes(rule.maxSizeBytes)}`);
    }
    return parts.length > 0 ? parts.join(' · ') : 'All auto-routed uploads';
  };

  return (
    <div className="p-5 sm:p-6 rounded-2xl surface-card space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-bold text-zinc-900 dark:text-zinc-100">Conditional Routing Rules</h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
            First matching enabled rule (lowest priority number) wins. Target Drive falls back gracefully if full or unavailable.
          </p>
        </div>
        <Button size="sm" variant="primary" onClick={openCreateModal}>
          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Add Rule</span>
        </Button>
      </div>

      {loadError && (
        <Alert tone="error" onDismiss={() => setLoadError('')}>
          {loadError}
        </Alert>
      )}

      {loading ? (
        <p className="text-xs text-zinc-500 dark:text-zinc-400 py-2">Loading routing rules...</p>
      ) : rules.length === 0 ? (
        <EmptyState
          icon={Route}
          title="No conditional routing rules"
          description="Route uploads by folder, MIME prefix, extension, or file size to a specific Drive or policy."
          className="py-8"
        />
      ) : (
        <div className="divide-y divide-zinc-200/70 dark:divide-white/10">
          {rules.map((rule) => {
            const targetLabel = rule.targetAccountId
              ? accountLabelMap.get(rule.targetAccountId) ?? 'Drive'
              : null;
            return (
              <div
                key={rule.id}
                className="py-3 flex flex-wrap items-center justify-between gap-3 text-sm"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="indigo" className="tabular-nums">
                      #{rule.priority}
                    </Badge>
                    <span className="font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                      {rule.name}
                    </span>
                    <Badge tone={rule.isEnabled ? 'success' : 'neutral'} dot>
                      {rule.isEnabled ? 'Enabled' : 'Paused'}
                    </Badge>
                  </div>
                  <div className="text-xs text-zinc-500 dark:text-zinc-400 break-words">
                    {formatMatchSummary(rule)}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-600 dark:text-zinc-300">
                    {targetLabel && <Badge tone="neutral">Drive: {targetLabel}</Badge>}
                    {rule.policyOverride && (
                      <Badge tone="neutral">
                        {targetLabel ? 'Fallback' : 'Policy'}: {POLICY_LABELS[rule.policyOverride]}
                      </Badge>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <label className="inline-flex items-center gap-1.5 text-xs text-zinc-600 dark:text-zinc-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={rule.isEnabled}
                      disabled={busyRuleId === rule.id}
                      onChange={() => void toggleRuleEnabled(rule)}
                      aria-label={`Toggle ${rule.name}`}
                      className="accent-indigo-600 w-4 h-4 cursor-pointer disabled:opacity-50"
                    />
                    <span className="hidden sm:inline">{rule.isEnabled ? 'On' : 'Off'}</span>
                  </label>
                  <Button
                    size="icon"
                    variant="ghost"
                    onClick={() => openEditModal(rule)}
                    aria-label={`Edit ${rule.name}`}
                    title="Edit rule"
                  >
                    <Pencil className="w-4 h-4" aria-hidden="true" />
                  </Button>
                  <Button
                    size="icon"
                    variant="outline-danger"
                    onClick={() => setDeleteTarget(rule)}
                    aria-label={`Delete ${rule.name}`}
                    title="Delete rule"
                  >
                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Modal
        open={modalOpen}
        onClose={() => {
          if (!saving) setModalOpen(false);
        }}
        title={editingRule ? 'Edit Routing Rule' : 'Add Routing Rule'}
        subtitle="Rules run in ascending priority order on auto-routed uploads."
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={(e) => void handleSaveRule(e)} className="space-y-4">
          {formError && <Alert tone="error">{formError}</Alert>}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label
                htmlFor={nameId}
                className="block text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-1"
              >
                Rule Name
              </label>
              <input
                id={nameId}
                required
                maxLength={120}
                placeholder="e.g. Route large videos"
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                className="input-field py-2"
              />
            </div>
            <div>
              <label
                htmlFor={priorityId}
                className="block text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-1"
              >
                Priority
              </label>
              <input
                id={priorityId}
                type="number"
                min="0"
                max="10000"
                required
                value={formPriority}
                onChange={(e) => setFormPriority(e.target.value)}
                className="input-field py-2 tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor={folderId}
                className="block text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-1"
              >
                Folder (optional)
              </label>
              <select
                id={folderId}
                value={formFolderId}
                onChange={(e) => setFormFolderId(e.target.value)}
                className="input-field py-2"
              >
                <option value="">Any folder</option>
                {folderOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor={mimeId}
                className="block text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-1"
              >
                MIME Prefix (optional)
              </label>
              <input
                id={mimeId}
                placeholder="e.g. video/"
                value={formMimePrefix}
                onChange={(e) => setFormMimePrefix(e.target.value)}
                className="input-field py-2"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label
                htmlFor={extId}
                className="block text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-1"
              >
                Extension
              </label>
              <input
                id={extId}
                placeholder="e.g. mp4"
                value={formExtension}
                onChange={(e) => setFormExtension(e.target.value)}
                className="input-field py-2"
              />
            </div>
            <div>
              <label
                htmlFor={minSizeId}
                className="block text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-1"
              >
                Min Size (MB)
              </label>
              <input
                id={minSizeId}
                type="number"
                min="0"
                step="any"
                placeholder="Any"
                value={formMinMb}
                onChange={(e) => setFormMinMb(e.target.value)}
                className="input-field py-2 tabular-nums"
              />
            </div>
            <div>
              <label
                htmlFor={maxSizeId}
                className="block text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-1"
              >
                Max Size (MB)
              </label>
              <input
                id={maxSizeId}
                type="number"
                min="0"
                step="any"
                placeholder="Any"
                value={formMaxMb}
                onChange={(e) => setFormMaxMb(e.target.value)}
                className="input-field py-2 tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor={targetAccountId}
                className="block text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-1"
              >
                Target Drive
              </label>
              <select
                id={targetAccountId}
                value={formTargetAccountId}
                onChange={(e) => setFormTargetAccountId(e.target.value)}
                className="input-field py-2"
              >
                <option value="">None (use policy)</option>
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.displayName}
                    {!account.isEnabled || account.status !== 'connected' ? ` (${account.status})` : ''}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor={policyOverrideId}
                className="block text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-1"
              >
                Policy Override
              </label>
              <select
                id={policyOverrideId}
                value={formPolicyOverride}
                onChange={(e) => setFormPolicyOverride(e.target.value)}
                className="input-field py-2"
              >
                <option value="">Default global policy</option>
                <option value="most_available">Most Available Space</option>
                <option value="round_robin">Round-Robin</option>
                <option value="priority">Priority Order</option>
              </select>
            </div>
          </div>

          <label
            htmlFor={enabledId}
            className="inline-flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300 cursor-pointer"
          >
            <input
              id={enabledId}
              type="checkbox"
              checked={formEnabled}
              onChange={(e) => setFormEnabled(e.target.checked)}
              className="accent-indigo-600 w-4 h-4 cursor-pointer"
            />
            <span>Rule enabled</span>
          </label>

          <div className="flex justify-end gap-2 pt-1">
            <Button variant="secondary" onClick={() => setModalOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={saving}>
              {saving ? 'Saving...' : editingRule ? 'Save Rule' : 'Create Rule'}
            </Button>
          </div>
        </form>
      </Modal>

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Delete Routing Rule"
        message={
          deleteTarget
            ? `Delete routing rule "${deleteTarget.name}"? Future uploads will fall through to remaining rules or your default routing policy.`
            : 'Delete this routing rule?'
        }
        confirmLabel="Delete Rule"
        danger
        onClose={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return;
          await deleteRule(deleteTarget);
        }}
      />
    </div>
  );
}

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
          className="space-y-5 focus:outline-none"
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

          <RoutingRulesSection />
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
