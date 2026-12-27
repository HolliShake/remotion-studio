/** Thin fetch wrapper for the studio API: one error format. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly issues?: { path: string; message: string }[];

  constructor(
    status: number,
    code: string,
    message: string,
    issues?: { path: string; message: string }[],
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.issues = issues;
  }
}

const handle = async <T>(response: Response): Promise<T> => {
  if (response.ok) {
    if (response.status === 204) return undefined as T;
    return (await response.json().catch(() => undefined)) as T;
  }
  const body = (await response.json().catch(() => null)) as {
    error?: string;
    message?: string;
    issues?: { path: string; message: string }[];
  } | null;
  throw new ApiError(
    response.status,
    body?.error ?? 'HTTP_ERROR',
    body?.message ?? 'The request failed.',
    body?.issues,
  );
};

export const api = {
  get: async <T>(path: string): Promise<T> =>
    handle<T>(await fetch(path, { credentials: 'same-origin' })),
  post: async <T>(path: string, body?: unknown): Promise<T> =>
    handle<T>(
      await fetch(path, {
        method: 'POST',
        credentials: 'same-origin',
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
    ),
  patch: async <T>(path: string, body: unknown): Promise<T> =>
    handle<T>(
      await fetch(path, {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    ),
  put: async <T>(path: string, body: unknown): Promise<T> =>
    handle<T>(
      await fetch(path, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    ),
  delete: async <T>(path: string): Promise<T> =>
    handle<T>(await fetch(path, { method: 'DELETE', credentials: 'same-origin' })),
  upload: async <T>(path: string, file: File): Promise<T> => {
    const form = new FormData();
    form.append('file', file);
    return handle<T>(await fetch(path, { method: 'POST', body: form, credentials: 'same-origin' }));
  },
};
