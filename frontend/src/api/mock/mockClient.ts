/**
 * In-browser implementation of the API, used for the hosted demo.
 *
 * It is a port of the PHP services, not a stub: the same rule codes, the same
 * HTTP statuses, the same audit trail and simulated outbox. That matters
 * because the exception handling is the thing being demonstrated - a mock
 * that always says yes would show nothing.
 *
 * State lives in memory and is mirrored to localStorage so a page reload does
 * not wipe the tester's work. It re-seeds automatically when the stored data
 * was generated on an earlier day, which keeps the week view populated.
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
  type Candidate,
  type CandidateBuckets,
  type Coverage,
  type DemoAccount,
  type Finding,
  type LoginResponse,
  type OutboxMessage,
  type ReleasedShift,
  type Shift,
  type ShiftMutation,
  type ShiftStatus,
  type SkippedShift,
} from '../types';
import {
  DEMO_ACCOUNTS,
  DEMO_PASSWORD,
  type Db,
  type DbShift,
  type DbUser,
  addDays,
  addMinutes,
  buildDemoDb,
  fmt,
  fmtDate,
  mondayOf,
  parse,
  showcaseDay,
  startOfDay,
} from './data';
import { OVERRIDE_FOR_CODE, RULES, evaluateConflicts, findSubstitutes, withSeverity } from './rules';

const STORAGE_KEY = 'cleanshift.demo.db.v1';
const SESSION_KEY = 'cleanshift.demo.session.v1';

const EDITABLE_STATUSES: ShiftStatus[] = ['unassigned', 'assigned', 'in_progress'];
const MIN_SHIFT_MINUTES = 15;
const MAX_SHIFT_MINUTES = 720;

const STATUS_LABELS: Record<ShiftStatus, string> = {
  unassigned: 'unstaffed',
  assigned: 'staffed',
  in_progress: 'in progress',
  completed: 'already completed',
  missed: 'recorded as missed',
  cancelled: 'cancelled',
};

/** Simulated network latency, so loading states are visible and honest. */
const LATENCY_MS = 110;
const settle = <T,>(value: T): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(value), LATENCY_MS));

const minutesBetween = (from: Date, to: Date): number => Math.round((to.getTime() - from.getTime()) / 60_000);

const windowLabel = (startsAt: Date, endsAt: Date): string => {
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][startsAt.getDay()];
  const time = (d: Date): string => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return `${weekday} ${startsAt.getDate()}.${startsAt.getMonth() + 1}. ${time(startsAt)}-${time(endsAt)}`;
};

export class MockApiClient implements ApiClient {
  readonly mode = 'demo' as const;

  private db: Db;
  private currentUserId: number | null = null;

  constructor() {
    this.db = this.load();
    this.restoreSession();
  }

  // -----------------------------------------------------------------
  // persistence
  // -----------------------------------------------------------------

