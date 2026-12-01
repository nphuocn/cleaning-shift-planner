/**
 * Types mirroring the PHP API's JSON contract.
 *
 * Both backends - the real HTTP client and the in-browser mock used for the
 * hosted demo - are typed against this file, so the UI cannot accidentally
 * depend on something only one of them provides.
 */

export type Role = 'supervisor' | 'cleaner';

export type ShiftStatus =
  | 'unassigned'
  | 'assigned'
  | 'in_progress'
  | 'completed'
  | 'missed'
  | 'cancelled';

export type AbsenceReason = 'sick' | 'vacation' | 'training' | 'other';

export type Severity = 'hard' | 'soft' | 'info';

/** A single reason why an assignment is a problem. */
export interface Finding {
  code: string;
  severity: Severity;
  message: string;
  data?: Record<string, unknown>;
}

export interface Skill {
  code: string;
  name: string;
}

export interface Site {
  id: number;
  name: string;
  address: string;
  city: string;
  travel_zone: string;
  access_info: string | null;
  contact_name: string | null;
  contact_phone: string | null;
  required_skills: Skill[];
}

export interface StaffMember {
  id: number;
  full_name: string;
  email: string;
  role: Role;
  phone: string | null;
  weekly_max_hours: number;
  home_city: string | null;
  skills: Skill[];
}

export interface AuthUser {
  id: number;
  full_name: string;
  email: string;
  role: Role;
}

export interface LoginResponse {
  token: string;
  expires_at: string;
  user: AuthUser;
}

export interface ShiftTask {
  id: number;
  label: string;
  is_done: boolean;
  done_at: string | null;
}

export interface ShiftAssignee {
  id: number;
  full_name: string;
  phone: string | null;
}

export interface Shift {
  id: number;
  starts_at: string;
  ends_at: string;
  duration_hours: number;
  status: ShiftStatus;
  instructions: string | null;
  needs_attention: boolean;
  skill_override: boolean;
  hours_override: boolean;
  checked_in_at: string | null;
  checked_out_at: string | null;
  completion_note: string | null;
  cancel_reason: string | null;
  version: number;
  site: Site;
  assignee: ShiftAssignee | null;
  tasks: ShiftTask[];
  task_summary: { done: number; total: number };
  timing: {
    is_overdue: boolean;
    is_starting_soon: boolean;
    late_minutes: number | null;
    was_late: boolean;
  };
}

/** One person's suitability for one shift, with the reasoning. */
export interface Candidate {
  user_id: number;
  full_name: string;
  phone: string | null;
  home_city: string | null;
  week_hours: number;
  week_limit_hours: number;
  visits_last_60d: number;
  score: number;
  reasons: string[];
  blockers: Finding[];
  warnings: Finding[];
  required_overrides: string[];
}

export interface CandidateBuckets {
  available: Candidate[];
  needs_override: Candidate[];
  blocked: Candidate[];
}

export interface Absence {
  id: number;
  user_id: number;
  user_name: string;
  reason: AbsenceReason;
  starts_at: string;
  ends_at: string;
  status: 'active' | 'cancelled';
  note: string | null;
  created_by: number | null;
  created_by_name: string | null;
  created_at: string;
  is_current?: boolean;
}

/** What one released shift looks like in the impact report. */
export interface ReleasedShift {
  shift: Shift;
  was_in_progress: boolean;
  available_count: number;
  override_count: number;
  top_candidates: Candidate[];
  fallback_candidates: Candidate[];
}

export interface SkippedShift {
  shift: Shift;
  reason: string;
}

/** The response to reporting an absence: the whole workflow in one payload. */
export interface AbsenceImpactReport {
  absence: Absence;
  released: ReleasedShift[];
  skipped: SkippedShift[];
  summary: {
    released_count: number;
    skipped_count: number;
    uncoverable_count: number;
    hours_at_risk: number;
  };
}

export interface AuditEntry {
  id: number;
  entity_type: string;
  entity_id: number | null;
  action: string;
  actor_user_id: number | null;
  actor_label: string | null;
  summary: string;
  payload: Record<string, unknown> | null;
  created_at: string;
}

export interface OutboxMessage {
  id: number;
  recipient_user_id: number | null;
  recipient_label: string;
  channel: 'sms' | 'email' | 'push';
  subject: string;
  body: string;
  shift_id: number | null;
  created_at: string;
}

export interface WorkloadRow {
  user_id: number;
  full_name: string;
  hours: number;
  limit_hours: number;
  shift_count: number;
  utilisation: number | null;
  over_limit: boolean;
}

