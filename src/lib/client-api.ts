// Browser-side wrapper for the JSON API. Throws ApiRequestError with the server's error code and
// per-field messages so forms can show them.

export class ApiRequestError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public fields?: Record<string, string>,
  ) {
    super(message);
  }
}

interface Init {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  /** JSON body. */
  body?: unknown;
  /** Multipart body (uploads). The browser sets the boundary, so no Content-Type is sent. */
  formData?: FormData;
  headers?: Record<string, string>;
}

export async function apiFetch<T = unknown>(path: string, init: Init = {}): Promise<T> {
  const headers: Record<string, string> = { ...init.headers };
  let body: BodyInit | undefined;
  if (init.formData) {
    body = init.formData;
  } else if (init.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(init.body);
  }

  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method: init.method ?? "GET",
      headers,
      body,
      credentials: "same-origin",
    });
  } catch {
    throw new ApiRequestError(0, "network_error", "Couldn't reach the server. Check your connection.");
  }
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => null)) as {
    error?: { code?: string; message?: string; fields?: Record<string, string> };
  } | null;
  if (!res.ok) {
    throw new ApiRequestError(
      res.status,
      data?.error?.code ?? "unknown",
      data?.error?.message ?? "Something went wrong.",
      data?.error?.fields,
    );
  }
  return data as T;
}
