import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'framer-motion';
import { AlertCircle, Download, FileText, Loader2, Music, X, ZoomIn, ZoomOut } from 'lucide-react';
import { getPreviewKind } from '@akaidrive/shared';
import { formatBytes } from '../lib/format';
import { useDialogFocusAndScrollLock } from './Modal';
import { Alert, Button } from './ui';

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
  const titleId = useId();
  const metaId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  const [zoomed, setZoomed] = useState(false);
  const [textBody, setTextBody] = useState<string | null>(null);
  const [textError, setTextError] = useState('');
  const [mediaLoading, setMediaLoading] = useState(false);
  const [mediaError, setMediaError] = useState('');

  const hasFile = Boolean(file);
  const fileId = file?.id ?? null;
  const kind = file ? getPreviewKind(file.mimeType, file.name) : 'other';

  useDialogFocusAndScrollLock(hasFile, dialogRef, onClose);

  useEffect(() => {
    setZoomed(false);
    setTextBody(null);
    setTextError('');
    setMediaError('');

    if (!hasFile || !fileId) {
      setMediaLoading(false);
      return;
    }

    if (kind === 'image' || kind === 'pdf') {
      const alreadyLoaded =
        kind === 'image' && Boolean(imgRef.current?.complete && imgRef.current.naturalWidth > 0);
      setMediaLoading(!alreadyLoaded);
      return;
    }

    setMediaLoading(false);

    if (kind !== 'text') return;

    const controller = new AbortController();
    fetch(contentUrl, {
      credentials: 'include',
      headers: { Range: 'bytes=0-524287' },
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`Failed to load file (${res.status})`);
        return res.text();
      })
      .then((txt) => {
        if (!controller.signal.aborted) setTextBody(txt);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setTextError(err instanceof Error ? err.message : 'Unable to preview text');
      });

    return () => {
      controller.abort();
    };
  }, [hasFile, fileId, contentUrl, kind]);

  if (!file || typeof document === 'undefined') return null;

  const isZoomedImage = kind === 'image' && zoomed && !mediaError;

  const renderDownloadFallback = (message: string, isError: boolean) => (
    <div className="max-w-md w-full p-7 rounded-2xl surface-card text-center space-y-4">
      <div
        className={`w-14 h-14 mx-auto rounded-2xl flex items-center justify-center ${
          isError
            ? 'bg-rose-500/15 text-rose-500 dark:text-rose-400'
            : 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-400'
        }`}
      >
        {isError ? (
          <AlertCircle className="w-7 h-7" aria-hidden="true" />
        ) : (
          <FileText className="w-7 h-7" aria-hidden="true" />
        )}
      </div>
      <div className="space-y-1">
        <div className="font-bold text-base break-all text-zinc-900 dark:text-zinc-100">
          {file.name}
        </div>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">{message}</p>
      </div>
      {allowDownload && downloadUrl && (
        <a
          href={downloadUrl}
          className="inline-flex items-center justify-center gap-2 min-h-[40px] px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 text-white text-sm font-semibold shadow-sm transition-colors"
        >
          <Download className="w-4 h-4" aria-hidden="true" /> Download File
        </a>
      )}
    </div>
  );

  return createPortal(
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      className="fixed inset-0 z-50 bg-zinc-950/80 backdrop-blur-md flex items-center justify-center p-2 sm:p-4 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:pb-[max(1rem,env(safe-area-inset-bottom))]"
      onClick={onClose}
    >
      <motion.div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={metaId}
        tabIndex={-1}
        initial={{ opacity: 0, scale: 0.94, y: 12 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        className="glass-panel rounded-2xl max-w-5xl w-full max-h-[92dvh] flex flex-col overflow-hidden focus:outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-3.5 sm:px-5 py-3 sm:py-3.5 border-b border-zinc-200/80 dark:border-white/10 flex items-center justify-between gap-2.5 shrink-0">
          <div className="min-w-0">
            <h2
              id={titleId}
              className="font-semibold text-sm truncate text-zinc-900 dark:text-zinc-100"
            >
              {file.name}
            </h2>
            <p id={metaId} className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
              {file.sizeBytes !== undefined ? `${formatBytes(file.sizeBytes)} · ` : ''}
              {file.mimeType}
            </p>
          </div>
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {kind === 'image' && !mediaError && (
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setZoomed((v) => !v)}
                aria-label={zoomed ? 'Zoom out' : 'Zoom in'}
                aria-pressed={zoomed}
                title={zoomed ? 'Zoom out' : 'Zoom in'}
              >
                {zoomed ? (
                  <ZoomOut className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <ZoomIn className="w-4 h-4" aria-hidden="true" />
                )}
              </Button>
            )}
            {allowDownload && downloadUrl && (
              <a
                href={downloadUrl}
                aria-label="Download"
                className="inline-flex items-center justify-center gap-1.5 min-h-[40px] sm:min-h-0 sm:h-9 px-2.5 sm:px-3 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 text-white text-xs font-semibold transition-colors"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Download</span>
              </a>
            )}
            <Button
              variant="ghost"
              size="icon"
              onClick={onClose}
              aria-label="Close preview"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </Button>
          </div>
        </div>

        <div
          className={`relative p-2.5 sm:p-4 flex-1 overflow-auto flex bg-zinc-100/75 dark:bg-zinc-950/45 min-h-[240px] ${
            isZoomedImage ? 'items-start justify-start' : 'items-center justify-center'
          }`}
        >
          {kind === 'image' ? (
            mediaError ? (
              renderDownloadFallback(mediaError, true)
            ) : (
              <>
                {mediaLoading && (
                  <div
                    role="status"
                    className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-zinc-500 dark:text-zinc-400 pointer-events-none"
                  >
                    <Loader2 className="w-5 h-5 animate-spin text-indigo-500" aria-hidden="true" />
                    <span>Loading image...</span>
                  </div>
                )}
                <img
                  key={contentUrl}
                  ref={imgRef}
                  src={contentUrl}
                  alt={file.name}
                  onLoad={() => setMediaLoading(false)}
                  onError={() => {
                    setMediaLoading(false);
                    setMediaError('Unable to load image preview.');
                  }}
                  onClick={() => {
                    if (!mediaLoading) setZoomed((v) => !v);
                  }}
                  className={`rounded-lg transition-opacity duration-200 m-auto ${
                    mediaLoading ? 'opacity-0' : 'opacity-100'
                  } ${
                    zoomed
                      ? 'w-auto max-w-none shrink-0 cursor-zoom-out'
                      : 'max-h-[75vh] max-w-full object-contain cursor-zoom-in'
                  }`}
                />
              </>
            )
          ) : kind === 'video' ? (
            mediaError ? (
              renderDownloadFallback(mediaError, true)
            ) : (
              <video
                src={contentUrl}
                controls
                autoPlay
                playsInline
                onError={() => setMediaError('Unable to play this video in the browser.')}
                className="max-h-[75vh] w-full rounded-lg bg-black"
              />
            )
          ) : kind === 'audio' ? (
            mediaError ? (
              renderDownloadFallback(mediaError, true)
            ) : (
              <div className="w-full max-w-md p-6 rounded-2xl surface-card text-center space-y-4">
                <div className="w-14 h-14 mx-auto rounded-2xl bg-indigo-500/15 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
                  <Music className="w-7 h-7" aria-hidden="true" />
                </div>
                <div className="font-semibold text-sm truncate text-zinc-900 dark:text-zinc-100">
                  {file.name}
                </div>
                <audio
                  src={contentUrl}
                  controls
                  autoPlay
                  onError={() => setMediaError('Unable to play this audio file in the browser.')}
                  className="w-full"
                />
              </div>
            )
          ) : kind === 'pdf' ? (
            mediaError ? (
              renderDownloadFallback(mediaError, true)
            ) : (
              <div className="relative w-full h-[75vh]">
                {mediaLoading && (
                  <div
                    role="status"
                    className="absolute inset-0 flex items-center justify-center gap-2 rounded-lg bg-zinc-100/90 dark:bg-zinc-900/90 text-sm text-zinc-500 dark:text-zinc-400 pointer-events-none z-10"
                  >
                    <Loader2 className="w-5 h-5 animate-spin text-indigo-500" aria-hidden="true" />
                    <span>Loading PDF preview...</span>
                  </div>
                )}
                <iframe
                  key={contentUrl}
                  src={contentUrl}
                  title={file.name}
                  onLoad={() => setMediaLoading(false)}
                  onError={() => {
                    setMediaLoading(false);
                    setMediaError('Unable to load PDF preview.');
                  }}
                  className="w-full h-full bg-white rounded-lg border border-zinc-200 dark:border-white/10"
                />
              </div>
            )
          ) : kind === 'text' ? (
            textError ? (
              <div className="max-w-md w-full space-y-3">
                <Alert tone="error">{textError}</Alert>
                {allowDownload && downloadUrl && (
                  <div className="flex justify-center">
                    <a
                      href={downloadUrl}
                      className="inline-flex items-center justify-center gap-2 min-h-[40px] px-4 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 text-white text-sm font-semibold shadow-sm transition-colors"
                    >
                      <Download className="w-4 h-4" aria-hidden="true" /> Download File
                    </a>
                  </div>
                )}
              </div>
            ) : textBody === null ? (
              <div
                role="status"
                className="flex items-center justify-center gap-2 text-sm text-zinc-500 dark:text-zinc-400"
              >
                <Loader2 className="w-5 h-5 animate-spin text-indigo-500" aria-hidden="true" />
                <span>Loading document preview...</span>
              </div>
            ) : (
              <div className="w-full space-y-2">
                {file.sizeBytes !== undefined && file.sizeBytes > 524_288 && (
                  <Alert tone="info">
                    Showing the first 512 KB of this file. Download the file to view the full contents.
                  </Alert>
                )}
                <pre className="w-full max-h-[75vh] overflow-auto p-4 rounded-xl bg-zinc-950 text-zinc-100 border border-white/10 font-mono text-xs whitespace-pre-wrap break-words">
                  {textBody}
                </pre>
              </div>
            )
          ) : (
            renderDownloadFallback(
              `Browser inline preview is not supported for this file format (${file.mimeType}).`,
              false,
            )
          )}
        </div>
      </motion.div>
    </motion.div>,
    document.body,
  );
}
