/**
 * HTTP client for the PHP API.
 *
 * The only interesting part is error handling: the server's JSON error
 * envelope is turned back into a typed ApiError so the UI can branch on
 * `code` (OVERRIDE_REQUIRED, DOUBLE_BOOKED, VERSION_CONFLICT, ...) instead of
 * matching on message strings.
 */

import {
  ApiError,
  type Absence,
  type AbsenceImpactReport,
  type AbsenceReason,
  type ApiClient,
  type AuditEntry,
  type AuthUser,
  type Bootstrap,
  type CandidateBuckets,
  type Coverage,
  type DemoAccount,
  type LoginResponse,
  type OutboxMessage,
  type Shift,
  type ShiftMutation,
} from './types';

const TOKEN_STORAGE_KEY = 'cleanshift.token';

export class HttpApiClient implements ApiClient {
  readonly mode = 'http' as const;

  private token: string | null = null;

  constructor(private readonly baseUrl: string = '') {
    try {
      this.token = localStorage.getItem(TOKEN_STORAGE_KEY);
    } catch {
      // Private browsing or blocked storage: run without a remembered session.
      this.token = null;
    }
  }

  setToken(token: string | null): void {
    this.token = token;
    try {
      if (token === null) {
        localStorage.removeItem(TOKEN_STORAGE_KEY);
      } else {
        localStorage.setItem(TOKEN_STORAGE_KEY, token);
      }
    } catch {
      /* non-fatal */
    }
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (this.token !== null) {
      headers.Authorization = `Bearer ${this.token}`;
    }

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (cause) {
      throw new ApiError(
        0,
        'NETWORK_ERROR',
        'Could not reach the API. Is the PHP server running on port 8080?',
        { cause: String(cause) },
      );
    }

    if (response.status === 204) {
      return undefined as T;
    }

    const text = await response.text();
    let payload: any = null;
    if (text !== '') {
      try {
        payload = JSON.parse(text);
      } catch {
        if (!response.ok) {
          throw new ApiError(response.status, 'BAD_RESPONSE', text.slice(0, 300));
        }
        throw new ApiError(response.status, 'BAD_RESPONSE', 'The API returned a response that is not JSON.');
      }
    }

    if (!response.ok) {
      const error = payload?.error ?? {};
      throw new ApiError(
        response.status,
        typeof error.code === 'string' ? error.code : 'UNKNOWN_ERROR',
        typeof error.message === 'string' ? error.message : `Request failed with status ${response.status}.`,
        error.details ?? {},
      );
    }

    return payload as T;
  }

  demoAccounts(): Promise<{ accounts: DemoAccount[]; password: string; notice: string }> {
    return this.request('GET', '/api/demo/accounts');
  }

  async login(email: string, password: string): Promise<LoginResponse> {
    const result = await this.request<LoginResponse>('POST', '/api/auth/login', { email, password });
    this.setToken(result.token);
    return result;
  }

  async me(): Promise<AuthUser> {
    const result = await this.request<{ user: AuthUser }>('GET', '/api/auth/me');
    return result.user;
  }

  bootstrap(): Promise<Bootstrap> {
    return this.request('GET', '/api/meta');
  }

  listShifts(params: {
    from?: string;
    to?: string;
    siteId?: number;
    userId?: number;
    status?: string;
    needsAttention?: boolean;
  }): Promise<{ range: { from: string; to: string }; shifts: Shift[] }> {
    const query = new URLSearchParams();
    if (params.from) query.set('from', params.from);
    if (params.to) query.set('to', params.to);
    if (params.siteId) query.set('site_id', String(params.siteId));
    if (params.userId) query.set('user_id', String(params.userId));
    if (params.status) query.set('status', params.status);
    if (params.needsAttention) query.set('needs_attention', '1');

    const suffix = query.toString() === '' ? '' : `?${query.toString()}`;
    return this.request('GET', `/api/shifts${suffix}`);
  }

  async getShift(id: number): Promise<Shift> {
    const result = await this.request<{ shift: Shift }>('GET', `/api/shifts/${id}`);
    return result.shift;
  }

  candidates(shiftId: number): Promise<{ shift: Shift; candidates: CandidateBuckets }> {
    return this.request('GET', `/api/shifts/${shiftId}/candidates`);
  }

  async shiftActivity(shiftId: number): Promise<AuditEntry[]> {
    const result = await this.request<{ audit: AuditEntry[] }>('GET', `/api/shifts/${shiftId}/activity`);
    return result.audit;
  }

  createShift(input: {
    site_id: number;
    starts_at: string;
    ends_at: string;
    user_id?: number | null;
    instructions?: string | null;
    override_skill?: boolean;
    override_hours?: boolean;
  }): Promise<ShiftMutation> {
    return this.request('POST', '/api/shifts', input);
  }

  rescheduleShift(
    id: number,
    input: {
      version: number;
      starts_at: string;
      ends_at: string;
      instructions?: string | null;
      override_skill?: boolean;
      override_hours?: boolean;
    },
  ): Promise<ShiftMutation> {
    return this.request('PATCH', `/api/shifts/${id}`, input);
  }

  assignShift(
    id: number,
    input: {
      user_id: number;
      version: number;
      override_skill?: boolean;
      override_hours?: boolean;
      force?: boolean;
    },
  ): Promise<ShiftMutation> {
    return this.request('POST', `/api/shifts/${id}/assign`, input);
  }

  unassignShift(id: number, input: { version: number; reason?: string }): Promise<ShiftMutation> {
    return this.request('POST', `/api/shifts/${id}/unassign`, input);
  }

  cancelShift(id: number, input: { version: number; reason: string }): Promise<ShiftMutation> {
    return this.request('POST', `/api/shifts/${id}/cancel`, input);
  }

  checkIn(id: number, version: number): Promise<ShiftMutation> {
    return this.request('POST', `/api/shifts/${id}/check-in`, { version });
  }

  checkOut(id: number, version: number, note?: string): Promise<ShiftMutation> {
    return this.request('POST', `/api/shifts/${id}/check-out`, { version, note });
  }

  async setTaskDone(shiftId: number, taskId: number, isDone: boolean): Promise<Shift> {
    const result = await this.request<{ shift: Shift }>(
      'PATCH',
      `/api/shifts/${shiftId}/tasks/${taskId}`,
      { is_done: isDone },
    );
    return result.shift;
  }

  async listAbsences(status = 'active'): Promise<Absence[]> {
    const result = await this.request<{ absences: Absence[] }>(
      'GET',
      `/api/absences?status=${encodeURIComponent(status)}`,
    );
    return result.absences;
  }

  reportAbsence(input: {
    user_id: number;
    reason: AbsenceReason;
    starts_at: string;
    ends_at: string;
    note?: string | null;
  }): Promise<AbsenceImpactReport> {
    return this.request('POST', '/api/absences', input);
  }

  cancelAbsence(id: number): Promise<{ absence: Absence; still_unstaffed: Shift[] }> {
    return this.request('DELETE', `/api/absences/${id}`);
  }

  activity(limit = 80): Promise<{ audit: AuditEntry[]; notifications: OutboxMessage[] }> {
    return this.request('GET', `/api/activity?limit=${limit}`);
  }

  coverage(from: string, to: string): Promise<Coverage> {
    return this.request('GET', `/api/coverage?from=${from}&to=${to}`);
  }

  resetDemo(): Promise<unknown> {
    return this.request('POST', '/api/demo/reset', {});
  }
}
