import React, { useCallback, useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatRelativeTime } from '../lib/format';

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
  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [name, setName] = useState('');
  const [expiresInDays, setExpiresInDays] = useState('');
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const res = await apiRequest<ApiKeyRow[]>('/api/api-keys');
      setKeys(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load API keys');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const createKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const days = Number.parseInt(expiresInDays, 10);
      const res = await apiRequest<{ rawKey: string }>('/api/api-keys', {
        method: 'POST',
        body: JSON.stringify({
          name,
          expiresInDays: Number.isFinite(days) && days > 0 ? days : null,
        }),
      });
      setRevealedKey(res.rawKey);
      setName('');
      setExpiresInDays('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate API key');
    }
  };

  const revoke = async (id: string) => {
    await apiRequest(`/api/api-keys/${id}`, { method: 'DELETE' });
    await load();
  };

  const origin = window.location.origin;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight">Developer API Keys</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Programmatic streaming uploads via <code className="font-mono">POST /api/v1/uploads</code>.
        </p>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-500 text-sm">
          {error}
        </div>
      )}

      <form onSubmit={(e) => void createKey(e)} className="flex flex-wrap gap-2 max-w-xl">
        <input
          required
          placeholder="Key name (e.g., CI Backups)"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="w-full sm:flex-1 sm:min-w-[200px] px-3.5 py-2 rounded-xl border border-slate-300/80 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 text-sm"
        />
        <input
          type="number"
          min="1"
          max="3650"
          placeholder="Expiry (days)"
          value={expiresInDays}
          onChange={(e) => setExpiresInDays(e.target.value)}
          className="flex-1 sm:flex-none sm:w-32 px-3 py-2 rounded-xl border border-slate-300/80 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 text-sm"
        />
        <button
          type="submit"
          className="flex-1 sm:flex-none px-4 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 text-white text-sm font-semibold shadow-lg shadow-indigo-500/25"
        >
          Generate Key
        </button>
      </form>

      {revealedKey && (
        <div className="p-4 rounded-2xl glass-panel border border-amber-400/50 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-bold text-amber-600 dark:text-amber-300">
              Copy your API key now — it will not be shown again:
            </span>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(revealedKey);
                setCopied(true);
                setTimeout(() => setCopied(false), 1600);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500 text-white text-xs font-semibold"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <code className="block p-2.5 rounded-xl bg-slate-900 text-emerald-300 font-mono text-xs break-all">
            {revealedKey}
          </code>
        </div>
      )}

      <div className="rounded-2xl glass-panel overflow-x-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-slate-500/10 text-xs uppercase text-slate-500">
            <tr>
              <th className="p-3">Name</th>
              <th className="hidden sm:table-cell p-3">Prefix</th>
              <th className="hidden sm:table-cell p-3">Last Used</th>
              <th className="p-3">Status</th>
              <th className="p-3 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200/50 dark:divide-slate-800/70">
            {keys.map((k) => (
              <tr key={k.id}>
                <td className="p-3 font-medium">
                  <div>{k.name}</div>
                  <div className="sm:hidden text-xs text-slate-500 mt-0.5 font-mono">
                    {k.keyPrefix}... · {formatRelativeTime(k.lastUsedAt)}
                  </div>
                </td>
                <td className="hidden sm:table-cell p-3 font-mono text-xs">{k.keyPrefix}...</td>
                <td className="hidden sm:table-cell p-3 text-xs text-slate-500">{formatRelativeTime(k.lastUsedAt)}</td>
                <td className="p-3 text-xs">{k.revokedAt ? 'Revoked' : 'Active'}</td>
                <td className="p-3 text-right">
                  {!k.revokedAt && (
                    <button
                      type="button"
                      onClick={() => void revoke(k.id)}
                      className="text-xs text-rose-500 hover:underline"
                    >
                      Revoke
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="min-w-0 p-4 rounded-2xl bg-slate-900/95 text-slate-100 text-xs font-mono space-y-2.5 overflow-x-auto border border-slate-800">
          <div className="text-cyan-400 font-sans font-bold text-sm">cURL Example</div>
          <pre>{`curl -X POST ${origin}/api/v1/uploads \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -H "X-File-Size: $(stat -c%s archive.zip)" \\
  -F "file=@archive.zip"`}</pre>
        </div>

        <div className="min-w-0 p-4 rounded-2xl bg-slate-900/95 text-slate-100 text-xs font-mono space-y-2.5 overflow-x-auto border border-slate-800">
          <div className="text-indigo-400 font-sans font-bold text-sm">JavaScript Example</div>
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
    </div>
  );
}
