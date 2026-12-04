import type { ApiResponse } from '@akaidrive/shared';

export class ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

export async function apiRequest<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, {
    ...init,
    headers,
    credentials: 'include',
  });

  const payload = (await res.json().catch(() => null)) as ApiResponse<T> | null;
  if (!res.ok || !payload || !payload.success) {
    const code = payload && !payload.success ? payload.error.code : 'REQUEST_ERROR';
    const message =
      payload && !payload.success ? payload.error.message : `Request failed (${res.status})`;
    throw new ApiError(code, message, res.status);
  }

  return payload.data;
}
