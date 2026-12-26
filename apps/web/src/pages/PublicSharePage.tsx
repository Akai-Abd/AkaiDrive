import React, { useCallback, useEffect, useState } from 'react';
import { Cloud, Download, Eye, File as FileIcon, Folder, Lock } from 'lucide-react';
import { useParams } from 'react-router-dom';
import { getPreviewKind } from '@akaidrive/shared';
import { FilePreviewModal } from '../components/FilePreviewModal';
import { apiRequest } from '../lib/api';
import { formatBytes } from '../lib/format';

interface PublicFile {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

interface PublicShareResponse {
  locked: boolean;
  type: 'file' | 'folder';
  allowDownload: boolean;
  file?: PublicFile;
  rootFolder?: { id: string; name: string };
  currentFolderId?: string;
  folders?: Array<{ id: string; name: string; parentId: string | null }>;
  files?: PublicFile[];
}

export function PublicSharePage({ embed = false }: { embed?: boolean }) {
  const { token } = useParams<{ token: string }>();
  const [data, setData] = useState<PublicShareResponse | null>(null);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [preview, setPreview] = useState<PublicFile | null>(null);

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError('');
    try {
      const q = folderId ? `?folderId=${encodeURIComponent(folderId)}` : '';
      const res = await apiRequest<PublicShareResponse>(
        `/api/public/shares/${encodeURIComponent(token)}${q}`,
      );
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to open share link');
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [token, folderId]);

  useEffect(() => {
    void load();
  }, [load]);

  const unlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setError('');
    try {
      await apiRequest(`/api/public/shares/${encodeURIComponent(token)}/unlock`, {
        method: 'POST',
        body: JSON.stringify({ password }),
      });
      setPassword('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Incorrect password');
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm text-slate-400">
        Loading shared content...
      </div>
    );
  }

