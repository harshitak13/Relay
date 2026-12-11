import type { ApiError, AuthResponse, LoginRequest, RegisterRequest } from "@relay/shared";

/** Thrown for any non-2xx response, carrying the server's ApiError body. */
export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiError,
  ) {
    super(body.error);
  }
}

async function request<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: init?.method ?? "GET",
    headers: init?.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    // Cookies are sent automatically: same origin, thanks to the rewrite in next.config.ts.
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({ error: res.statusText }))) as ApiError;
    throw new ApiRequestError(res.status, body);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export const api = {
  register: (body: RegisterRequest) =>
    request<AuthResponse>("/auth/register", { method: "POST", body }),
  login: (body: LoginRequest) => request<AuthResponse>("/auth/login", { method: "POST", body }),
  logout: () => request<void>("/auth/logout", { method: "POST" }),
  me: () => request<AuthResponse>("/auth/me"),
};