export interface Coverage {
  range: { from: string; to: string };
  shifts_by_status: Record<ShiftStatus, number>;
  totals: {
    shifts: number;
    plannable: number;
    staffed: number;
    planned_hours: number;
    coverage_rate: number | null;
    needs_attention: number;
    open_future: number;
    overdue: number;
  };
  workload: WorkloadRow[];
  absences_in_range: Array<{
    id: number;
    user_id: number;
    full_name: string;
    reason: AbsenceReason;
    starts_at: string;
    ends_at: string;
  }>;
}

export interface Bootstrap {
  sites: Site[];
  staff: StaffMember[];
  skills: Array<{ id: number; code: string; name: string }>;
  rules: {
    travel_buffer_same_zone: number;
    travel_buffer_cross_zone: number;
    busy_day_shift_count: number;
    checkin_early_grace_min: number;
    checkin_late_threshold_min: number;
    max_absence_days: number;
  };
  server_time: string;
  demo: { reset_enabled: boolean };
}

export interface ShiftMutation {
  shift: Shift;
  warnings: Finding[];
}

export interface DemoAccount {
  email: string;
  role: Role;
  name: string;
}

/**
 * Normalised API error. Every failure the UI handles - a double booking, a
 * required override, a version conflict - arrives as one of these.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Record<string, any> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** Rules the caller could accept to make the request succeed. */
  get requiredOverrides(): string[] {
    const requires = this.details?.requires;
    return Array.isArray(requires) ? requires.filter((r): r is string => typeof r === 'string') : [];
  }

  /** Findings the server returned alongside the refusal. */
  get conflicts(): Finding[] {
    const conflicts = this.details?.conflicts;
    return Array.isArray(conflicts) ? (conflicts as Finding[]) : [];
  }

  get isVersionConflict(): boolean {
    return this.code === 'VERSION_CONFLICT';
  }

  get currentShift(): Shift | null {
    return (this.details?.current_shift as Shift | undefined) ?? null;
  }
}

/** Everything the UI can ask of a backend. Implemented twice: HTTP and mock. */
export interface ApiClient
{
  readonly mode: 'http' | 'demo';

  demoAccounts(): Promise<{ accounts: DemoAccount[]; password: string; notice: string }>;
  login(email: string, password: string): Promise<LoginResponse>;
  me(): Promise<AuthUser>;
  setToken(token: string | null): void;

  bootstrap(): Promise<Bootstrap>;
  listShifts(params: {
    from?: string;
    to?: string;
    siteId?: number;
    userId?: number;
    status?: string;
    needsAttention?: boolean;
  }): Promise<{ range: { from: string; to: string }; shifts: Shift[] }>;
  getShift(id: number): Promise<Shift>;
  candidates(shiftId: number): Promise<{ shift: Shift; candidates: CandidateBuckets }>;
  shiftActivity(shiftId: number): Promise<AuditEntry[]>;

  createShift(input: {
    site_id: number;
    starts_at: string;
    ends_at: string;
    user_id?: number | null;
    instructions?: string | null;
    override_skill?: boolean;
    override_hours?: boolean;
  }): Promise<ShiftMutation>;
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
  ): Promise<ShiftMutation>;
  assignShift(
    id: number,
    input: {
      user_id: number;
      version: number;
      override_skill?: boolean;
      override_hours?: boolean;
      force?: boolean;
    },
  ): Promise<ShiftMutation>;
  unassignShift(id: number, input: { version: number; reason?: string }): Promise<ShiftMutation>;
  cancelShift(id: number, input: { version: number; reason: string }): Promise<ShiftMutation>;

  checkIn(id: number, version: number): Promise<ShiftMutation>;
  checkOut(id: number, version: number, note?: string): Promise<ShiftMutation>;
  setTaskDone(shiftId: number, taskId: number, isDone: boolean): Promise<Shift>;

  listAbsences(status?: string): Promise<Absence[]>;
  reportAbsence(input: {
    user_id: number;
    reason: AbsenceReason;
    starts_at: string;
    ends_at: string;
    note?: string | null;
  }): Promise<AbsenceImpactReport>;
  cancelAbsence(id: number): Promise<{ absence: Absence; still_unstaffed: Shift[] }>;

  activity(limit?: number): Promise<{ audit: AuditEntry[]; notifications: OutboxMessage[] }>;
  coverage(from: string, to: string): Promise<Coverage>;
  resetDemo(): Promise<unknown>;
}
