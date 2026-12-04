import React, { useState } from 'react';
import { Check, Code2, Copy, Link2, Lock, UserPlus } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { Modal } from './Modal';

interface ShareModalProps {
  open: boolean;
  onClose: () => void;
  target: { type: 'file' | 'folder'; id: string; name: string } | null;
}

export function ShareModal({ open, onClose, target }: ShareModalProps) {
  const [tab, setTab] = useState<'public' | 'invite'>('public');

  // Public share state
  const [allowDownload, setAllowDownload] = useState(true);
  const [password, setPassword] = useState('');
  const [expiresHours, setExpiresHours] = useState('');
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [copiedType, setCopiedType] = useState<'link' | 'embed' | null>(null);

  // Private invite state
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'viewer' | 'editor'>('viewer');
  const [inviteDownload, setInviteDownload] = useState(true);
  const [inviteDelete, setInviteDelete] = useState(false);

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  if (!target) return null;

  const resetAndClose = () => {
    setCreatedToken(null);
    setPassword('');
    setExpiresHours('');
    setInviteEmail('');
    setNotice('');
    setError('');
    onClose();
  };

  const createPublicLink = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const hours = Number.parseFloat(expiresHours);
      const expiresAt =
        Number.isFinite(hours) && hours > 0
          ? new Date(Date.now() + hours * 3600_000).toISOString()
          : null;

      const res = await apiRequest<{ token: string }>('/api/shares', {
        method: 'POST',
        body: JSON.stringify({
          ...(target.type === 'file' ? { fileId: target.id } : { folderId: target.id }),
          allowDownload,
          password: password.trim() || null,
          expiresAt,
        }),
      });
      setCreatedToken(res.token);
      setPassword('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create share link');
    } finally {
      setBusy(false);
    }
  };

  const sendInvite = async (e: React.FormEvent) => {
    e.preventDefault();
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
      setNotice(`Shared with ${inviteEmail.trim()} as ${inviteRole}.`);
      setInviteEmail('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to invite user');
    } finally {
      setBusy(false);
    }
  };

  const shareUrl = createdToken ? `${window.location.origin}/s/${createdToken}` : '';
  const embedHtml = createdToken
    ? `<iframe src="${window.location.origin}/embed/${createdToken}" width="100%" height="600" allowfullscreen></iframe>`
    : '';

  const copyText = async (text: string, type: 'link' | 'embed') => {
    await navigator.clipboard.writeText(text);
    setCopiedType(type);
    setTimeout(() => setCopiedType(null), 1800);
  };

  return (
    <Modal
      open={open}
      onClose={resetAndClose}
      title={`Share "${target.name}"`}
      subtitle={target.type === 'folder' ? 'Virtual folder & descendants' : 'Single file'}
    >
      <div className="space-y-4">
        <div className="grid grid-cols-2 p-1 rounded-xl bg-slate-100/80 dark:bg-slate-800/70 text-xs font-semibold">
          <button
            type="button"
            onClick={() => {
              setTab('public');
              setError('');
              setNotice('');
            }}
            className={`flex items-center justify-center gap-1.5 py-2 rounded-lg transition-colors ${
              tab === 'public'
                ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-sm'
                : 'text-slate-500'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" /> Public Link
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('invite');
              setError('');
              setNotice('');
            }}
            className={`flex items-center justify-center gap-1.5 py-2 rounded-lg transition-colors ${
              tab === 'invite'
                ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-sm'
                : 'text-slate-500'
            }`}
          >
            <UserPlus className="w-3.5 h-3.5" /> Invite User
          </button>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-500 text-xs">
            {error}
          </div>
        )}
        {notice && (
          <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-500 text-xs">
            {notice}
          </div>
        )}

        {tab === 'public' ? (
          createdToken ? (
            <div className="space-y-3">
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-600 dark:text-emerald-300 font-medium">
                Share link created! Copy it now — the raw token is only shown once.
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-500">Public Share URL</label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    readOnly
                    value={shareUrl}
                    className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => void copyText(shareUrl, 'link')}
                    className="px-3 py-2 rounded-xl bg-indigo-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-1 shrink-0"
                  >
                    {copiedType === 'link' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedType === 'link' ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-500 flex items-center gap-1">
                  <Code2 className="w-3.5 h-3.5" /> Embed Code
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    readOnly
                    value={embedHtml}
                    className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => void copyText(embedHtml, 'embed')}
                    className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold shrink-0"
                  >
                    {copiedType === 'embed' ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <form onSubmit={(e) => void createPublicLink(e)} className="space-y-3.5">
              <label className="flex items-center justify-between p-3 rounded-xl border border-slate-200 dark:border-slate-700/70 text-sm cursor-pointer">
                <span>Allow file downloads</span>
                <input
                  type="checkbox"
                  checked={allowDownload}
                  onChange={(e) => setAllowDownload(e.target.checked)}
                  className="accent-indigo-600 w-4 h-4"
                />
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-500 mb-1">
                    <Lock className="w-3 h-3 inline mr-1" /> Password (optional)
                  </label>
                  <input
                    type="password"
                    minLength={4}
                    placeholder="Min 4 characters"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-500 mb-1">
                    Expires in (hours)
                  </label>
                  <input
                    type="number"
                    min="1"
                    placeholder="Never"
                    value={expiresHours}
                    onChange={(e) => setExpiresHours(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 text-sm"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={busy}
                className="w-full py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 text-white text-sm font-semibold shadow-lg shadow-indigo-500/25 disabled:opacity-50"
              >
                {busy ? 'Generating...' : 'Generate Public Link'}
              </button>
            </form>
          )
        ) : (
          <form onSubmit={(e) => void sendInvite(e)} className="space-y-3.5">
            <div>
              <label className="block text-xs font-semibold text-slate-500 mb-1">
                Registered User Email
              </label>
              <input
                type="email"
                required
                placeholder="teammate@example.com"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-500 mb-1">Role</label>
              <select
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as 'viewer' | 'editor')}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 text-sm"
              >
                <option value="viewer">Viewer (preview & optional download)</option>
                <option value="editor">Editor (upload, rename, move)</option>
              </select>
            </div>

            {inviteRole === 'viewer' ? (
              <label className="flex items-center justify-between p-3 rounded-xl border border-slate-200 dark:border-slate-700/70 text-xs cursor-pointer">
                <span>Allow viewer to download</span>
                <input
                  type="checkbox"
                  checked={inviteDownload}
                  onChange={(e) => setInviteDownload(e.target.checked)}
                  className="accent-indigo-600 w-4 h-4"
                />
              </label>
            ) : (
              <label className="flex items-center justify-between p-3 rounded-xl border border-slate-200 dark:border-slate-700/70 text-xs cursor-pointer">
                <span>Allow editor to delete items</span>
                <input
                  type="checkbox"
                  checked={inviteDelete}
                  onChange={(e) => setInviteDelete(e.target.checked)}
                  className="accent-indigo-600 w-4 h-4"
                />
              </label>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 text-white text-sm font-semibold shadow-lg shadow-indigo-500/25 disabled:opacity-50"
            >
              {busy ? 'Sending...' : 'Grant Access'}
            </button>
          </form>
        )}
      </div>
    </Modal>
  );
}
