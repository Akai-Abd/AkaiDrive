export interface ProviderCapabilities {
  resumableUploads: boolean;
  multipartUploads: boolean;
  nativeFolders: boolean;
  nativeTrash: boolean;
  supportsQuota: boolean;
}

export interface QuotaInfo {
  isKnown: boolean;
  totalBytes: number | null;
  usedBytes: number | null;
  availableBytes: number | null;
  source: 'provider' | 'manual' | 'unknown';
}

export interface InitUploadInput {
  fileId: string;
  fileName: string;
  mimeType: string;
  expectedSizeBytes: number | null;
}

export interface InitUploadResult {
  providerUploadId: string;
  providerKey?: string;
}

export interface UploadChunkInput {
  providerUploadId: string;
  providerKey?: string;
  partNumber: number;
  startByte: number;
  totalBytes: number | null;
  chunk: Uint8Array | ReadableStream<Uint8Array>;
  chunkLength?: number;
  isFinal: boolean;
}

export interface UploadChunkResult {
  eTag?: string;
  completedProviderFile?: ProviderFileMetadata;
}

export interface CompleteUploadInput {
  providerUploadId: string;
  providerKey?: string;
  parts: Array<{ partNumber: number; eTag: string }>;
}

export interface ProviderFileMetadata {
  providerFileId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  checksum?: string;
  eTag?: string;
  modifiedAt?: Date;
  trashed?: boolean;
  parents?: string[];
}

export interface DownloadResult {
  stream: ReadableStream<Uint8Array>;
  status: number;
  contentType?: string;
  contentLength?: number;
  contentRange?: string;
}

export interface ProviderChangeItem {
  providerFileId: string;
  removed: boolean;
  file?: ProviderFileMetadata;
}

export interface StorageProvider {
  readonly capabilities: ProviderCapabilities;
  testConnection(): Promise<boolean>;
  getQuota(): Promise<QuotaInfo>;
  initUpload(input: InitUploadInput): Promise<InitUploadResult>;
  uploadChunk(input: UploadChunkInput): Promise<UploadChunkResult>;
  completeUpload(input: CompleteUploadInput): Promise<ProviderFileMetadata>;
  abortUpload(providerUploadId: string, providerKey?: string): Promise<void>;
  download(providerFileId: string, rangeHeader?: string, signal?: AbortSignal): Promise<DownloadResult>;
  delete(providerFileId: string): Promise<void>;
  setTrashed?(providerFileId: string, trashed: boolean): Promise<void>;
  rename(providerFileId: string, newName: string): Promise<void>;
  copy?(providerFileId: string, newName: string): Promise<ProviderFileMetadata>;
  getMetadata(providerFileId: string): Promise<ProviderFileMetadata | null>;
  findUploadFile?(uploadId: string): Promise<ProviderFileMetadata | null>;
  listChanges?(cursor: string | null): Promise<{
    nextCursor: string;
    changes: ProviderChangeItem[];
  }>;
}
