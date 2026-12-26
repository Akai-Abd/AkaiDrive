const ACTIVITY_ACTION_LABELS: Record<string, string> = {
  'file.upload_complete': 'Upload Completed',
  'file.uploaded': 'File Uploaded',
  'file.renamed': 'File Renamed',
  'file.moved': 'File Moved',
  'file.deleted': 'File Moved to Trash',
  'file.restored': 'File Restored',
  'file.purged': 'File Permanently Deleted',
  'file.permanent_deleted': 'File Permanently Deleted',
  'folder.created': 'Folder Created',
  'folder.renamed': 'Folder Renamed',
  'folder.deleted': 'Folder Deleted',
  'share.created': 'Share Link Created',
  'share.updated': 'Share Link Updated',
  'share.revoked': 'Share Link Revoked',
  'share.regenerated': 'Share Link Regenerated',
  'share.accessed': 'Share Link Accessed',
  'share.invited': 'Collaborator Invited',
  'permission.granted': 'Permission Granted',
  'permission.revoked': 'Permission Revoked',
  'storage.connected': 'Google Drive Connected',
  'storage.disconnected': 'Google Drive Disconnected',
  'storage.synced': 'Google Drive Synced',
  'storage.access_requested': 'Drive Access Requested',
  'api_key.created': 'API Key Created',
  'api_key.revoked': 'API Key Revoked',
  'auth.login': 'Signed In',
  'auth.register': 'Account Registered',
  'admin.oauth_updated': 'OAuth Settings Updated',
  'admin.user_role_updated': 'User Role Updated',
  'admin.user_drive_access_updated': 'Drive Access Updated',
  'admin.user_removed': 'User Removed',
};

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Formats a dotted activity action identifier into a readable Title Case label. */
export function formatActivityAction(action: string): string {
  const normalized = action.trim();
  if (!normalized) return 'Unknown Action';
  const mapped = ACTIVITY_ACTION_LABELS[normalized];
  if (mapped) return mapped;

  return normalized
    .split(/[._]+/)
    .filter(Boolean)
    .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1).toLowerCase())
    .join(' ');
}

/** Summarizes activity metadata into a concise single-line description. */
export function formatActivitySummary(_action: string, metadata: Record<string, unknown>): string {
  if (!metadata || typeof metadata !== 'object') {
    return 'No additional details';
  }

  const error = readString(metadata.error);
  const fileName = readString(metadata.fileName) ?? readString(metadata.name);
  const oldName = readString(metadata.oldName);
  const newName = readString(metadata.newName);

  if (error) {
    return fileName ? `${fileName} — ${error}` : error;
  }

  if (oldName && newName) {
    return `${oldName} → ${newName}`;
  }

  const changesCount = readNumber(metadata.changesCount);
  const errorsCount = readNumber(metadata.errorsCount);
  if (changesCount !== null) {
    const changesLabel = `${changesCount} change${changesCount === 1 ? '' : 's'}`;
    if (errorsCount !== null && errorsCount > 0) {
      return `${changesLabel}, ${errorsCount} error${errorsCount === 1 ? '' : 's'}`;
    }
    return changesLabel;
  }

  const count = readNumber(metadata.count);
  if (count !== null) {
    return `${count} item${count === 1 ? '' : 's'}`;
  }

  const granteeEmail = readString(metadata.granteeEmail);
  const role = readString(metadata.role);
  if (granteeEmail) {
    return role ? `${granteeEmail} (${role})` : granteeEmail;
  }

  const targetType = readString(metadata.targetType);
  if (fileName) {
    return targetType ? `${fileName} (${targetType})` : fileName;
  }

  if (targetType) {
    return `Target: ${targetType}`;
  }

  const email = readString(metadata.email);
  const status = readString(metadata.status);
  const provider = readString(metadata.provider);
  if (email) {
    if (provider) return `${email} (${provider})`;
    if (status) return `${email} (${status})`;
    return email;
  }

  if (role) return `Role: ${role}`;
  if (status) return `Status: ${status}`;
  if (provider) return `Provider: ${provider}`;

  if ('folderId' in metadata) {
    return metadata.folderId === null ? 'Moved to Root' : 'Moved to folder';
  }

  const fallbackParts: string[] = [];
  for (const [key, val] of Object.entries(metadata)) {
    if (typeof val === 'string' && val.trim()) {
      fallbackParts.push(`${key}: ${val.trim()}`);
    } else if (typeof val === 'number' || typeof val === 'boolean') {
      fallbackParts.push(`${key}: ${String(val)}`);
    }
  }

  return fallbackParts.length > 0 ? fallbackParts.join(' · ') : 'No additional details';
}

export interface FolderPathInput {
  id: string;
  parentId: string | null;
  name: string;
}

export interface FolderPathOption {
  id: string;
  label: string;
}

/** Builds alphabetically sorted hierarchical folder labels while guarding against cyclic parent links. */
export function buildFolderPathOptions(folders: FolderPathInput[]): FolderPathOption[] {
  const byId = new Map<string, FolderPathInput>();
  for (const folder of folders) {
    byId.set(folder.id, folder);
  }

  const options = folders.map((folder) => {
    const parts: string[] = [];
    const visited = new Set<string>();
    let current: FolderPathInput | undefined = folder;

    while (current && !visited.has(current.id)) {
      visited.add(current.id);
      parts.unshift(current.name);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }

    return {
      id: folder.id,
      label: parts.join(' / '),
    };
  });

  return options.sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));
}

/** Copies text to the clipboard using Clipboard API with an execCommand fallback when unavailable. */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }

  if (typeof document === 'undefined' || !document.body) {
    return false;
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.left = '-9999px';
  textarea.style.opacity = '0';

  document.body.appendChild(textarea);
  try {
    textarea.focus();
    textarea.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    document.body.removeChild(textarea);
  }
}