  private load(): Db {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw !== null) {
        const parsed = JSON.parse(raw) as Db;
        // Stale data would show an empty week, so re-seed on a new day.
        if (parsed?.seededOn === fmtDate(new Date()) && Array.isArray(parsed.shifts)) {
          return parsed;
        }
      }
    } catch {
      /* corrupt or blocked storage - fall through to a fresh seed */
    }
    const fresh = buildDemoDb();
    this.persist(fresh);
    return fresh;
  }

  private persist(db: Db = this.db): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
    } catch {
      /* storage full or unavailable: the demo still works in memory */
    }
  }

  private restoreSession(): void {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      if (raw === null) return;
      const userId = Number(JSON.parse(raw));
      if (this.db.users.some((user) => user.id === userId)) {
        this.currentUserId = userId;
      }
    } catch {
      /* ignore */
    }
  }

  private nextId(): number {
    this.db.seq += 1;
    return this.db.seq;
  }

  // -----------------------------------------------------------------
  // auth
  // -----------------------------------------------------------------

  setToken(token: string | null): void {
    if (token === null) {
      this.currentUserId = null;
      try {
        localStorage.removeItem(SESSION_KEY);
      } catch {
        /* ignore */
      }
      return;
    }
    // In demo mode the "token" is just the user id.
    const userId = Number(token);
    if (Number.isFinite(userId)) {
      this.currentUserId = userId;
      try {
        localStorage.setItem(SESSION_KEY, JSON.stringify(userId));
      } catch {
        /* ignore */
      }
    }
  }

  private actor(): DbUser {
    const user = this.db.users.find((candidate) => candidate.id === this.currentUserId);
    if (!user) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Your demo session has ended. Please sign in again.');
    }
    if (!user.is_active) {
      throw new ApiError(403, 'FORBIDDEN', 'This demo account has been deactivated.');
    }
    return user;
  }

  private supervisor(): DbUser {
    const user = this.actor();
    if (user.role !== 'supervisor') {
      throw new ApiError(403, 'FORBIDDEN', 'Only supervisors can plan or reassign shifts.');
    }
    return user;
  }

  async demoAccounts(): Promise<{ accounts: DemoAccount[]; password: string; notice: string }> {
    return settle({
      accounts: DEMO_ACCOUNTS,
      password: DEMO_PASSWORD,
      notice: 'Demo environment. All data is fictitious; no real customers, staff or systems are involved.',
    });
  }

  async login(email: string, password: string): Promise<LoginResponse> {
    const user = this.db.users.find(
      (candidate) => candidate.email.toLowerCase() === email.trim().toLowerCase(),
    );
    if (!user || password !== DEMO_PASSWORD) {
      throw new ApiError(401, 'INVALID_CREDENTIALS', 'E-mail or password is incorrect.');
    }
    if (!user.is_active) {
      throw new ApiError(403, 'FORBIDDEN', 'This demo account has been deactivated.');
    }

    this.setToken(String(user.id));

    return settle({
      token: String(user.id),
      expires_at: fmt(addDays(new Date(), 1)),
      user: this.toAuthUser(user),
    });
  }

  async me(): Promise<AuthUser> {
    return settle(this.toAuthUser(this.actor()));
  }

  private toAuthUser(user: DbUser): AuthUser {
    return { id: user.id, full_name: user.full_name, email: user.email, role: user.role };
  }

  // -----------------------------------------------------------------
  // reads
  // -----------------------------------------------------------------

  async bootstrap(): Promise<Bootstrap> {
    this.actor();
    const skillName = new Map(this.db.skills.map((skill) => [skill.code, skill.name]));

    return settle({
      sites: this.db.sites
        .filter((site) => site.is_active)
        .map((site) => ({
          id: site.id,
          name: site.name,
          address: site.address,
          city: site.city,
          travel_zone: site.travel_zone,
          access_info: site.access_info,
          contact_name: site.contact_name,
          contact_phone: site.contact_phone,
          required_skills: site.required_skills.map((code) => ({ code, name: skillName.get(code) ?? code })),
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      staff: this.db.users
        .filter((user) => user.is_active)
        .map((user) => ({
          id: user.id,
          full_name: user.full_name,
          email: user.email,
          role: user.role,
          phone: user.phone,
          weekly_max_hours: user.weekly_max_hours,
          home_city: user.home_city,
          skills: user.skills.map((code) => ({ code, name: skillName.get(code) ?? code })),
        }))
        .sort((a, b) => b.role.localeCompare(a.role) || a.full_name.localeCompare(b.full_name)),
      skills: this.db.skills,
      rules: {
        travel_buffer_same_zone: RULES.TRAVEL_BUFFER_SAME_ZONE,
        travel_buffer_cross_zone: RULES.TRAVEL_BUFFER_CROSS_ZONE,
        busy_day_shift_count: RULES.BUSY_DAY_SHIFT_COUNT,
        checkin_early_grace_min: RULES.CHECKIN_EARLY_GRACE_MINUTES,
        checkin_late_threshold_min: RULES.CHECKIN_LATE_THRESHOLD_MINUTES,
        max_absence_days: RULES.MAX_ABSENCE_DAYS,
      },
      server_time: fmt(new Date()),
      demo: { reset_enabled: true },
    });
  }

  /** Mirrors ShiftRepository::sweepMissed() - idempotent housekeeping. */
  private sweepMissed(): void {
    const now = new Date();
    let changed = false;
    for (const shift of this.db.shifts) {
      if (parse(shift.ends_at) < now && (shift.status === 'assigned' || shift.status === 'unassigned')) {
        shift.status = 'missed';
        shift.needs_attention = true;
        shift.version += 1;
        changed = true;
      }
    }
    if (changed) this.persist();
  }

  async listShifts(params: {
    from?: string;
    to?: string;
    siteId?: number;
    userId?: number;
    status?: string;
    needsAttention?: boolean;
  }): Promise<{ range: { from: string; to: string }; shifts: Shift[] }> {
    const actor = this.actor();
    this.sweepMissed();

    const from = params.from ? parse(params.from) : mondayOf(new Date());
    const to = params.to ? parse(params.to) : addDays(from, 7);

    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
      throw new ApiError(422, 'VALIDATION_FAILED', 'Some fields need fixing: from.', {
        fields: { from: 'Must be a date in YYYY-MM-DD form.' },
      });
    }
    if (to <= from) {
      throw new ApiError(422, 'VALIDATION_FAILED', 'Some fields need fixing: to.', {
        fields: { to: 'The end of the range must be after the start.' },
      });
    }

    const userFilter = actor.role === 'supervisor' ? params.userId : actor.id;
    const statuses = params.status ? params.status.split(',').map((value) => value.trim()) : null;

    const shifts = this.db.shifts
      .filter((shift) => {
        const startsAt = parse(shift.starts_at);
        if (startsAt < from || startsAt >= to) return false;
        if (params.siteId && shift.site_id !== params.siteId) return false;
        if (userFilter && shift.assigned_user_id !== userFilter) return false;
        if (statuses && !statuses.includes(shift.status)) return false;
        if (params.needsAttention && !shift.needs_attention) return false;
        return true;
      })
      .sort(
        (a, b) =>
          a.starts_at.localeCompare(b.starts_at) ||
          (this.siteName(a.site_id) ?? '').localeCompare(this.siteName(b.site_id) ?? ''),
      )
      .map((shift) => this.hydrate(shift));

    return settle({ range: { from: fmtDate(from), to: fmtDate(to) }, shifts });
  }

  async getShift(id: number): Promise<Shift> {
    const actor = this.actor();
    const shift = this.requireShift(id);
    if (actor.role !== 'supervisor' && shift.assigned_user_id !== actor.id) {
      throw new ApiError(403, 'FORBIDDEN', 'You can only open your own shifts.');
    }
    return settle(this.hydrate(shift));
  }

  async candidates(shiftId: number): Promise<{ shift: Shift; candidates: CandidateBuckets }> {
    this.supervisor();
    const shift = this.requireShift(shiftId);
    return settle({ shift: this.hydrate(shift), candidates: findSubstitutes(this.db, shift) });
  }

  async shiftActivity(shiftId: number): Promise<AuditEntry[]> {
    this.supervisor();
    return settle(
      this.db.audit
        .filter((entry) => entry.entity_type === 'shift' && entry.entity_id === shiftId)
        .sort((a, b) => b.id - a.id)
        .slice(0, 40),
    );
  }

  // -----------------------------------------------------------------
  // planning writes
  // -----------------------------------------------------------------

  async assignShift(
    id: number,
    input: { user_id: number; version: number; override_skill?: boolean; override_hours?: boolean; force?: boolean },
  ): Promise<ShiftMutation> {
    const actor = this.supervisor();
    const shift = this.requireShift(id);
    this.assertVersion(shift, input.version);

    if (!EDITABLE_STATUSES.includes(shift.status)) {
      throw new ApiError(
        409,
        'SHIFT_NOT_EDITABLE',
        `This shift is ${STATUS_LABELS[shift.status]} and can no longer be re-staffed.`,
        { status: shift.status, shift_id: id },
      );
    }
    if (shift.status === 'in_progress' && input.force !== true) {
      throw new ApiError(
        409,
        'SHIFT_IN_PROGRESS',
        'The current cleaner has already checked in. Reassigning now will discard their check-in.',
        { status: shift.status, shift_id: id, confirm_with: 'force' },
      );
    }

    const previousUserId = shift.assigned_user_id;
    if (previousUserId === input.user_id) {
      throw new ApiError(409, 'ALREADY_ASSIGNED', 'That person is already on this shift.', {
        shift_id: id,
        user_id: input.user_id,
      });
    }

    const startsAt = parse(shift.starts_at);
    const endsAt = parse(shift.ends_at);
    const findings = evaluateConflicts(this.db, input.user_id, startsAt, endsAt, shift.site_id, shift.id);
    this.assertAssignable(findings, input.override_skill === true, input.override_hours === true, input.user_id, id);

    const candidate = this.db.users.find((user) => user.id === input.user_id);
    if (!candidate) {
      throw new ApiError(404, 'NOT_FOUND', `User #${input.user_id} does not exist.`);
    }

    const softCodes = withSeverity(findings, 'soft').map((item) => item.code);

    shift.assigned_user_id = input.user_id;
    shift.status = 'assigned';
    shift.needs_attention = false;
    shift.skill_override = softCodes.includes('SKILL_MISMATCH');
    shift.hours_override = softCodes.includes('MAX_HOURS_EXCEEDED');
    shift.checked_in_at = null;
    shift.checked_out_at = null;
    shift.version += 1;

    const siteName = this.siteName(shift.site_id) ?? 'site';
    const label = windowLabel(startsAt, endsAt);

    this.audit(
      'shift',
      id,
      previousUserId === null ? 'shift.assigned' : 'shift.reassigned',
      `${candidate.full_name} assigned to ${previousUserId === null ? 'an open shift' : 'a reassigned shift'} at ${siteName} (${label})` +
        (softCodes.length === 0 ? '' : ` with override: ${softCodes.join(', ')}`),
      actor,
      { user_id: input.user_id, previous_user_id: previousUserId, overrides: softCodes },
    );

    this.notify(input.user_id, candidate.full_name, 'sms', 'New shift assigned',
      `You have been assigned to ${siteName}, ${label}. Please confirm in the app.`, id);

    if (previousUserId !== null) {
      const previous = this.db.users.find((user) => user.id === previousUserId);
      this.notify(previousUserId, previous?.full_name ?? `user #${previousUserId}`, 'sms',
        'Shift removed from your plan',
        `${siteName} on ${label} is now covered by ${candidate.full_name}.`, id);
    }

    this.persist();
    return settle({ shift: this.hydrate(shift), warnings: withSeverity(findings, 'info') });
  }

  async unassignShift(id: number, input: { version: number; reason?: string }): Promise<ShiftMutation> {
    const actor = this.supervisor();
    const shift = this.requireShift(id);
    this.assertVersion(shift, input.version);

    if (shift.assigned_user_id === null) {
      throw new ApiError(409, 'ALREADY_UNASSIGNED', 'This shift has nobody on it already.', { shift_id: id });
    }
    if (!EDITABLE_STATUSES.includes(shift.status)) {
      throw new ApiError(409, 'SHIFT_NOT_EDITABLE',
        `This shift is ${STATUS_LABELS[shift.status]} and can no longer be changed.`, { status: shift.status });
    }

    const previous = this.db.users.find((user) => user.id === shift.assigned_user_id);
    shift.assigned_user_id = null;
    shift.status = 'unassigned';
    shift.needs_attention = true;
    shift.skill_override = false;
    shift.hours_override = false;
    shift.checked_in_at = null;
    shift.version += 1;

    this.audit('shift', id, 'shift.unassigned',
      `${previous?.full_name ?? 'Cleaner'} removed from shift${input.reason ? `: ${input.reason}` : ''}`,
      actor, { previous_user_id: previous?.id ?? null, reason: input.reason ?? null });

    this.persist();
    return settle({ shift: this.hydrate(shift), warnings: [] });
  }

  async cancelShift(id: number, input: { version: number; reason: string }): Promise<ShiftMutation> {
    const actor = this.supervisor();
    const shift = this.requireShift(id);
    this.assertVersion(shift, input.version);

    const reason = (input.reason ?? '').trim();
    if (reason.length < 3) {
      throw new ApiError(422, 'VALIDATION_FAILED', 'Some fields need fixing: reason.', {
        fields: { reason: 'Must be at least 3 characters.' },
      });
    }
    if (shift.status === 'cancelled') {
      throw new ApiError(409, 'ALREADY_CANCELLED', 'This shift is already cancelled.', { status: shift.status });
    }
    if (shift.status === 'completed') {
      throw new ApiError(409, 'SHIFT_NOT_EDITABLE',
        'A completed shift cannot be cancelled - it already happened.', { status: shift.status });
    }

    const previousStatus = shift.status;
    shift.status = 'cancelled';
    shift.cancel_reason = reason;
    shift.needs_attention = false;
    shift.version += 1;

    const site = this.db.sites.find((candidate) => candidate.id === shift.site_id);
    const label = windowLabel(parse(shift.starts_at), parse(shift.ends_at));

    this.audit('shift', id, 'shift.cancelled',
      `Visit to ${site?.name ?? '?'} on ${label} cancelled: ${reason}`, actor,
      { reason, previous_status: previousStatus });

    this.notify(null, `${site?.contact_name ?? 'Customer'} (site contact)`, 'email', 'Cleaning visit cancelled',
      `The cleaning visit to ${site?.name ?? '?'} on ${label} has been cancelled. Reason given: ${reason}.`, id);

    if (shift.assigned_user_id !== null) {
      const assignee = this.db.users.find((user) => user.id === shift.assigned_user_id);
      this.notify(shift.assigned_user_id, assignee?.full_name ?? 'cleaner', 'sms', 'Shift cancelled',
        `Your shift at ${site?.name ?? '?'} on ${label} has been cancelled.`, id);
    }

    this.persist();
    return settle({ shift: this.hydrate(shift), warnings: [] });
  }

  async createShift(input: {
    site_id: number;
    starts_at: string;
    ends_at: string;
    user_id?: number | null;
    instructions?: string | null;
    override_skill?: boolean;
    override_hours?: boolean;
  }): Promise<ShiftMutation> {
    const actor = this.supervisor();

    const startsAt = parse(input.starts_at);
    const endsAt = parse(input.ends_at);
    const fields: Record<string, string> = {};
    if (Number.isNaN(startsAt.getTime())) fields.starts_at = 'Must be a date and time, e.g. 2026-12-01 08:00.';
    if (Number.isNaN(endsAt.getTime())) fields.ends_at = 'Must be a date and time, e.g. 2026-12-01 11:00.';
    if (Object.keys(fields).length > 0) {
      throw new ApiError(422, 'VALIDATION_FAILED', `Some fields need fixing: ${Object.keys(fields).join(', ')}.`, { fields });
    }
    this.assertWindow(startsAt, endsAt);

    const site = this.db.sites.find((candidate) => candidate.id === input.site_id);
    if (!site) {
      throw new ApiError(422, 'UNKNOWN_SITE', `Site #${input.site_id} does not exist.`, { site_id: input.site_id });
    }
    if (!site.is_active) {
      throw new ApiError(422, 'SITE_INACTIVE', `${site.name} is not an active customer site.`, { site_id: site.id });
    }

    const clash = this.db.shifts.find(
      (shift) =>
        shift.site_id === site.id &&
        shift.status !== 'cancelled' &&
        parse(shift.starts_at) < endsAt &&
        parse(shift.ends_at) > startsAt,
    );
    if (clash) {
      throw new ApiError(409, 'SITE_DOUBLE_BOOKED',
        `${site.name} already has a visit booked in that time window.`,
        { site_id: site.id, existing_shift_id: clash.id });
    }

    let findings: Finding[] = [];
    let softCodes: string[] = [];
    if (input.user_id != null) {
      findings = evaluateConflicts(this.db, input.user_id, startsAt, endsAt, site.id, null);
      this.assertAssignable(findings, input.override_skill === true, input.override_hours === true, input.user_id, null);
      softCodes = withSeverity(findings, 'soft').map((item) => item.code);
    }

    // Reuse the site's usual checklist, like the PHP side does.
    const template = [...site.task_template];

    const shift: DbShift = {
      id: this.nextId(),
      site_id: site.id,
      assigned_user_id: input.user_id ?? null,
      starts_at: fmt(startsAt),
      ends_at: fmt(endsAt),
      status: input.user_id == null ? 'unassigned' : 'assigned',
      instructions: input.instructions ?? null,
      needs_attention: input.user_id == null,
      skill_override: softCodes.includes('SKILL_MISMATCH'),
      hours_override: softCodes.includes('MAX_HOURS_EXCEEDED'),
      checked_in_at: null,
      checked_out_at: null,
      completion_note: null,
      cancel_reason: null,
      version: 1,
      tasks: template.map((label) => ({ id: this.nextId(), label, is_done: false, done_at: null })),
    };

    this.db.shifts.push(shift);

    this.audit('shift', shift.id, 'shift.created',
      `New visit at ${site.name} on ${windowLabel(startsAt, endsAt)}${input.user_id == null ? ' (left open)' : ''}`,
      actor, { site_id: site.id, user_id: input.user_id ?? null, overrides: softCodes });

    this.persist();
    return settle({ shift: this.hydrate(shift), warnings: withSeverity(findings, 'info') });
  }

  async rescheduleShift(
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
    const actor = this.supervisor();
    const shift = this.requireShift(id);
    this.assertVersion(shift, input.version);

    const startsAt = parse(input.starts_at);
    const endsAt = parse(input.ends_at);
    this.assertWindow(startsAt, endsAt);

    if (shift.status !== 'unassigned' && shift.status !== 'assigned') {
      throw new ApiError(409, 'SHIFT_NOT_EDITABLE',
        `A shift that is ${STATUS_LABELS[shift.status]} cannot be moved.`, { status: shift.status });
    }

    let findings: Finding[] = [];
    if (shift.assigned_user_id !== null) {
      findings = evaluateConflicts(this.db, shift.assigned_user_id, startsAt, endsAt, shift.site_id, shift.id);
      this.assertAssignable(
        findings,
        input.override_skill === true,
        input.override_hours === true,
        shift.assigned_user_id,
        shift.id,
        'The cleaner already on this shift does not fit the new time.',
      );
    }

    const previous = windowLabel(parse(shift.starts_at), parse(shift.ends_at));
    shift.starts_at = fmt(startsAt);
    shift.ends_at = fmt(endsAt);
    if (input.instructions !== undefined) shift.instructions = input.instructions;
    shift.version += 1;

    this.audit('shift', id, 'shift.rescheduled',
      `Moved from ${previous} to ${windowLabel(startsAt, endsAt)}`, actor,
      { from: previous, to: fmt(startsAt) });

    this.persist();
    return settle({ shift: this.hydrate(shift), warnings: withSeverity(findings, 'info') });
  }

  // -----------------------------------------------------------------
  // field work
  // -----------------------------------------------------------------

  async checkIn(id: number, version: number): Promise<ShiftMutation> {
    const actor = this.actor();
    const shift = this.requireShift(id);
    this.assertOwnership(actor, shift, 'check in to');
    this.assertVersion(shift, version);

    if (shift.status === 'in_progress') {
      throw new ApiError(409, 'ALREADY_CHECKED_IN', 'You are already checked in to this shift.', {
        checked_in_at: shift.checked_in_at,
      });
    }
    if (shift.status !== 'assigned') {
      const message =
        shift.status === 'unassigned'
          ? 'This shift has no cleaner assigned yet, so it cannot be started.'
          : shift.status === 'completed'
            ? 'This shift is already completed.'
            : shift.status === 'cancelled'
              ? 'This shift was cancelled.'
              : 'This shift is recorded as missed. Ask your supervisor to reopen it.';
      throw new ApiError(409, 'NOT_CHECKABLE', message, { status: shift.status });
    }

    const startsAt = parse(shift.starts_at);
    const now = new Date();
    const minutesEarly = minutesBetween(now, startsAt);

    if (minutesEarly > RULES.CHECKIN_EARLY_GRACE_MINUTES) {
      const earliest = addMinutes(startsAt, -RULES.CHECKIN_EARLY_GRACE_MINUTES);
      throw new ApiError(
        409,
        'TOO_EARLY',
        `This shift starts in ${minutesEarly} minutes. You can check in from ` +
          `${String(earliest.getHours()).padStart(2, '0')}:${String(earliest.getMinutes()).padStart(2, '0')}.`,
        { starts_at: shift.starts_at, minutes_early: minutesEarly, earliest_checkin: fmt(earliest) },
      );
    }

    shift.status = 'in_progress';
    shift.checked_in_at = fmt(now);
    shift.version += 1;

    const lateMinutes = Math.max(0, -minutesEarly);
    const siteName = this.siteName(shift.site_id) ?? '?';

    this.audit('shift', id, 'shift.checked_in',
      `Checked in at ${siteName}${lateMinutes > RULES.CHECKIN_LATE_THRESHOLD_MINUTES ? ` (${lateMinutes} min late)` : ''}`,
      actor, { late_minutes: lateMinutes });

    const warnings: Finding[] = [];
    if (lateMinutes > RULES.CHECKIN_LATE_THRESHOLD_MINUTES) {
      warnings.push({
        code: 'LATE_CHECKIN',
        severity: 'info',
        message: `Checked in ${lateMinutes} minutes after the planned start.`,
        data: { late_minutes: lateMinutes },
      });
      this.notify(null, 'Planning desk', 'push', 'Late start',
        `${actor.full_name} checked in ${lateMinutes} min late at ${siteName}.`, id);
    }

    this.persist();
    return settle({ shift: this.hydrate(shift), warnings });
  }

  async checkOut(id: number, version: number, note?: string): Promise<ShiftMutation> {
    const actor = this.actor();
    const shift = this.requireShift(id);
    this.assertOwnership(actor, shift, 'check out of');
    this.assertVersion(shift, version);

    if (shift.status === 'completed') {
      throw new ApiError(409, 'ALREADY_COMPLETED', 'This shift is already checked out.', { status: shift.status });
    }
    if (shift.status !== 'in_progress') {
      throw new ApiError(409, 'NOT_IN_PROGRESS', 'You have to check in before you can check out.', {
        status: shift.status,
      });
    }

    const outstanding = shift.tasks.filter((task) => !task.is_done);
    const trimmedNote = (note ?? '').trim();

    if (outstanding.length > 0 && trimmedNote === '') {
      throw new ApiError(
        422,
        'TASKS_INCOMPLETE',
        `${outstanding.length} task${outstanding.length === 1 ? ' is' : 's are'} still open. ` +
          'Tick them off, or write a short note explaining what was left undone.',
        {
          outstanding: outstanding.map((task) => ({ id: task.id, label: task.label })),
          requires: ['note'],
        },
      );
    }

    shift.status = 'completed';
    shift.checked_out_at = fmt(new Date());
    if (trimmedNote !== '') shift.completion_note = trimmedNote;
    shift.needs_attention = outstanding.length > 0;
    shift.version += 1;

    const siteName = this.siteName(shift.site_id) ?? '?';

    this.audit('shift', id, 'shift.completed',
      `Completed at ${siteName}${outstanding.length > 0 ? ` with ${outstanding.length} task(s) left open` : ''}`,
      actor, { outstanding_tasks: outstanding.map((task) => task.label), note: trimmedNote || null });

    const warnings: Finding[] = [];
    if (outstanding.length > 0) {
      warnings.push({
        code: 'COMPLETED_WITH_OPEN_TASKS',
        severity: 'info',
        message: `Flagged for the planner: ${outstanding.map((task) => task.label).join(', ')} left undone.`,
        data: {},
      });
      this.notify(null, 'Planning desk', 'push', 'Shift finished with open tasks',
        `${actor.full_name} finished at ${siteName} but left ${outstanding.length} task(s): ` +
          `${outstanding.map((task) => task.label).join(', ')}. Note: ${trimmedNote || '-'}`, id);
    }

    this.persist();
    return settle({ shift: this.hydrate(shift), warnings });
  }

  async setTaskDone(shiftId: number, taskId: number, isDone: boolean): Promise<Shift> {
    const actor = this.actor();
    const shift = this.requireShift(shiftId);
    this.assertOwnership(actor, shift, 'update the checklist of');

    if (shift.status !== 'in_progress' && shift.status !== 'assigned') {
      throw new ApiError(
        409,
        'TASKS_LOCKED',
        shift.status === 'completed'
          ? 'This shift is checked out, so the checklist is locked.'
          : `The checklist cannot be edited while the shift is ${shift.status}.`,
        { status: shift.status },
      );
    }

    const task = shift.tasks.find((candidate) => candidate.id === taskId);
    if (!task) {
      throw new ApiError(404, 'NOT_FOUND', `Task #${taskId} is not part of shift #${shiftId}.`);
    }

    task.is_done = isDone;
    task.done_at = isDone ? fmt(new Date()) : null;

    this.persist();
    return settle(this.hydrate(shift));
  }

  // -----------------------------------------------------------------
  // absences - the main workflow
  // -----------------------------------------------------------------

  async listAbsences(status = 'active'): Promise<Absence[]> {
    const actor = this.actor();
    const now = new Date();

    return settle(
      this.db.absences
        .filter((absence) => (status === 'all' ? true : absence.status === status))
        .filter((absence) => actor.role === 'supervisor' || absence.user_id === actor.id)
        .sort((a, b) => b.starts_at.localeCompare(a.starts_at))
        .map((absence) => this.hydrateAbsence(absence, now)),
    );
  }

  async reportAbsence(input: {
    user_id: number;
    reason: AbsenceReason;
    starts_at: string;
    ends_at: string;
    note?: string | null;
  }): Promise<AbsenceImpactReport> {
    const actor = this.actor();

    if (actor.role !== 'supervisor' && actor.id !== input.user_id) {
      throw new ApiError(403, 'FORBIDDEN', 'You can only report an absence for yourself.');
    }
    if (!['sick', 'vacation', 'training', 'other'].includes(input.reason)) {
      throw new ApiError(422, 'VALIDATION_FAILED', 'Some fields need fixing: reason.', {
        fields: { reason: 'Must be one of: sick, vacation, training, other.' },
      });
    }

    const startsAt = parse(input.starts_at);
    const endsAt = parse(input.ends_at);
    const fields: Record<string, string> = {};

    if (Number.isNaN(startsAt.getTime())) fields.starts_at = 'Must be a date and time.';
    if (Number.isNaN(endsAt.getTime())) fields.ends_at = 'Must be a date and time.';
    if (!Number.isNaN(startsAt.getTime()) && !Number.isNaN(endsAt.getTime())) {
      if (endsAt <= startsAt) {
        fields.ends_at = 'The absence must end after it starts.';
      } else if ((endsAt.getTime() - startsAt.getTime()) / 86_400_000 > RULES.MAX_ABSENCE_DAYS) {
        fields.ends_at = `An absence longer than ${RULES.MAX_ABSENCE_DAYS} days has to be entered as a leave of absence, not here.`;
      }
      const yearAgo = addDays(new Date(), -365);
      const yearAhead = addDays(new Date(), 365);
      if (startsAt < yearAgo) fields.starts_at = 'That start date is more than a year in the past - please check it.';
      if (startsAt > yearAhead) fields.starts_at = 'That start date is more than a year away - please check it.';
    }
    if (Object.keys(fields).length > 0) {
      throw new ApiError(422, 'VALIDATION_FAILED', `Some fields need fixing: ${Object.keys(fields).join(', ')}.`, { fields });
    }

    const user = this.db.users.find((candidate) => candidate.id === input.user_id);
    if (!user) {
      throw new ApiError(422, 'UNKNOWN_USER', `User #${input.user_id} does not exist.`, { user_id: input.user_id });
    }
    if (!user.is_active) {
      throw new ApiError(422, 'USER_INACTIVE', `${user.full_name} is not an active employee.`, { user_id: user.id });
    }

    const existing = this.db.absences.find(
      (absence) =>
        absence.user_id === user.id &&
        absence.status === 'active' &&
        parse(absence.starts_at) < endsAt &&
        parse(absence.ends_at) > startsAt,
    );
    if (existing) {
      const short = (stamp: string): string => {
        const date = parse(stamp);
        return `${date.getDate()}.${date.getMonth() + 1}. ${stamp.slice(11, 16)}`;
      };
      throw new ApiError(
        409,
        'ABSENCE_OVERLAP',
        `${user.full_name} already has a ${existing.reason} absence recorded from ` +
          `${short(existing.starts_at)} to ${short(existing.ends_at)}.`,
        { existing_absence: existing, user_id: user.id },
      );
    }

    const absence = {
      id: this.nextId(),
      user_id: user.id,
      reason: input.reason,
      starts_at: fmt(startsAt),
      ends_at: fmt(endsAt),
      status: 'active' as const,
      note: input.note ?? null,
      created_by: actor.id,
      created_at: fmt(new Date()),
    };
    this.db.absences.push(absence);

    const now = new Date();
    const released: ReleasedShift[] = [];
    const skipped: SkippedShift[] = [];

    const collisions = this.db.shifts
      .filter(
        (shift) =>
          shift.assigned_user_id === user.id &&
          parse(shift.starts_at) < endsAt &&
          parse(shift.ends_at) > startsAt,
      )
      .sort((a, b) => a.starts_at.localeCompare(b.starts_at));

    for (const shift of collisions) {
      if (['completed', 'cancelled', 'missed'].includes(shift.status)) {
        skipped.push({
          shift: this.hydrate(shift),
          reason:
            shift.status === 'completed'
              ? 'Already completed - left as the record of work done.'
              : shift.status === 'cancelled'
                ? 'Already cancelled.'
                : 'Already recorded as missed.',
        });
        continue;
      }
      if (parse(shift.ends_at).getTime() <= now.getTime()) {
        skipped.push({
          shift: this.hydrate(shift),
          reason: 'Already in the past - nothing left to re-staff.',
        });
        continue;
      }

      const wasInProgress = shift.status === 'in_progress';
      if (wasInProgress) {
        shift.completion_note = `${shift.completion_note ?? ''} [Interrupted: cleaner reported ${input.reason}]`.trim();
      }

      shift.assigned_user_id = null;
      shift.status = 'unassigned';
      shift.needs_attention = true;
      shift.skill_override = false;
      shift.hours_override = false;
      shift.checked_in_at = null;
      shift.version += 1;

      const siteName = this.siteName(shift.site_id) ?? '?';
      const label = windowLabel(parse(shift.starts_at), parse(shift.ends_at));

      this.audit('shift', shift.id, 'shift.released_by_absence',
        `${user.full_name} released from ${siteName} (${label}) - ${input.reason} absence`,
        actor, { absence_id: absence.id, previous_user_id: user.id, was_in_progress: wasInProgress });

      const buckets = findSubstitutes(this.db, shift);
      released.push({
        shift: this.hydrate(shift),
        was_in_progress: wasInProgress,
        available_count: buckets.available.length,
        override_count: buckets.needs_override.length,
        top_candidates: buckets.available.slice(0, 3),
        fallback_candidates: buckets.available.length === 0 ? buckets.needs_override.slice(0, 3) : [],
      });

      this.notify(null, 'Planning desk', 'push', 'Shift needs cover',
        `${siteName} (${label}) lost its cleaner because ${user.full_name} reported ${input.reason}. ` +
          (buckets.available.length > 0
            ? `${buckets.available.length} cleaner(s) are free.`
            : 'No free cleaner found - needs a decision.'),
        shift.id);
    }

    this.audit('absence', absence.id, 'absence.reported',
      `${input.reason.charAt(0).toUpperCase()}${input.reason.slice(1)} absence for ${user.full_name}, ` +
        `${absence.starts_at.slice(5, 16)} to ${absence.ends_at.slice(5, 16)}: ` +
        `${released.length} shift(s) released, ${skipped.length} left untouched`,
      actor,
      {
        user_id: user.id,
        released_ids: released.map((entry) => entry.shift.id),
        skipped_ids: skipped.map((entry) => entry.shift.id),
      });

    this.notify(user.id, user.full_name, 'sms', 'Absence recorded',
      `Your ${input.reason} absence is recorded. ${released.length} of your shifts are being re-staffed. Get well soon.`);

    this.persist();

    return settle({
      absence: this.hydrateAbsence(absence, now),
      released,
      skipped,
      summary: {
        released_count: released.length,
        skipped_count: skipped.length,
        uncoverable_count: released.filter((entry) => entry.available_count === 0 && entry.override_count === 0).length,
        hours_at_risk: Number(released.reduce((total, entry) => total + entry.shift.duration_hours, 0).toFixed(2)),
      },
    });
  }

  async cancelAbsence(id: number): Promise<{ absence: Absence; still_unstaffed: Shift[] }> {
    const actor = this.actor();
    const absence = this.db.absences.find((candidate) => candidate.id === id);
    if (!absence) {
      throw new ApiError(404, 'NOT_FOUND', `Absence #${id} does not exist.`);
    }
    if (actor.role !== 'supervisor' && actor.id !== absence.user_id) {
      throw new ApiError(403, 'FORBIDDEN', 'You can only cancel your own absence.');
    }
    if (absence.status === 'cancelled') {
      throw new ApiError(409, 'ALREADY_CANCELLED', 'This absence is already cancelled.');
    }

    absence.status = 'cancelled';

    const releasedIds = new Set(
      this.db.audit
        .filter((entry) => entry.action === 'shift.released_by_absence' && entry.payload?.absence_id === id)
        .map((entry) => entry.entity_id),
    );

    const stillUnstaffed = this.db.shifts
      .filter((shift) => releasedIds.has(shift.id) && shift.status === 'unassigned')
      .sort((a, b) => a.starts_at.localeCompare(b.starts_at))
      .map((shift) => this.hydrate(shift));

    const user = this.db.users.find((candidate) => candidate.id === absence.user_id);
    this.audit('absence', id, 'absence.cancelled',
      `Absence for ${user?.full_name ?? '?'} cancelled`, actor,
      { still_unstaffed_shift_ids: stillUnstaffed.map((shift) => shift.id) });

    this.persist();
    return settle({ absence: this.hydrateAbsence(absence, new Date()), still_unstaffed: stillUnstaffed });
  }

  // -----------------------------------------------------------------
  // reporting
  // -----------------------------------------------------------------

  async activity(limit = 80): Promise<{ audit: AuditEntry[]; notifications: OutboxMessage[] }> {
    this.supervisor();
    return settle({
      audit: [...this.db.audit].sort((a, b) => b.id - a.id).slice(0, limit),
      notifications: [...this.db.outbox].sort((a, b) => b.id - a.id).slice(0, limit),
    });
  }

  async coverage(from: string, to: string): Promise<Coverage> {
    this.supervisor();

    const rangeFrom = parse(from);
    const rangeTo = parse(to);
    if (rangeTo <= rangeFrom) {
      throw new ApiError(422, 'VALIDATION_FAILED', 'Some fields need fixing: to.', {
        fields: { to: 'The end of the range must be after the start.' },
      });
    }

    const inRange = this.db.shifts.filter((shift) => {
      const startsAt = parse(shift.starts_at);
      return startsAt >= rangeFrom && startsAt < rangeTo;
    });

    const byStatus: Record<ShiftStatus, number> = {
      unassigned: 0, assigned: 0, in_progress: 0, completed: 0, missed: 0, cancelled: 0,
    };
    let totalMinutes = 0;
    for (const shift of inRange) {
      byStatus[shift.status] += 1;
      if (shift.status !== 'cancelled') {
        totalMinutes += minutesBetween(parse(shift.starts_at), parse(shift.ends_at));
      }
    }

    const plannable = inRange.length - byStatus.cancelled;
    const staffed = byStatus.assigned + byStatus.in_progress + byStatus.completed;
    const now = new Date();

    const workload = this.db.users
      .filter((user) => user.role === 'cleaner' && user.is_active)
      .map((user) => {
        const own = inRange.filter(
          (shift) =>
            shift.assigned_user_id === user.id &&
            ['assigned', 'in_progress', 'completed'].includes(shift.status),
        );
        const minutes = own.reduce(
          (total, shift) => total + minutesBetween(parse(shift.starts_at), parse(shift.ends_at)),
          0,
        );
        const hours = Number((minutes / 60).toFixed(2));
        const limit = Number(user.weekly_max_hours.toFixed(2));
        return {
          user_id: user.id,
          full_name: user.full_name,
          hours,
          limit_hours: limit,
          shift_count: own.length,
          utilisation: limit > 0 ? Number((hours / limit).toFixed(3)) : null,
          over_limit: limit > 0 && hours > limit,
        };
      })
      .sort((a, b) => b.hours - a.hours || a.full_name.localeCompare(b.full_name));

    return settle({
      range: { from: fmtDate(rangeFrom), to: fmtDate(rangeTo) },
      shifts_by_status: byStatus,
      totals: {
        shifts: inRange.length,
        plannable,
        staffed,
        planned_hours: Number((totalMinutes / 60).toFixed(2)),
        coverage_rate: plannable > 0 ? Number((staffed / plannable).toFixed(3)) : null,
        needs_attention: inRange.filter((shift) => shift.needs_attention).length,
        open_future: inRange.filter(
          (shift) => shift.status === 'unassigned' && parse(shift.ends_at) > now,
        ).length,
        overdue: inRange.filter(
          (shift) => ['unassigned', 'assigned'].includes(shift.status) && parse(shift.ends_at) < now,
        ).length,
      },
      workload,
      absences_in_range: this.db.absences
        .filter(
          (absence) =>
            absence.status === 'active' &&
            parse(absence.starts_at) < rangeTo &&
            parse(absence.ends_at) > rangeFrom,
        )
        .map((absence) => ({
          id: absence.id,
          user_id: absence.user_id,
          full_name: this.db.users.find((user) => user.id === absence.user_id)?.full_name ?? '?',
          reason: absence.reason,
          starts_at: absence.starts_at,
          ends_at: absence.ends_at,
        })),
    });
  }

  async resetDemo(): Promise<unknown> {
    this.supervisor();
    const previousEmail = this.db.users.find((user) => user.id === this.currentUserId)?.email;

    this.db = buildDemoDb();
    this.persist();

    // Keep the tester signed in as the same person across a reset.
    const same = this.db.users.find((user) => user.email === previousEmail);
    this.setToken(same ? String(same.id) : null);

    return settle({
      reset: true,
      summary: { showcase_date: fmtDate(showcaseDay()), password: DEMO_PASSWORD },
      accounts: DEMO_ACCOUNTS,
    });
  }

  // -----------------------------------------------------------------
  // shared guards and hydration
  // -----------------------------------------------------------------

  private requireShift(id: number): DbShift {
    const shift = this.db.shifts.find((candidate) => candidate.id === id);
    if (!shift) {
      throw new ApiError(404, 'NOT_FOUND', `Shift #${id} does not exist.`);
    }
    return shift;
  }

  private assertVersion(shift: DbShift, expected: number | null | undefined): void {
    if (expected == null) return;
    if (shift.version !== expected) {
      throw new ApiError(
        409,
        'VERSION_CONFLICT',
        'Someone else changed this shift while you were looking at it. Review the current state and try again.',
        {
          shift_id: shift.id,
          your_version: expected,
          current_version: shift.version,
          current_shift: this.hydrate(shift),
        },
      );
    }
  }

  private assertOwnership(actor: DbUser, shift: DbShift, verb: string): void {
    if (actor.role === 'supervisor') return;
    if (shift.assigned_user_id !== actor.id) {
      throw new ApiError(403, 'FORBIDDEN', `This is not your shift, so you cannot ${verb} it.`);
    }
  }

  private assertWindow(startsAt: Date, endsAt: Date): void {
    const fields: Record<string, string> = {};
    if (endsAt <= startsAt) {
      fields.ends_at = 'The end time must be after the start time.';
    } else {
      const minutes = minutesBetween(startsAt, endsAt);
      if (minutes < MIN_SHIFT_MINUTES) {
        fields.ends_at = `A visit must be at least ${MIN_SHIFT_MINUTES} minutes long.`;
      } else if (minutes > MAX_SHIFT_MINUTES) {
        fields.ends_at = `A single visit cannot be longer than ${MAX_SHIFT_MINUTES / 60} hours.`;
      }
    }
    if (Object.keys(fields).length > 0) {
      throw new ApiError(422, 'VALIDATION_FAILED', `Some fields need fixing: ${Object.keys(fields).join(', ')}.`, { fields });
    }
  }

  private assertAssignable(
    findings: Finding[],
    overrideSkill: boolean,
    overrideHours: boolean,
    userId: number,
    shiftId: number | null,
    prefix?: string,
  ): void {
    const hard = withSeverity(findings, 'hard');
    if (hard.length > 0) {
      const primary = hard[0]!;
      throw new ApiError(
        409,
        primary.code,
        `${prefix ? `${prefix} ` : ''}${primary.message}`,
        { user_id: userId, shift_id: shiftId, conflicts: hard },
      );
    }

    const unacknowledged = withSeverity(findings, 'soft').filter((item) => {
      if (item.code === 'SKILL_MISMATCH') return !overrideSkill;
      if (item.code === 'MAX_HOURS_EXCEEDED') return !overrideHours;
      return true;
    });

    if (unacknowledged.length > 0) {
      throw new ApiError(
        422,
        'OVERRIDE_REQUIRED',
        `${prefix ? `${prefix} ` : ''}This assignment breaks a rule: ` +
          unacknowledged.map((item) => item.message).join(' '),
        {
          user_id: userId,
          shift_id: shiftId,
          conflicts: unacknowledged,
          requires: [...new Set(unacknowledged.map((item) => OVERRIDE_FOR_CODE[item.code] ?? 'override_other'))],
        },
      );
    }
  }

  private siteName(siteId: number): string | null {
    return this.db.sites.find((site) => site.id === siteId)?.name ?? null;
  }

  private hydrate(shift: DbShift): Shift {
    const site = this.db.sites.find((candidate) => candidate.id === shift.site_id);
    const assignee = this.db.users.find((candidate) => candidate.id === shift.assigned_user_id);
    const skillName = new Map(this.db.skills.map((skill) => [skill.code, skill.name]));

    const startsAt = parse(shift.starts_at);
    const endsAt = parse(shift.ends_at);
    const now = new Date();

    const lateMinutes =
      shift.checked_in_at === null ? null : minutesBetween(startsAt, parse(shift.checked_in_at));

    return {
      id: shift.id,
      starts_at: shift.starts_at,
      ends_at: shift.ends_at,
      duration_hours: Number((minutesBetween(startsAt, endsAt) / 60).toFixed(2)),
      status: shift.status,
      instructions: shift.instructions,
      needs_attention: shift.needs_attention,
      skill_override: shift.skill_override,
      hours_override: shift.hours_override,
      checked_in_at: shift.checked_in_at,
      checked_out_at: shift.checked_out_at,
      completion_note: shift.completion_note,
      cancel_reason: shift.cancel_reason,
      version: shift.version,
      site: {
        id: site?.id ?? shift.site_id,
        name: site?.name ?? 'Unknown site',
        address: site?.address ?? '',
        city: site?.city ?? '',
        travel_zone: site?.travel_zone ?? 'central',
        access_info: site?.access_info ?? null,
        contact_name: site?.contact_name ?? null,
        contact_phone: site?.contact_phone ?? null,
        required_skills: (site?.required_skills ?? [])
          .map((code) => ({ code, name: skillName.get(code) ?? code }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      },
      assignee: assignee ? { id: assignee.id, full_name: assignee.full_name, phone: assignee.phone } : null,
      tasks: shift.tasks.map((task) => ({ ...task })),
      task_summary: {
        done: shift.tasks.filter((task) => task.is_done).length,
        total: shift.tasks.length,
      },
      timing: {
        is_overdue: endsAt < now && ['unassigned', 'assigned'].includes(shift.status),
        is_starting_soon:
          shift.status === 'assigned' &&
          startsAt > now &&
          startsAt.getTime() - now.getTime() <= 3_600_000,
        late_minutes: lateMinutes,
        was_late: lateMinutes !== null && lateMinutes > RULES.CHECKIN_LATE_THRESHOLD_MINUTES,
      },
    };
  }

  private hydrateAbsence(
    absence: { id: number; user_id: number; reason: AbsenceReason; starts_at: string; ends_at: string; status: 'active' | 'cancelled'; note: string | null; created_by: number | null; created_at: string },
    now: Date,
  ): Absence {
    return {
      id: absence.id,
      user_id: absence.user_id,
      user_name: this.db.users.find((user) => user.id === absence.user_id)?.full_name ?? '?',
      reason: absence.reason,
      starts_at: absence.starts_at,
      ends_at: absence.ends_at,
      status: absence.status,
      note: absence.note,
      created_by: absence.created_by,
      created_by_name: this.db.users.find((user) => user.id === absence.created_by)?.full_name ?? null,
      created_at: absence.created_at,
      is_current:
        absence.status === 'active' &&
        parse(absence.starts_at) <= now &&
        parse(absence.ends_at) > now,
    };
  }

  private audit(
    entityType: string,
    entityId: number | null,
    action: string,
    summary: string,
    actor: DbUser | null,
    payload: Record<string, unknown> = {},
  ): void {
    this.db.audit.push({
      id: this.nextId(),
      entity_type: entityType,
      entity_id: entityId,
      action,
      actor_user_id: actor?.id ?? null,
      actor_label: actor?.full_name ?? 'system',
      summary: summary.slice(0, 400),
      payload: Object.keys(payload).length === 0 ? null : payload,
      created_at: fmt(new Date()),
    });
  }

  private notify(
    recipientUserId: number | null,
    recipientLabel: string,
    channel: 'sms' | 'email' | 'push',
    subject: string,
    body: string,
    shiftId: number | null = null,
  ): void {
    this.db.outbox.push({
      id: this.nextId(),
      recipient_user_id: recipientUserId,
      recipient_label: recipientLabel.slice(0, 160),
      channel,
      subject: subject.slice(0, 160),
      body: body.slice(0, 1000),
      shift_id: shiftId,
      created_at: fmt(new Date()),
    });
  }
}

/** Exposed so the planner header can highlight the engineered test day. */
export const demoShowcaseDay = (): string => fmtDate(showcaseDay());
export const demoStartOfDay = startOfDay;
export const demoCandidateLabel = (candidate: Candidate): string =>
  `${candidate.full_name} (${candidate.score})`;