  if (!data) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4">
        <div className="glass-panel rounded-2xl p-8 max-w-md w-full text-center space-y-2">
          <h1 className="text-lg font-bold">Share Unavailable</h1>
          <p className="text-sm text-rose-500">{error || 'This link is invalid or expired.'}</p>
        </div>
      </div>
    );
  }

  if (data.locked) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-slate-100 dark:bg-[#050816]">
        <form onSubmit={(e) => void unlock(e)} className="glass-panel rounded-2xl p-7 max-w-sm w-full space-y-4">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-indigo-500/15 text-indigo-500">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h1 className="font-bold">Protected Share</h1>
              <p className="text-xs text-slate-500">Enter the share password to continue</p>
            </div>
          </div>
          {error && <p className="text-xs text-rose-500">{error}</p>}
          <input
            type="password"
            required
            placeholder="Share password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 text-sm"
          />
          <button
            type="submit"
            className="w-full py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 text-white text-sm font-semibold"
          >
            Unlock
          </button>
        </form>
      </div>
    );
  }

  const contentUrlFor = (fileId: string, download = false) =>
    `/api/public/shares/${encodeURIComponent(token || '')}/content?fileId=${encodeURIComponent(fileId)}${
      download ? '&download=1' : ''
    }`;

  return (
    <div className={`min-h-dvh ${embed ? 'p-2.5 sm:p-3' : 'p-3.5 sm:p-6 md:p-10'} bg-slate-100 dark:bg-[#050816]`}>
      <div className="max-w-5xl mx-auto space-y-4 sm:space-y-5">
        {!embed && (
          <header className="flex items-center justify-between gap-2 glass-panel rounded-2xl px-4 sm:px-5 py-3 sm:py-3.5">
            <div className="flex items-center gap-2.5 font-bold">
              <Cloud className="w-5 h-5 text-indigo-500" />
              <span>AkaiDrive Shared</span>
            </div>
            <span className="text-xs text-slate-500">
              {data.allowDownload ? 'View & Download' : 'View only'}
            </span>
          </header>
        )}

        {data.type === 'file' && data.file ? (
          <div className="glass-panel rounded-2xl p-4 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h1 className="text-lg sm:text-xl font-bold break-words">{data.file.name}</h1>
                <p className="text-xs text-slate-500">
                  {formatBytes(data.file.sizeBytes)} · {data.file.mimeType}
                </p>
              </div>
              {data.allowDownload && (
                <a
                  href={contentUrlFor(data.file.id, true)}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 text-white text-sm font-semibold"
                >
                  <Download className="w-4 h-4" /> Download
                </a>
              )}
            </div>

            {(() => {
              const kind = getPreviewKind(data.file.mimeType, data.file.name);
              if (kind === 'image') {
                return (
                  <div className="rounded-xl overflow-hidden bg-slate-950/30 p-3 flex justify-center">
                    <img
                      src={contentUrlFor(data.file.id)}
                      alt={data.file.name}
                      className="max-h-[70vh] object-contain rounded-lg"
                    />
                  </div>
                );
              }
              if (kind === 'video') {
                return (
                  <div className="rounded-xl overflow-hidden bg-black p-3 flex justify-center">
                    <video
                      src={contentUrlFor(data.file.id)}
                      controls
                      playsInline
                      className="max-h-[70vh] w-full rounded-lg"
                    />
                  </div>
                );
              }
              if (kind === 'audio') {
                return (
                  <div className="p-6 flex justify-center">
                    <audio src={contentUrlFor(data.file.id)} controls className="w-full max-w-md" />
                  </div>
                );
              }
              if (kind === 'pdf' || kind === 'text') {
                return (
                  <div className="rounded-xl overflow-hidden bg-slate-950/30 p-3 flex justify-center">
                    <iframe
                      src={contentUrlFor(data.file.id)}
                      title={data.file.name}
                      sandbox={kind === 'text' ? '' : undefined}
                      className="w-full h-[70vh] bg-white rounded-lg"
                    />
                  </div>
                );
              }
              return (
                <div className="p-8 text-center text-sm text-slate-500">
                  Inline preview is not available for this file type.
                </div>
              );
            })()}
          </div>
        ) : (
          <div className="glass-panel rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setFolderId(null)}
                  className="font-bold text-indigo-600 dark:text-cyan-400 hover:underline"
                >
                  {data.rootFolder?.name || 'Shared Folder'}
                </button>
                {folderId && folderId !== data.rootFolder?.id && (
                  <span className="text-xs text-slate-400">/ Subfolder</span>
                )}
              </div>
            </div>

            <div className="divide-y divide-slate-200/50 dark:divide-slate-800/70">
              {data.folders?.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFolderId(f.id)}
                  className="w-full py-2.5 flex items-center gap-2.5 text-left hover:text-indigo-500 text-sm font-medium"
                >
                  <Folder className="w-4 h-4 text-indigo-500" />
                  <span>{f.name}</span>
                </button>
              ))}
              {data.files?.map((f) => (
                <div key={f.id} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <FileIcon className="w-4 h-4 text-slate-400 shrink-0" />
                    <span className="truncate font-medium">{f.name}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 shrink-0 text-xs pl-6 sm:pl-0">
                    <span className="text-slate-500">{formatBytes(f.sizeBytes)}</span>
                    <button
                      type="button"
                      onClick={() => setPreview(f)}
                      className="inline-flex items-center gap-1 text-indigo-500 hover:underline"
                    >
                      <Eye className="w-3.5 h-3.5" /> View
                    </button>
                    {data.allowDownload && (
                      <a
                        href={contentUrlFor(f.id, true)}
                        className="inline-flex items-center gap-1 text-cyan-600 dark:text-cyan-400 hover:underline"
                      >
                        <Download className="w-3.5 h-3.5" /> Download
                      </a>
                    )}
                  </div>
                </div>
              ))}
              {!data.folders?.length && !data.files?.length && (
                <p className="py-8 text-center text-sm text-slate-500">This shared folder is empty.</p>
              )}
            </div>
          </div>
        )}
      </div>

      <FilePreviewModal
        file={preview}
        contentUrl={preview ? contentUrlFor(preview.id) : ''}
        downloadUrl={preview ? contentUrlFor(preview.id, true) : undefined}
        allowDownload={data.allowDownload}
        onClose={() => setPreview(null)}
      />
    </div>
  );
}
