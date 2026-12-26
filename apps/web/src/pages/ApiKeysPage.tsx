import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Check, Copy, KeyRound, Plus, Trash2 } from 'lucide-react';
import { ConfirmModal } from '../components/Modal';
import {
  Alert,
  Badge,
  Button,
  EmptyState,
  PageHeader,
  TableSkeleton,
} from '../components/ui';
import { useToast } from '../context/ToastContext';
import { apiRequest } from '../lib/api';
import { formatRelativeTime } from '../lib/format';
import { copyToClipboard } from '../lib/ui-helpers';

interface ApiKeyRow {
  id: string;
  name: string;
  keyPrefix: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

export function ApiKeysPage() {
  const { toast } = useToast();
  const nameInputId = useId();
  const expiryInputId = useId();
  const copiedTimerRef = useRef<number | null>(null);

  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [name, setName] = useState('');
  const [expiresInDays, setExpiresInDays] = useState('');
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [revokeTarget, setRevokeTarget] = useState<ApiKeyRow | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  const load = useCallback(async (options?: { showSkeleton?: boolean }) => {
    if (options?.showSkeleton) {
      setLoading(true);
      setError('');
    }
    try {
      const res = await apiRequest<ApiKeyRow[]>('/api/api-keys');
      setKeys(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load API keys');
    } finally {
      if (options?.showSkeleton) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void load({ showSkeleton: true });
  }, [load]);

  const createKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('Please enter a name for the API key.');
      return;
    }

    setCreating(true);
    setError('');
    try {
      const days = Number.parseInt(expiresInDays, 10);
      const res = await apiRequest<{ rawKey: string }>('/api/api-keys', {
        method: 'POST',
        body: JSON.stringify({
          name: trimmedName,
          expiresInDays: Number.isFinite(days) && days > 0 ? days : null,
        }),
      });
      setRevealedKey(res.rawKey);
      setCopied(false);
      setName('');
      setExpiresInDays('');
      await load();
      toast.success('API key generated. Copy it now — it will not be shown again.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to generate API key';
      setError(msg);
      toast.error(msg);
    } finally {
      setCreating(false);
    }
  };

  const handleCopyKey = async () => {
    if (!revealedKey) return;
    const ok = await copyToClipboard(revealedKey);
    if (ok) {
      setCopied(true);
      toast.success('API key copied to clipboard.');
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => setCopied(false), 1600);
    } else {
      toast.error('Unable to copy automatically. Select the key and copy it manually.');
    }
  };

  const origin = window.location.origin;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Developer API Keys"
        description="Generate keys for programmatic streaming uploads via POST /api/v1/uploads."
      />

      {error && (
        <Alert tone="error" onDismiss={() => setError('')}>
          {error}
        </Alert>
      )}

      <form
        onSubmit={(e) => void createKey(e)}
        className="surface-card rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-end gap-3"
      >
        <div className="w-full sm:flex-1 sm:min-w-[200px]">
          <label
            htmlFor={nameInputId}
            className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-400"
          >
            Key name
          </label>
          <input
            id={nameInputId}
            required
            placeholder="e.g. CI Backups"
            value={name}
            onChange={(e) => setName(e.target.value)}
            disabled={creating}
            className="input-field"
          />
        </div>
        <div className="w-full sm:w-40">
          <label
            htmlFor={expiryInputId}
            className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-400"
          >
            Expiry (days, optional)
          </label>
          <input
            id={expiryInputId}
            type="number"
            min="1"
            max="3650"
            placeholder="Never"
            value={expiresInDays}
            onChange={(e) => setExpiresInDays(e.target.value)}
            disabled={creating}
            className="input-field tabular-nums"
          />
        </div>
        <Button type="submit" variant="primary" loading={creating} className="w-full sm:w-auto">
          {!creating && <Plus className="w-4 h-4" aria-hidden="true" />}
          {creating ? 'Generating...' : 'Generate Key'}
        </Button>
      </form>

      {revealedKey && (
        <div className="surface-card rounded-2xl border-amber-500/40 p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold text-amber-700 dark:text-amber-300">
              Copy your API key now — it will not be shown again:
            </span>
            <Button variant="secondary" size="sm" onClick={() => void handleCopyKey()}>
              {copied ? (
                <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              ) : (
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
          <code className="block rounded-xl border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs text-emerald-300 break-all">
            {revealedKey}
          </code>
        </div>
      )}

      {loading ? (
        <TableSkeleton rows={3} cols={5} />
      ) : keys.length === 0 ? (
        <EmptyState
          icon={KeyRound}
          title="No API keys yet"
          description="Generate a key above to authenticate programmatic uploads to /api/v1/uploads."
        />
      ) : (
        <div className="surface-card overflow-x-auto rounded-2xl">
          <table className="w-full text-sm text-left">
            <thead className="table-head">
              <tr>
                <th className="p-2.5 sm:p-3.5">Name</th>
                <th className="hidden sm:table-cell p-2.5 sm:p-3.5">Prefix</th>
                <th className="hidden sm:table-cell p-2.5 sm:p-3.5">Last Used</th>
                <th className="hidden sm:table-cell p-2.5 sm:p-3.5">Status</th>
                <th className="p-2.5 sm:p-3.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200/70 dark:divide-white/5">
              {keys.map((apiKey) => (
                <tr key={apiKey.id}>
                  <td className="p-2.5 sm:p-3.5 font-medium text-zinc-900 dark:text-zinc-100">
                    <div>{apiKey.name}</div>
                    <div className="sm:hidden mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-normal text-zinc-500 dark:text-zinc-400">
                      <span className="font-mono">
                        {apiKey.keyPrefix}... · {formatRelativeTime(apiKey.lastUsedAt)}
                      </span>
                      <Badge tone={apiKey.revokedAt ? 'danger' : 'success'} dot>
                        {apiKey.revokedAt ? 'Revoked' : 'Active'}
                      </Badge>
                    </div>
                  </td>
                  <td className="hidden sm:table-cell p-2.5 sm:p-3.5 font-mono text-xs text-zinc-600 dark:text-zinc-300">
                    {apiKey.keyPrefix}...
                  </td>
                  <td className="hidden sm:table-cell p-2.5 sm:p-3.5 text-xs text-zinc-500 dark:text-zinc-400">
                    {formatRelativeTime(apiKey.lastUsedAt)}
                  </td>
                  <td className="hidden sm:table-cell p-2.5 sm:p-3.5">
                    <Badge tone={apiKey.revokedAt ? 'danger' : 'success'} dot>
                      {apiKey.revokedAt ? 'Revoked' : 'Active'}
                    </Badge>
                  </td>
                  <td className="p-2.5 sm:p-3.5 text-right">
                    {!apiKey.revokedAt && (
                      <Button
                        variant="outline-danger"
                        size="sm"
                        aria-label={`Revoke ${apiKey.name}`}
                        onClick={() => setRevokeTarget(apiKey)}
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        Revoke
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="min-w-0 rounded-2xl border border-zinc-800 bg-zinc-950 p-4 text-xs font-mono text-zinc-100 space-y-2.5 overflow-x-auto">
          <div className="font-sans text-sm font-bold text-cyan-400">cURL Example</div>
          <pre>{`curl -X POST ${origin}/api/v1/uploads \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -F "file=@archive.zip"`}</pre>
        </div>

        <div className="min-w-0 rounded-2xl border border-zinc-800 bg-zinc-950 p-4 text-xs font-mono text-zinc-100 space-y-2.5 overflow-x-auto">
          <div className="font-sans text-sm font-bold text-indigo-400">JavaScript Example</div>
          <pre>{`const form = new FormData();
form.append("file", file);
const res = await fetch("${origin}/api/v1/uploads", {
  method: "POST",
  headers: { Authorization: \`Bearer \${API_KEY}\` },
  body: form,
});
const data = await res.json();`}</pre>
        </div>
      </div>

      <ConfirmModal
        open={Boolean(revokeTarget)}
        title="Revoke API Key"
        message={
          revokeTarget
            ? `Revoke "${revokeTarget.name}"? Any scripts or services using this key will immediately lose access.`
            : 'Revoke this API key? Any scripts or services using this key will immediately lose access.'
        }
        confirmLabel="Revoke Key"
        danger
        onClose={() => setRevokeTarget(null)}
        onConfirm={async () => {
          if (!revokeTarget) return;
          const target = revokeTarget;
          try {
            await apiRequest(`/api/api-keys/${target.id}`, { method: 'DELETE' });
            await load();
            toast.success(`Revoked API key "${target.name}".`);
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Failed to revoke API key';
            toast.error(msg);
            throw err;
          }
        }}
      />
    </div>
  );
}
