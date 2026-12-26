export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return 'Unknown';
  }
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const exp = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / 1024 ** exp;
  return `${val >= 100 ? Math.round(val) : val.toFixed(1)} ${units[exp]}`;
}

export function formatRelativeTime(iso: string | Date | null | undefined): string {
  if (!iso) return 'Never';
  const date = typeof iso === 'string' ? new Date(iso) : iso;
  const timeMs = date.getTime();
  if (Number.isNaN(timeMs)) return 'Unknown';
  const diffSec = Math.round((Date.now() - timeMs) / 1000);
  if (diffSec < 0) {
    const absSec = Math.abs(diffSec);
    if (absSec < 60) return 'in <1m';
    if (absSec < 3600) return `in ${Math.ceil(absSec / 60)}m`;
    if (absSec < 86400) return `in ${Math.ceil(absSec / 3600)}h`;
    return `on ${date.toLocaleDateString()}`;
  }
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return date.toLocaleDateString();
}
