import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, Copy, FolderLock, KeyRound, Plus, Trash2 } from 'lucide-react';
import { ALL_API_KEY_SCOPES, type ApiKeyScope } from '@akaidrive/shared';
import { ConfirmModal } from '../components/Modal';
import {
  Alert,
  Badge,
  type BadgeTone,
  Button,
  EmptyState,
  PageHeader,
  TableSkeleton,
} from '../components/ui';
import { useToast } from '../context/ToastContext';
import { apiRequest } from '../lib/api';
import { formatRelativeTime } from '../lib/format';
import {
  buildFolderPathOptions,
  copyToClipboard,
  type FolderPathInput,
} from '../lib/ui-helpers';

interface ApiKeyRow {
  id: string;
  name: string;
  keyPrefix: string;
  scopesJson?: ApiKeyScope[];
  scopedFolderId?: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

const SCOPE_META: Record<ApiKeyScope, { label: string; description: string; tone: BadgeTone }> = {
  'files:read': {
    label: 'files:read',
    description: 'List and download files',
    tone: 'indigo',
  },
  'files:write': {
    label: 'files:write',
    description: 'Upload files & create folders',
    tone: 'success',
  },
  'files:delete': {
    label: 'files:delete',
    description: 'Soft-delete files to recycle bin',
    tone: 'warning',
  },
};

function getKeyScopes(apiKey: ApiKeyRow): ApiKeyScope[] {
  if (Array.isArray(apiKey.scopesJson) && apiKey.scopesJson.length > 0) {
    return apiKey.scopesJson;
  }
  return ['files:write'];
}

export function ApiKeysPage() {
  const { toast } = useToast();
  const nameInputId = useId();
  const expiryInputId = useId();
  const folderSelectId = useId();
  const copiedTimerRef = useRef<number | null>(null);
  const snippetTimerRef = useRef<number | null>(null);

  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [folders, setFolders] = useState<FolderPathInput[]>([]);
  const [name, setName] = useState('');
  const [expiresInDays, setExpiresInDays] = useState('');
  const [selectedScopes, setSelectedScopes] = useState<ApiKeyScope[]>(['files:write']);
  const [scopedFolderId, setScopedFolderId] = useState('');
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copiedSnippetId, setCopiedSnippetId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [revokeTarget, setRevokeTarget] = useState<ApiKeyRow | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      if (snippetTimerRef.current !== null) {
        window.clearTimeout(snippetTimerRef.current);
      }
    };
  }, []);

  const folderOptions = useMemo(() => buildFolderPathOptions(folders), [folders]);
  const folderLabelMap = useMemo(
    () => new Map(folderOptions.map((option) => [option.id, option.label])),
    [folderOptions],
  );

  const load = useCallback(async (options?: { showSkeleton?: boolean }) => {
    if (options?.showSkeleton) {
      setLoading(true);
      setError('');
    }
    try {
      const [keyRows, folderRows] = await Promise.all([
        apiRequest<ApiKeyRow[]>('/api/api-keys'),
        apiRequest<FolderPathInput[]>('/api/folders/tree').catch(() => [] as FolderPathInput[]),
      ]);
      setKeys(keyRows);
      setFolders(folderRows);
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

  const toggleScope = (scope: ApiKeyScope) => {
    setSelectedScopes((prev) => {
      if (prev.includes(scope)) {
        if (prev.length === 1) return prev;
        return prev.filter((item) => item !== scope);
      }
      return ALL_API_KEY_SCOPES.filter((item) => item === scope || prev.includes(item));
    });
  };

  const createKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('Please enter a name for the API key.');
      return;
    }
    if (selectedScopes.length === 0) {
      setError('Select at least one API key scope.');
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
          scopes: selectedScopes,
          scopedFolderId: scopedFolderId || null,
        }),
      });
      setRevealedKey(res.rawKey);
      setCopied(false);
      setName('');
      setExpiresInDays('');
      setSelectedScopes(['files:write']);
      setScopedFolderId('');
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

  const handleCopySnippet = async (snippetId: string, content: string, label: string) => {
    const ok = await copyToClipboard(content);
    if (ok) {
      setCopiedSnippetId(snippetId);
      toast.success(`${label} copied to clipboard.`);
      if (snippetTimerRef.current !== null) {
        window.clearTimeout(snippetTimerRef.current);
      }
      snippetTimerRef.current = window.setTimeout(() => setCopiedSnippetId(null), 1600);
    } else {
      toast.error('Unable to copy automatically. Select the snippet and copy it manually.');
    }
  };

  const origin = window.location.origin;

  const multipartCurlSnippet = `curl -X POST ${origin}/api/v1/uploads \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -F "file=@archive.zip"`;

  const chunkedCurlSnippet = `# 1. Initialize upload (any file size, including > 100 MB)
SIZE=$(wc -c < backup.tar.zst | tr -d ' ')
UPLOAD_ID=$(curl -sf -X POST ${origin}/api/v1/uploads/init \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d "{\\"fileName\\":\\"backup.tar.zst\\",\\"mimeType\\":\\"application/zstd\\",\\"sizeBytes\\":$SIZE}" \\
  | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.data.uploadId);")

# 2. Split into 16 MiB (256 KiB-aligned) chunks and upload sequentially
split -b 16777216 -d backup.tar.zst chunk_
CHUNKS=(chunk_*)
OFFSET=0
for i in "\${!CHUNKS[@]}"; do
  FILE="\${CHUNKS[$i]}"
  LEN=$(wc -c < "$FILE" | tr -d ' ')
  FINAL=$([ "$i" -eq $(( \${#CHUNKS[@]} - 1 )) ] && echo 1 || echo 0)
  curl -sf -X PUT "${origin}/api/v1/uploads/$UPLOAD_ID/chunk" \\
    -H "Authorization: Bearer YOUR_API_KEY" \\
    -H "x-chunk-start: $OFFSET" \\
    -H "x-chunk-final: $FINAL" \\
    -H "Content-Length: $LEN" \\
    --data-binary "@$FILE"
  OFFSET=$((OFFSET + LEN))
done`;

  const chunkedNodeSnippet = `import { open, stat } from "node:fs/promises";

const CHUNK_SIZE = 16 * 1024 * 1024; // 16 MiB (256 KiB-aligned)
const filePath = "./large-backup.tar.zst";
const fileSize = (await stat(filePath)).size;

const initRes = await fetch("${origin}/api/v1/uploads/init", {
  method: "POST",
  headers: {
    Authorization: \`Bearer \${process.env.AKAIDRIVE_API_KEY}\`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    fileName: "large-backup.tar.zst",
    mimeType: "application/zstd",
    sizeBytes: fileSize,
  }),
});
const { data: { uploadId } } = await initRes.json();

const fh = await open(filePath, "r");
try {
  let offset = 0;
  while (offset < fileSize || fileSize === 0) {
    const len = Math.min(CHUNK_SIZE, fileSize - offset);
    const buf = Buffer.alloc(len);
    if (len > 0) await fh.read(buf, 0, len, offset);
    const isFinal = offset + len >= fileSize;

    const res = await fetch(\`${origin}/api/v1/uploads/\${uploadId}/chunk\`, {
      method: "PUT",
      headers: {
        Authorization: \`Bearer \${process.env.AKAIDRIVE_API_KEY}\`,
        "x-chunk-start": String(offset),
        "x-chunk-final": isFinal ? "1" : "0",
        "Content-Length": String(len),
      },
      body: buf,
    });
    if (!res.ok) throw new Error(\`Chunk failed: \${res.status}\`);
    offset += len;
    if (fileSize === 0) break;
  }
} finally {
  await fh.close();
}`;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Developer API Keys"
        description="Generate scoped, folder-pinned keys for uploads (> 100 MB chunked), listing, downloads, soft-deletion, and folder creation via /api/v1/*."
      />

      {error && (
        <Alert tone="error" onDismiss={() => setError('')}>
          {error}
        </Alert>
      )}

      <form
        onSubmit={(e) => void createKey(e)}
        className="surface-card rounded-2xl p-4 sm:p-5 space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-end gap-3">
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
          <div className="w-full sm:w-56">
            <label
              htmlFor={folderSelectId}
              className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-400"
            >
              Folder pin (optional)
            </label>
            <select
              id={folderSelectId}
              value={scopedFolderId}
              onChange={(e) => setScopedFolderId(e.target.value)}
              disabled={creating}
              className="input-field"
            >
              <option value="">All folders (unrestricted)</option>
              {folderOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <div className="w-full sm:w-36">
            <label
              htmlFor={expiryInputId}
              className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-400"
            >
              Expiry (days)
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
        </div>

        <fieldset className="space-y-2" disabled={creating}>
          <legend className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
            Scopes (at least one required)
          </legend>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {ALL_API_KEY_SCOPES.map((scope) => {
              const meta = SCOPE_META[scope];
              const checked = selectedScopes.includes(scope);
              const isOnlyChecked = checked && selectedScopes.length === 1;
              return (
                <label
                  key={scope}
                  className={`flex items-start gap-2.5 rounded-xl border p-2.5 text-xs transition-colors cursor-pointer ${
                    checked
                      ? 'border-indigo-500/50 bg-indigo-500/5 dark:bg-indigo-500/10'
                      : 'border-zinc-200 dark:border-white/10 hover:border-zinc-300 dark:hover:border-white/20'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={isOnlyChecked || creating}
                    onChange={() => toggleScope(scope)}
                    className="mt-0.5 h-3.5 w-3.5 rounded border-zinc-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  <span className="min-w-0">
                    <span className="block font-mono font-medium text-zinc-900 dark:text-zinc-100">
                      {meta.label}
                    </span>
                    <span className="block text-zinc-500 dark:text-zinc-400">
                      {meta.description}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
      </form>

      {revealedKey && (
        <div
          aria-live="polite"
          className="surface-card rounded-2xl border-amber-500/40 p-4 space-y-2.5"
        >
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
        <TableSkeleton rows={3} cols={6} />
      ) : keys.length === 0 ? (
        <EmptyState
          icon={KeyRound}
          title="No API keys yet"
          description="Generate a key above to authenticate programmatic access to /api/v1/*."
        />
      ) : (
        <div className="surface-card overflow-x-auto rounded-2xl">
          <table className="w-full text-sm text-left">
            <thead className="table-head">
              <tr>
                <th className="p-2.5 sm:p-3.5">Name</th>
                <th className="hidden md:table-cell p-2.5 sm:p-3.5">Scopes &amp; Folder</th>
                <th className="hidden sm:table-cell p-2.5 sm:p-3.5">Prefix</th>
                <th className="hidden sm:table-cell p-2.5 sm:p-3.5">Last Used</th>
                <th className="hidden sm:table-cell p-2.5 sm:p-3.5">Status</th>
                <th className="p-2.5 sm:p-3.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200/70 dark:divide-white/5">
              {keys.map((apiKey) => {
                const scopes = getKeyScopes(apiKey);
                const folderLabel = apiKey.scopedFolderId
                  ? folderLabelMap.get(apiKey.scopedFolderId) ?? 'Pinned folder'
                  : null;
                return (
                  <tr key={apiKey.id}>
                    <td className="p-2.5 sm:p-3.5 font-medium text-zinc-900 dark:text-zinc-100">
                      <div>{apiKey.name}</div>
                      <div className="md:hidden mt-1.5 flex flex-wrap items-center gap-1">
                        {scopes.map((scope) => (
                          <Badge key={scope} tone={SCOPE_META[scope].tone}>
                            <span className="font-mono text-[10px]">{scope}</span>
                          </Badge>
                        ))}
                        {folderLabel && (
                          <Badge tone="neutral">
                            <FolderLock className="w-3 h-3 mr-1" aria-hidden="true" />
                            <span>{folderLabel}</span>
                          </Badge>
                        )}
                      </div>
                      <div className="sm:hidden mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-normal text-zinc-500 dark:text-zinc-400">
                        <span className="font-mono">
                          {apiKey.keyPrefix}... · {formatRelativeTime(apiKey.lastUsedAt)}
                        </span>
                        <Badge tone={apiKey.revokedAt ? 'danger' : 'success'} dot>
                          {apiKey.revokedAt ? 'Revoked' : 'Active'}
                        </Badge>
                      </div>
                    </td>
                    <td className="hidden md:table-cell p-2.5 sm:p-3.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {scopes.map((scope) => (
                          <Badge key={scope} tone={SCOPE_META[scope].tone}>
                            <span className="font-mono text-[11px]">{scope}</span>
                          </Badge>
                        ))}
                        {folderLabel && (
                          <Badge tone="neutral">
                            <FolderLock className="w-3 h-3 mr-1" aria-hidden="true" />
                            <span className="max-w-[180px] truncate">{folderLabel}</span>
                          </Badge>
                        )}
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
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="min-w-0 rounded-2xl border border-zinc-800 bg-zinc-950 p-4 text-xs font-mono text-zinc-100 space-y-2.5 overflow-x-auto">
          <div className="flex items-center justify-between gap-2">
            <span className="font-sans text-sm font-bold text-cyan-400">
              Chunked Upload (&gt; 100 MB) — cURL
            </span>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void handleCopySnippet('chunked-curl', chunkedCurlSnippet, 'Chunked cURL snippet')}
            >
              {copiedSnippetId === 'chunked-curl' ? (
                <Check className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
              ) : (
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              {copiedSnippetId === 'chunked-curl' ? 'Copied' : 'Copy'}
            </Button>
          </div>
          <pre>{chunkedCurlSnippet}</pre>
        </div>

        <div className="min-w-0 rounded-2xl border border-zinc-800 bg-zinc-950 p-4 text-xs font-mono text-zinc-100 space-y-2.5 overflow-x-auto">
          <div className="flex items-center justify-between gap-2">
            <span className="font-sans text-sm font-bold text-indigo-400">
              Chunked Upload (&gt; 100 MB) — Node.js
            </span>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void handleCopySnippet('chunked-node', chunkedNodeSnippet, 'Chunked Node.js snippet')}
            >
              {copiedSnippetId === 'chunked-node' ? (
                <Check className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
              ) : (
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              {copiedSnippetId === 'chunked-node' ? 'Copied' : 'Copy'}
            </Button>
          </div>
          <pre>{chunkedNodeSnippet}</pre>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="min-w-0 rounded-2xl border border-zinc-800 bg-zinc-950 p-4 text-xs font-mono text-zinc-100 space-y-2.5 overflow-x-auto">
          <div className="flex items-center justify-between gap-2">
            <span className="font-sans text-sm font-bold text-zinc-200">
              Quick Multipart Upload (≤ 100 MB)
            </span>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void handleCopySnippet('multipart-curl', multipartCurlSnippet, 'Multipart cURL snippet')}
            >
              {copiedSnippetId === 'multipart-curl' ? (
                <Check className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
              ) : (
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              {copiedSnippetId === 'multipart-curl' ? 'Copied' : 'Copy'}
            </Button>
          </div>
          <pre>{multipartCurlSnippet}</pre>
        </div>

        <div className="surface-card rounded-2xl p-4 space-y-2.5 text-xs">
          <div className="text-sm font-bold text-zinc-900 dark:text-zinc-100">
            API v1 Endpoints
          </div>
          <ul className="space-y-1.5 font-mono text-zinc-600 dark:text-zinc-300">
            <li><span className="text-emerald-600 dark:text-emerald-400">POST</span> /api/v1/uploads <span className="font-sans text-zinc-500">(files:write)</span></li>
            <li><span className="text-emerald-600 dark:text-emerald-400">POST</span> /api/v1/uploads/init <span className="font-sans text-zinc-500">(files:write)</span></li>
            <li><span className="text-emerald-600 dark:text-emerald-400">PUT</span> /api/v1/uploads/:id/chunk <span className="font-sans text-zinc-500">(files:write)</span></li>
            <li><span className="text-indigo-600 dark:text-indigo-400">GET</span> /api/v1/files?folderId=… <span className="font-sans text-zinc-500">(files:read)</span></li>
            <li><span className="text-indigo-600 dark:text-indigo-400">GET</span> /api/v1/files/:id/content <span className="font-sans text-zinc-500">(files:read)</span></li>
            <li><span className="text-amber-600 dark:text-amber-400">DELETE</span> /api/v1/files/:id <span className="font-sans text-zinc-500">(files:delete)</span></li>
            <li><span className="text-emerald-600 dark:text-emerald-400">POST</span> /api/v1/folders <span className="font-sans text-zinc-500">(files:write)</span></li>
          </ul>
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
