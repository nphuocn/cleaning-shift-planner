/**
 * Display helpers. All API datetimes are local "YYYY-MM-DD HH:MM:SS" strings,
 * so they are parsed explicitly rather than handed to `new Date(string)`,
 * which would treat some of them as UTC.
 */

import type { ShiftStatus } from '../api';

const pad = (n: number): string => String(n).padStart(2, '0');

export function parseStamp(value: string | null | undefined): Date | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (match) {
    return new Date(
      Number(match[1]), Number(match[2]) - 1, Number(match[3]),
      Number(match[4]), Number(match[5]), Number(match[6] ?? '0'),
    );
  }
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (dateOnly) {
    return new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]));
  }
  return null;
}

export function toDateKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The form an <input type="datetime-local"> expects. */
export function toInputvalue(date: Date): string {
  return `${toDateKey(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function timeRange(startsAt: string, endsAt: string): string {
  return `${startsAt.slice(11, 16)}–${endsAt.slice(11, 16)}`;
}

export function timeOf(stamp: string | null | undefined): string {
  return stamp ? stamp.slice(11, 16) : '';
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function weekdayShort(date: Date): string {
  return WEEKDAYS[date.getDay()] ?? '';
}

export function weekdayLong(date: Date): string {
  return WEEKDAYS_LONG[date.getDay()] ?? '';
}

export function dayMonth(date: Date): string {
  return `${date.getDate()}.${date.getMonth() + 1}.`;
}

export function fullDate(date: Date): string {
  return `${weekdayLong(date)} ${date.getDate()}.${date.getMonth() + 1}.${date.getFullYear()}`;
}

export function stampLabel(stamp: string | null | undefined): string {
  const date = parseStamp(stamp);
  if (!date) return '-';
  return `${weekdayShort(date)} ${dayMonth(date)} ${timeOf(stamp)}`;
}

export function relativeTime(stamp: string | null | undefined): string {
  const date = parseStamp(stamp);
  if (!date) return '';
  const seconds = Math.round((Date.now() - date.getTime()) / 1000);
  if (Math.abs(seconds) < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (Math.abs(minutes) < 60) return minutes > 0 ? `${minutes} min ago` : `in ${-minutes} min`;
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return hours > 0 ? `${hours} h ago` : `in ${-hours} h`;
  const days = Math.round(hours / 24);
  if (Math.abs(days) < 7) return days > 0 ? `${days} d ago` : `in ${-days} d`;
  return stampLabel(stamp);
}

export function hours(value: number): string {
  return Number.isInteger(value) ? `${value} h` : `${value.toFixed(1)} h`;
}

export function percent(value: number | null): string {
  return value === null ? '-' : `${Math.round(value * 100)}%`;
}

export const STATUS_LABEL: Record<ShiftStatus, string> = {
  unassigned: 'Needs cleaner',
  assigned: 'Staffed',
  in_progress: 'In progress',
  completed: 'Completed',
  missed: 'Missed',
  cancelled: 'Cancelled',
};

/** Human wording for the machine-readable error codes the API returns. */
export const ERROR_TITLE: Record<string, string> = {
  ON_ABSENCE: 'That person is away',
  DOUBLE_BOOKED: 'Already booked elsewhere',
  USER_INACTIVE: 'Not an active employee',
  USER_NOT_FOUND: 'Unknown person',
  SKILL_MISMATCH: 'Missing training',
  MAX_HOURS_EXCEEDED: 'Over contract hours',
  OVERRIDE_REQUIRED: 'This breaks a rule',
  VERSION_CONFLICT: 'Someone else changed this',
  SHIFT_NOT_EDITABLE: 'This shift is locked',
  SHIFT_IN_PROGRESS: 'Cleaner already started',
  ALREADY_ASSIGNED: 'No change needed',
  ALREADY_UNASSIGNED: 'Nobody is on this shift',
  ALREADY_CANCELLED: 'Already cancelled',
  ALREADY_COMPLETED: 'Already finished',
  ALREADY_CHECKED_IN: 'Already checked in',
  NOT_CHECKABLE: 'Cannot start this shift',
  NOT_IN_PROGRESS: 'Not started yet',
  TOO_EARLY: 'Too early to check in',
  TASKS_INCOMPLETE: 'Checklist not finished',
  TASKS_LOCKED: 'Checklist locked',
  ABSENCE_OVERLAP: 'Already recorded',
  SITE_DOUBLE_BOOKED: 'Site already booked',
  UNKNOWN_SITE: 'Unknown site',
  SITE_INACTIVE: 'Site not active',
  VALIDATION_FAILED: 'Check the highlighted fields',
  INVALID_CREDENTIALS: 'Sign-in failed',
  UNAUTHENTICATED: 'Session expired',
  FORBIDDEN: 'Not allowed',
  NOT_FOUND: 'Not found',
  NETWORK_ERROR: 'Cannot reach the API',
  DATABASE_UNAVAILABLE: 'Database unavailable',
  METHOD_NOT_ALLOWED: 'Unsupported request',
  BAD_REQUEST: 'Malformed request',
  INTERNAL_ERROR: 'Server error',
};

export function errorTitle(code: string): string {
  return ERROR_TITLE[code] ?? code.replaceAll('_', ' ').toLowerCase();
}

/** Readable label for an audit action key. */
export function actionLabel(action: string): string {
  const map: Record<string, string> = {
    'shift.created': 'Visit created',
    'shift.assigned': 'Cleaner assigned',
    'shift.reassigned': 'Cleaner swapped',
    'shift.unassigned': 'Cleaner removed',
    'shift.released_by_absence': 'Released by absence',
    'shift.cancelled': 'Visit cancelled',
    'shift.rescheduled': 'Visit moved',
    'shift.checked_in': 'Checked in',
    'shift.completed': 'Completed',
    'absence.reported': 'Absence reported',
    'absence.cancelled': 'Absence cancelled',
    'demo.seeded': 'Demo data generated',
  };
  return map[action] ?? action;
}

export function overrideLabel(flag: string): string {
  const map: Record<string, string> = {
    override_skill: 'Accept missing training',
    override_hours: 'Accept going over contract hours',
    override_other: 'Accept the rule break',
  };
  return map[flag] ?? flag;
}
