import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, Code2, Copy, Link2, Lock, UploadCloud, UserPlus } from 'lucide-react';
import { useToast } from '../context/ToastContext';
import { apiRequest } from '../lib/api';
import { copyToClipboard } from '../lib/ui-helpers';
import { Modal } from './Modal';
import { Alert, Button } from './ui';

interface ShareModalProps {
  open: boolean;
  onClose: () => void;
  target: { type: 'file' | 'folder'; id: string; name: string } | null;
}

export function ShareModal({ open, onClose, target }: ShareModalProps) {
  const { toast } = useToast();
  const idPrefix = useId();
  const copyTimerRef = useRef<number | null>(null);
  const requestGenRef = useRef(0);

  const [tab, setTab] = useState<'public' | 'invite'>('public');

  // Public share state
  const [shareMode, setShareMode] = useState<'view' | 'upload'>('view');
  const [allowDownload, setAllowDownload] = useState(true);
  const [maxDownloads, setMaxDownloads] = useState('');
  const [maxFileSizeMb, setMaxFileSizeMb] = useState('');
  const [maxTotalMb, setMaxTotalMb] = useState('');
  const [password, setPassword] = useState('');
  const [expiresHours, setExpiresHours] = useState('');
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [createdMode, setCreatedMode] = useState<'view' | 'upload'>('view');
  const [copiedType, setCopiedType] = useState<'link' | 'embed' | null>(null);

  // Private invite state
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'viewer' | 'editor'>('viewer');
  const [inviteDownload, setInviteDownload] = useState(true);
  const [inviteDelete, setInviteDelete] = useState(false);

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    requestGenRef.current += 1;
    setTab('public');
    setShareMode('view');
    setAllowDownload(true);
    setMaxDownloads('');
    setMaxFileSizeMb('');
    setMaxTotalMb('');
    setPassword('');
    setExpiresHours('');
    setCreatedToken(null);
    setCreatedMode('view');
    setCopiedType(null);
    setInviteEmail('');
    setInviteRole('viewer');
    setInviteDownload(true);
    setInviteDelete(false);
    setBusy(false);
    setNotice('');
    setError('');
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, [open, target?.id, target?.type]);

  useEffect(() => {
    return () => {
      requestGenRef.current += 1;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  if (!target) return null;

  const publicTabId = `${idPrefix}-tab-public`;
  const inviteTabId = `${idPrefix}-tab-invite`;
  const publicPanelId = `${idPrefix}-panel-public`;
  const invitePanelId = `${idPrefix}-panel-invite`;
  const shareUrlId = `${idPrefix}-share-url`;
  const embedCodeId = `${idPrefix}-embed-code`;
  const allowDownloadId = `${idPrefix}-allow-download`;
  const maxDownloadsId = `${idPrefix}-max-downloads`;
  const maxFileSizeId = `${idPrefix}-max-file-size`;
  const maxTotalId = `${idPrefix}-max-total`;
  const passwordId = `${idPrefix}-password`;
  const expiresHoursId = `${idPrefix}-expires-hours`;
  const inviteEmailId = `${idPrefix}-invite-email`;
  const inviteRoleId = `${idPrefix}-invite-role`;
  const inviteDownloadId = `${idPrefix}-invite-download`;
  const inviteDeleteId = `${idPrefix}-invite-delete`;

  const switchTab = (nextTab: 'public' | 'invite') => {
    setTab(nextTab);
    setError('');
    setNotice('');
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const nextTab = tab === 'public' ? 'invite' : 'public';
      switchTab(nextTab);
      document.getElementById(nextTab === 'public' ? publicTabId : inviteTabId)?.focus();
    }
  };

  const createPublicLink = async (e: React.FormEvent) => {
    e.preventDefault();
    const requestGen = ++requestGenRef.current;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const hours = Number.parseFloat(expiresHours);
      const expiresAt =
        Number.isFinite(hours) && hours > 0
          ? new Date(Date.now() + hours * 3600_000).toISOString()
          : null;

      const isUploadMode = target.type === 'folder' && shareMode === 'upload';
      const parsedMaxDownloads = maxDownloads.trim() ? Number(maxDownloads.trim()) : null;
      const parsedMaxFileSizeBytes = maxFileSizeMb.trim()
        ? Math.round(Number.parseFloat(maxFileSizeMb) * 1024 * 1024)
        : null;
      const parsedMaxTotalBytes = maxTotalMb.trim()
        ? Math.round(Number.parseFloat(maxTotalMb) * 1024 * 1024)
        : null;

      if (!isUploadMode && parsedMaxDownloads !== null && (!Number.isInteger(parsedMaxDownloads) || parsedMaxDownloads <= 0)) {
        setError('Max downloads must be a positive whole number.');
        setBusy(false);
        return;
      }
      if (isUploadMode && parsedMaxFileSizeBytes !== null && (!Number.isFinite(parsedMaxFileSizeBytes) || parsedMaxFileSizeBytes <= 0)) {
        setError('Max file size must be greater than 0 MB.');
        setBusy(false);
        return;
      }
      if (isUploadMode && parsedMaxTotalBytes !== null && (!Number.isFinite(parsedMaxTotalBytes) || parsedMaxTotalBytes <= 0)) {
        setError('Total upload limit must be greater than 0 MB.');
        setBusy(false);
        return;
      }

      const res = await apiRequest<{ token: string; mode?: 'view' | 'upload' }>('/api/shares', {
        method: 'POST',
        body: JSON.stringify({
          ...(target.type === 'file' ? { fileId: target.id } : { folderId: target.id }),
          mode: isUploadMode ? 'upload' : 'view',
          allowDownload: isUploadMode ? false : allowDownload,
          maxDownloads: isUploadMode ? null : parsedMaxDownloads,
          maxFileSizeBytes: isUploadMode ? parsedMaxFileSizeBytes : null,
          maxTotalBytes: isUploadMode ? parsedMaxTotalBytes : null,
          password: password.trim() || null,
          expiresAt,
        }),
      });
      if (requestGen !== requestGenRef.current) return;
      setCreatedToken(res.token);
      setCreatedMode(isUploadMode ? 'upload' : 'view');
      setPassword('');
    } catch (err) {
      if (requestGen !== requestGenRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to create share link');
    } finally {
      if (requestGen === requestGenRef.current) setBusy(false);
    }
  };

  const sendInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    const requestGen = ++requestGenRef.current;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await apiRequest('/api/permissions', {
        method: 'POST',
        body: JSON.stringify({
          email: inviteEmail.trim(),
          ...(target.type === 'file' ? { fileId: target.id } : { folderId: target.id }),
          role: inviteRole,
          allowDownload: inviteRole === 'editor' ? true : inviteDownload,
          allowDelete: inviteRole === 'editor' ? inviteDelete : false,
        }),
      });
      if (requestGen !== requestGenRef.current) return;
      setNotice(`Shared with ${inviteEmail.trim()} as ${inviteRole}.`);
      setInviteEmail('');
    } catch (err) {
      if (requestGen !== requestGenRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to invite user');
    } finally {
      if (requestGen === requestGenRef.current) setBusy(false);
    }
  };

  const shareUrl = createdToken
    ? `${window.location.origin}/${createdMode === 'upload' ? 'r' : 's'}/${createdToken}`
    : '';
  const embedHtml =
    createdToken && createdMode === 'view'
      ? `<iframe src="${window.location.origin}/embed/${createdToken}" width="100%" height="600" allowfullscreen></iframe>`
      : '';

  const copyText = async (text: string, type: 'link' | 'embed') => {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedType(type);
      toast.success(
        type === 'link' ? 'Share link copied to clipboard.' : 'Embed code copied to clipboard.',
      );
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedType(null);
      }, 1800);
    } else {
      setCopiedType(null);
      toast.error('Unable to copy to clipboard. Please copy it manually.');
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Share "${target.name}"`}
      subtitle={target.type === 'folder' ? 'Virtual folder & descendants' : 'Single file'}
    >
      <div className="space-y-4">
        <div
          role="tablist"
          aria-label="Sharing options"
          onKeyDown={handleTabKeyDown}
          className="grid grid-cols-2 p-1 rounded-xl bg-zinc-100 dark:bg-zinc-800/70 text-xs font-semibold"
        >
          <button
            id={publicTabId}
            type="button"
            role="tab"
            aria-selected={tab === 'public'}
            aria-controls={publicPanelId}
            tabIndex={tab === 'public' ? 0 : -1}
            onClick={() => switchTab('public')}
            className={`flex items-center justify-center gap-1.5 py-2 rounded-lg transition-colors cursor-pointer ${
              tab === 'public'
                ? 'bg-white dark:bg-zinc-900 text-indigo-600 dark:text-indigo-400 shadow-sm'
                : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" aria-hidden="true" /> Public Link
          </button>
          <button
            id={inviteTabId}
            type="button"
            role="tab"
            aria-selected={tab === 'invite'}
            aria-controls={invitePanelId}
            tabIndex={tab === 'invite' ? 0 : -1}
            onClick={() => switchTab('invite')}
            className={`flex items-center justify-center gap-1.5 py-2 rounded-lg transition-colors cursor-pointer ${
              tab === 'invite'
                ? 'bg-white dark:bg-zinc-900 text-indigo-600 dark:text-indigo-400 shadow-sm'
                : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'
            }`}
          >
            <UserPlus className="w-3.5 h-3.5" aria-hidden="true" /> Invite User
          </button>
        </div>

        {error && <Alert tone="error">{error}</Alert>}
        {notice && <Alert tone="success">{notice}</Alert>}

        {tab === 'public' ? (
          <div id={publicPanelId} role="tabpanel" aria-labelledby={publicTabId}>
            {createdToken ? (
              <div className="space-y-3">
                <Alert tone="success">
                  {createdMode === 'upload'
                    ? 'Upload drop-zone created! Copy it now — the raw token is only shown once.'
                    : 'Share link created! Copy it now — the raw token is only shown once.'}
                </Alert>
                <div className="space-y-1.5">
                  <label
                    htmlFor={shareUrlId}
                    className="block text-xs font-semibold text-zinc-600 dark:text-zinc-400"
                  >
                    {createdMode === 'upload' ? 'Upload Drop-Zone URL' : 'Public Share URL'}
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      id={shareUrlId}
                      readOnly
                      value={shareUrl}
                      className="input-field flex-1 min-w-0 text-xs font-mono"
                    />
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => void copyText(shareUrl, 'link')}
                      className="shrink-0"
                    >
                      {copiedType === 'link' ? (
                        <Check className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      {copiedType === 'link' ? 'Copied' : 'Copy'}
                    </Button>
                  </div>
                </div>
                {createdMode === 'view' && (
                  <div className="space-y-1.5">
                    <label
                      htmlFor={embedCodeId}
                      className="text-xs font-semibold text-zinc-600 dark:text-zinc-400 flex items-center gap-1"
                    >
                      <Code2 className="w-3.5 h-3.5" aria-hidden="true" /> Embed Code
                    </label>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        id={embedCodeId}
                        readOnly
                        value={embedHtml}
                        className="input-field flex-1 min-w-0 text-xs font-mono"
                      />
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void copyText(embedHtml, 'embed')}
                        className="shrink-0"
                      >
                        {copiedType === 'embed' ? (
                          <Check className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        {copiedType === 'embed' ? 'Copied' : 'Copy'}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <form onSubmit={(e) => void createPublicLink(e)} className="space-y-3.5">
                {target.type === 'folder' && (
                  <div
                    role="radiogroup"
                    aria-label="Share link mode"
                    className="grid grid-cols-2 p-1 rounded-xl bg-zinc-100 dark:bg-zinc-800/70 text-xs font-semibold"
                  >
                    <button
                      type="button"
                      role="radio"
                      aria-checked={shareMode === 'view'}
                      onClick={() => setShareMode('view')}
                      className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg transition-colors cursor-pointer ${
                        shareMode === 'view'
                          ? 'bg-white dark:bg-zinc-900 text-indigo-600 dark:text-indigo-400 shadow-sm'
                          : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'
                      }`}
                    >
                      <Link2 className="w-3.5 h-3.5" aria-hidden="true" /> View Link
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={shareMode === 'upload'}
                      onClick={() => setShareMode('upload')}
                      className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg transition-colors cursor-pointer ${
                        shareMode === 'upload'
                          ? 'bg-white dark:bg-zinc-900 text-indigo-600 dark:text-indigo-400 shadow-sm'
                          : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'
                      }`}
                    >
                      <UploadCloud className="w-3.5 h-3.5" aria-hidden="true" /> Upload Drop-Zone
                    </button>
                  </div>
                )}

                {target.type === 'folder' && shareMode === 'upload' ? (
                  <>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      Guests can upload files directly into this folder without seeing existing contents.
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label
                          htmlFor={maxFileSizeId}
                          className="block text-xs font-semibold text-zinc-600 dark:text-zinc-400 mb-1"
                        >
                          Max file size (MB)
                        </label>
                        <input
                          id={maxFileSizeId}
                          type="number"
                          min="0.1"
                          step="any"
                          placeholder="No limit"
                          value={maxFileSizeMb}
                          onChange={(e) => setMaxFileSizeMb(e.target.value)}
                          className="input-field"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor={maxTotalId}
                          className="block text-xs font-semibold text-zinc-600 dark:text-zinc-400 mb-1"
                        >
                          Total upload limit (MB)
                        </label>
                        <input
                          id={maxTotalId}
                          type="number"
                          min="0.1"
                          step="any"
                          placeholder="No limit"
                          value={maxTotalMb}
                          onChange={(e) => setMaxTotalMb(e.target.value)}
                          className="input-field"
                        />
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <label
                      htmlFor={allowDownloadId}
                      className="flex items-center justify-between p-3 rounded-xl border border-zinc-200 dark:border-white/10 bg-zinc-50/70 dark:bg-zinc-900/40 text-sm text-zinc-800 dark:text-zinc-200 cursor-pointer"
                    >
                      <span>Allow file downloads</span>
                      <input
                        id={allowDownloadId}
                        type="checkbox"
                        checked={allowDownload}
                        onChange={(e) => setAllowDownload(e.target.checked)}
                        className="accent-indigo-600 w-4 h-4"
                      />
                    </label>
                    <div>
                      <label
                        htmlFor={maxDownloadsId}
                        className="block text-xs font-semibold text-zinc-600 dark:text-zinc-400 mb-1"
                      >
                        Max downloads (optional)
                      </label>
                      <input
                        id={maxDownloadsId}
                        type="number"
                        min="1"
                        step="1"
                        placeholder="Unlimited"
                        value={maxDownloads}
                        onChange={(e) => setMaxDownloads(e.target.value)}
                        className="input-field"
                      />
                    </div>
                  </>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor={passwordId}
                      className="block text-xs font-semibold text-zinc-600 dark:text-zinc-400 mb-1"
                    >
                      <Lock className="w-3 h-3 inline mr-1" aria-hidden="true" /> Password (optional)
                    </label>
                    <input
                      id={passwordId}
                      type="password"
                      autoComplete="new-password"
                      minLength={8}
                      placeholder="Min 8 characters"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="input-field"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor={expiresHoursId}
                      className="block text-xs font-semibold text-zinc-600 dark:text-zinc-400 mb-1"
                    >
                      Expires in (hours)
                    </label>
                    <input
                      id={expiresHoursId}
                      type="number"
                      min="1"
                      placeholder="Never"
                      value={expiresHours}
                      onChange={(e) => setExpiresHours(e.target.value)}
                      className="input-field"
                    />
                  </div>
                </div>

                <Button type="submit" variant="primary" loading={busy} className="w-full">
                  {busy
                    ? 'Generating...'
                    : target.type === 'folder' && shareMode === 'upload'
                      ? 'Create Drop-Zone Link'
                      : 'Generate Public Link'}
                </Button>
              </form>
            )}
          </div>
        ) : (
          <div id={invitePanelId} role="tabpanel" aria-labelledby={inviteTabId}>
            <form onSubmit={(e) => void sendInvite(e)} className="space-y-3.5">
              <div>
                <label
                  htmlFor={inviteEmailId}
                  className="block text-xs font-semibold text-zinc-600 dark:text-zinc-400 mb-1"
                >
                  Registered User Email
                </label>
                <input
                  id={inviteEmailId}
                  type="email"
                  required
                  placeholder="teammate@example.com"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  className="input-field"
                />
              </div>

              <div>
                <label
                  htmlFor={inviteRoleId}
                  className="block text-xs font-semibold text-zinc-600 dark:text-zinc-400 mb-1"
                >
                  Role
                </label>
                <select
                  id={inviteRoleId}
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as 'viewer' | 'editor')}
                  className="input-field"
                >
                  <option value="viewer">Viewer (preview & optional download)</option>
                  <option value="editor">Editor (upload, rename, move)</option>
                </select>
              </div>

              {inviteRole === 'viewer' ? (
                <label
                  htmlFor={inviteDownloadId}
                  className="flex items-center justify-between p-3 rounded-xl border border-zinc-200 dark:border-white/10 bg-zinc-50/70 dark:bg-zinc-900/40 text-xs text-zinc-700 dark:text-zinc-200 cursor-pointer"
                >
                  <span>Allow viewer to download</span>
                  <input
                    id={inviteDownloadId}
                    type="checkbox"
                    checked={inviteDownload}
                    onChange={(e) => setInviteDownload(e.target.checked)}
                    className="accent-indigo-600 w-4 h-4"
                  />
                </label>
              ) : (
                <label
                  htmlFor={inviteDeleteId}
                  className="flex items-center justify-between p-3 rounded-xl border border-zinc-200 dark:border-white/10 bg-zinc-50/70 dark:bg-zinc-900/40 text-xs text-zinc-700 dark:text-zinc-200 cursor-pointer"
                >
                  <span>Allow editor to delete items</span>
                  <input
                    id={inviteDeleteId}
                    type="checkbox"
                    checked={inviteDelete}
                    onChange={(e) => setInviteDelete(e.target.checked)}
                    className="accent-indigo-600 w-4 h-4"
                  />
                </label>
              )}

              <Button type="submit" variant="primary" loading={busy} className="w-full">
                {busy ? 'Sending...' : 'Grant Access'}
              </Button>
            </form>
          </div>
        )}
      </div>
    </Modal>
  );
}
