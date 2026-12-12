import type {
  ApiError,
  AuthResponse,
  CatchUp,
  ClubDetail,
  ClubSummary,
  EventDetail,
  LoginRequest,
  MyTurn,
  PlaybookDetail,
  PlaybookSummary,
  RegisterRequest,
} from "@relay/shared";

/** Thrown for any non-2xx response, carrying the server's ApiError body. */
export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiError,
  ) {
    super(body.error);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    // Cookies are sent automatically: same origin, thanks to the rewrite in next.config.ts.
  });
  if (!res.ok) {
    const error = (await res.json().catch(() => ({ error: "Server error" }))) as ApiError;
    throw new ApiRequestError(res.status, error);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

const get = <T>(path: string) => request<T>("GET", path);
const post = <T>(path: string, body?: unknown) => request<T>("POST", path, body);

export const api = {
  register: (body: RegisterRequest) => post<AuthResponse>("/auth/register", body),
  login: (body: LoginRequest) => post<AuthResponse>("/auth/login", body),
  logout: () => post<void>("/auth/logout"),
  me: () => get<AuthResponse>("/auth/me"),

  clubs: () => get<ClubSummary[]>("/clubs"),
  club: (id: string) => get<ClubDetail>(`/clubs/${id}`),
  createClub: (name: string, domains: string[]) => post<ClubDetail>("/clubs", { name, domains }),
  addDomain: (clubId: string, name: string) =>
    post<ClubDetail>(`/clubs/${clubId}/domains`, { name }),
  setDomainMember: (clubId: string, domainId: string, userId: string, isLead: boolean) =>
    request<ClubDetail>("PUT", `/clubs/${clubId}/domains/${domainId}/members/${userId}`, {
      isLead,
    }),
  removeDomainMember: (clubId: string, domainId: string, userId: string) =>
    request<ClubDetail>("DELETE", `/clubs/${clubId}/domains/${domainId}/members/${userId}`),
  setAdmin: (clubId: string, userId: string, isAdmin: boolean) =>
    request<ClubDetail>("PATCH", `/clubs/${clubId}/members/${userId}`, { isAdmin }),
  removeMember: (clubId: string, userId: string) =>
    request<void>("DELETE", `/clubs/${clubId}/members/${userId}`),
  newInvite: (clubId: string) => post<ClubDetail>(`/clubs/${clubId}/invite`),
  invite: (token: string) => get<{ clubName: string }>(`/invites/${encodeURIComponent(token)}`),
  join: (token: string) => post<{ clubId: string }>(`/invites/${encodeURIComponent(token)}`),

  playbooks: (clubId: string) => get<PlaybookSummary[]>(`/clubs/${clubId}/playbooks`),
  createEvent: (clubId: string, body: { name: string; eventDate: string; fromEventId?: string }) =>
    post<{ id: string }>(`/clubs/${clubId}/events`, body),
  event: (id: string) => get<EventDetail>(`/events/${id}`),
  closeEvent: (id: string) => post<void>(`/events/${id}/close`),
  playbook: (eventId: string) => get<PlaybookDetail | null>(`/events/${eventId}/playbook`),
  myTurn: () => get<MyTurn[]>("/events/my-turn"),
  startCatchUp: (eventId: string) => post<CatchUp | null>(`/events/${eventId}/catchup`),
  catchUp: (id: string) => get<CatchUp>(`/events/catchups/${id}`),
};

export const errorMessage = (err: unknown) =>
  err instanceof ApiRequestError
    ? err.message
    : "Could not reach the server. Check your connection.";
