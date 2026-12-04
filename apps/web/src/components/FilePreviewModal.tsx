import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { Download, FileText, Music, X, ZoomIn, ZoomOut } from 'lucide-react';
import { getPreviewKind } from '@akaidrive/shared';
import { formatBytes } from '../lib/format';

interface PreviewTarget {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes?: number;
}

interface FilePreviewModalProps {
  file: PreviewTarget | null;
  contentUrl: string;
  downloadUrl?: string;
  allowDownload?: boolean;
  onClose: () => void;
}

export function FilePreviewModal({
  file,
  contentUrl,
  downloadUrl,
  allowDownload = true,
  onClose,
}: FilePreviewModalProps) {
  const [zoomed, setZoomed] = useState(false);
  const [textBody, setTextBody] = useState<string | null>(null);
  const [textError, setTextError] = useState('');

  const kind = file ? getPreviewKind(file.mimeType, file.name) : 'other';

  useEffect(() => {
    setZoomed(false);
    setTextBody(null);
    setTextError('');
    if (!file) return;

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);

    let aborted = false;
    if (getPreviewKind(file.mimeType, file.name) === 'text') {
      fetch(contentUrl, {
        credentials: 'include',
        headers: { Range: 'bytes=0-524287' },
      })
        .then(async (res) => {
          if (!res.ok) throw new Error(`Failed to load file (${res.status})`);
          return res.text();
        })
        .then((txt) => {
          if (!aborted) setTextBody(txt);
        })
        .catch((err) => {
          if (!aborted) setTextError(err instanceof Error ? err.message : 'Unable to preview text');
        });
    }

    return () => {
      aborted = true;
      window.removeEventListener('keydown', onKey);
    };
  }, [file, contentUrl, onClose]);

  if (!file) return null;

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-md flex items-center justify-center p-2 sm:p-4"
      onClick={onClose}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.94, y: 12 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        className="glass-panel rounded-2xl max-w-5xl w-full max-h-[92dvh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-3.5 sm:px-5 py-3 sm:py-3.5 border-b border-slate-200/60 dark:border-slate-700/60 flex items-center justify-between gap-2.5">
          <div className="min-w-0">
            <span className="font-semibold text-sm truncate block">{file.name}</span>
            <span className="text-[11px] text-slate-400 truncate block">
              {file.sizeBytes !== undefined ? `${formatBytes(file.sizeBytes)} · ` : ''}
              {file.mimeType}
            </span>
          </div>
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {kind === 'image' && (
              <button
                type="button"
                onClick={() => setZoomed((v) => !v)}
                className="p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800"
                title={zoomed ? 'Zoom out' : 'Zoom in'}
              >
                {zoomed ? <ZoomOut className="w-4 h-4" /> : <ZoomIn className="w-4 h-4" />}
              </button>
            )}
            {allowDownload && downloadUrl && (
              <a
                href={downloadUrl}
                aria-label="Download"
                className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold"
              >
                <Download className="w-3.5 h-3.5" /> <span className="hidden sm:inline">Download</span>
              </a>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-lg hover:bg-slate-200/60 dark:hover:bg-slate-800"
              aria-label="Close preview"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-2.5 sm:p-4 flex-1 overflow-auto flex items-center justify-center bg-slate-950/30 min-h-[240px]">
          {kind === 'image' ? (
            <img
              src={contentUrl}
              alt={file.name}
              onClick={() => setZoomed((v) => !v)}
              className={`rounded-lg transition-transform duration-300 cursor-zoom-in ${
                zoomed ? 'scale-150 cursor-zoom-out' : 'max-h-[75vh] object-contain'
              }`}
            />
          ) : kind === 'video' ? (
            <video
              src={contentUrl}
              controls
              autoPlay
              playsInline
              className="max-h-[75vh] w-full rounded-lg bg-black"
            />
          ) : kind === 'audio' ? (
            <div className="w-full max-w-md p-6 rounded-2xl glass-panel text-center space-y-4">
              <div className="w-14 h-14 mx-auto rounded-2xl bg-indigo-500/20 flex items-center justify-center text-indigo-400">
                <Music className="w-7 h-7" />
              </div>
              <div className="font-semibold text-sm truncate">{file.name}</div>
              <audio src={contentUrl} controls autoPlay className="w-full" />
            </div>
          ) : kind === 'pdf' ? (
            <iframe
              src={contentUrl}
              title={file.name}
              className="w-full h-[75vh] bg-white rounded-lg"
            />
          ) : kind === 'text' ? (
            textError ? (
              <p className="text-sm text-rose-500">{textError}</p>
            ) : textBody === null ? (
              <p className="text-sm text-slate-400">Loading document preview...</p>
            ) : (
              <pre className="w-full max-h-[75vh] overflow-auto p-4 rounded-xl bg-slate-950 text-slate-100 font-mono text-xs whitespace-pre-wrap break-words">
                {textBody}
              </pre>
            )
          ) : (
            <div className="max-w-md w-full p-7 rounded-2xl glass-panel text-center space-y-4">
              <div className="w-14 h-14 mx-auto rounded-2xl bg-indigo-500/15 flex items-center justify-center text-indigo-400">
                <FileText className="w-7 h-7" />
              </div>
              <div className="space-y-1">
                <div className="font-bold text-base break-all">{file.name}</div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Browser inline preview is not supported for this file format ({file.mimeType}).
                </p>
              </div>
              {allowDownload && downloadUrl && (
                <a
                  href={downloadUrl}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 text-white text-sm font-semibold shadow-lg shadow-indigo-500/25"
                >
                  <Download className="w-4 h-4" /> Download File
                </a>
              )}
            </div>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
}
