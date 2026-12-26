export type UserRole = 'admin' | 'user';

export type DriveAccessStatus = 'none' | 'pending' | 'approved' | 'rejected';

export type ProviderType = 'google_drive';

export type ProviderStatus =
  | 'connected'
  | 'disconnected'
  | 'auth_expired'
  | 'error'
  | 'disabled'
  | 'syncing';

export type RoutingPolicy = 'most_available' | 'round_robin' | 'priority';

export type UploadStatus =
  | 'queued'
  | 'preparing'
  | 'uploading'
  | 'processing'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type FileStatus = 'active' | 'trashed' | 'missing' | 'conflict';

export type ConflictResolution = 'keep_akaidrive' | 'keep_provider' | 'save_both';

export const ALL_API_KEY_SCOPES = ['files:read', 'files:write', 'files:delete'] as const;
export type ApiKeyScope = 'files:read' | 'files:write' | 'files:delete';

export type ShareMode = 'view' | 'upload';

export type MigrationJobStatus =
  | 'queued'
  | 'copying'
  | 'verifying'
  | 'completed'
  | 'failed'
  | 'cancelled';

export const ALL_WEBHOOK_EVENTS = [
  'file.uploaded',
  'upload.failed',
  'sync.conflict',
  'storage.auth_expired',
  'storage.low_quota',
  'request.uploaded',
] as const;

export type WebhookEventType =
  | 'file.uploaded'
  | 'upload.failed'
  | 'sync.conflict'
  | 'storage.auth_expired'
  | 'storage.low_quota'
  | 'request.uploaded';

export type ApiErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'INVALID_FILE'
  | 'FILE_TOO_LARGE'
  | 'INSUFFICIENT_STORAGE'
  | 'PROVIDER_UNAVAILABLE'
  | 'RATE_LIMITED'
  | 'INTERNAL_ERROR';

export interface ApiSuccess<T> {
  success: true;
  data: T;
}

export interface ApiFailure {
  success: false;
  error: {
    code: ApiErrorCode | string;
    message: string;
  };
}

export type ApiResponse<T> = ApiSuccess<T> | ApiFailure;

export const PREVIEWABLE_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/bmp',
]);

export const PREVIEWABLE_VIDEO_MIMES = new Set([
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/ogg',
]);

export const PREVIEWABLE_AUDIO_MIMES = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/ogg',
  'audio/webm',
  'audio/aac',
  'audio/flac',
  'audio/mp4',
]);

export const PREVIEWABLE_TEXT_MIMES = new Set([
  'text/plain',
  'text/csv',
  'text/markdown',
  'application/json',
  'application/xml',
  'text/xml',
]);

const EXT_TO_PREVIEW_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  ogv: 'video/ogg',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  pdf: 'application/pdf',
  txt: 'text/plain',
  log: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  xml: 'text/plain',
  yml: 'text/plain',
  yaml: 'text/plain',
  ts: 'text/plain',
  tsx: 'text/plain',
  js: 'text/plain',
  jsx: 'text/plain',
  py: 'text/plain',
  sh: 'text/plain',
  sql: 'text/plain',
  css: 'text/plain',
  ini: 'text/plain',
};

export type PreviewKind = 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'other';

export function resolvePreviewMime(mimeType: string, fileName?: string): string {
  const normalized = mimeType.split(';')[0].trim().toLowerCase();
  if (
    PREVIEWABLE_IMAGE_MIMES.has(normalized) ||
    PREVIEWABLE_VIDEO_MIMES.has(normalized) ||
    PREVIEWABLE_AUDIO_MIMES.has(normalized) ||
    normalized === 'application/pdf' ||
    PREVIEWABLE_TEXT_MIMES.has(normalized)
  ) {
    return normalized;
  }
  if (fileName) {
    const dot = fileName.lastIndexOf('.');
    const ext = dot >= 0 ? fileName.slice(dot + 1).toLowerCase() : '';
    if (ext && EXT_TO_PREVIEW_MIME[ext]) {
      return EXT_TO_PREVIEW_MIME[ext];
    }
  }
  return normalized || 'application/octet-stream';
}

const UNSAFE_TEXT_MIMES = new Set(['text/html', 'text/xml', 'application/xhtml+xml']);

export function getPreviewKind(mimeType: string, fileName?: string): PreviewKind {
  const mime = resolvePreviewMime(mimeType, fileName);
  if (UNSAFE_TEXT_MIMES.has(mime)) return 'other';
  if (PREVIEWABLE_IMAGE_MIMES.has(mime)) return 'image';
  if (PREVIEWABLE_VIDEO_MIMES.has(mime)) return 'video';
  if (PREVIEWABLE_AUDIO_MIMES.has(mime)) return 'audio';
  if (mime === 'application/pdf') return 'pdf';
  if (PREVIEWABLE_TEXT_MIMES.has(mime) || mime.startsWith('text/')) return 'text';
  return 'other';
}

export function isInlinePreviewable(mimeType: string, fileName?: string): boolean {
  return getPreviewKind(mimeType, fileName) !== 'other';
}
