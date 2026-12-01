/**
 * Port of backend/src/Service/ConflictChecker.php and SubstituteFinder.php.
 *
 * Same rule codes, same severities, same scoring, so the hosted demo refuses
 * and ranks exactly what the PHP API would.
 */

import type { Candidate, CandidateBuckets, Finding } from '../types';
import { type Db, type DbShift, addDays, isoWeekday, mondayOf, parse, startOfDay } from './data';

export const RULES = {
  TRAVEL_BUFFER_SAME_ZONE: 20,
  TRAVEL_BUFFER_CROSS_ZONE: 45,
  BUSY_DAY_SHIFT_COUNT: 3,
  CHECKIN_EARLY_GRACE_MINUTES: 30,
  CHECKIN_LATE_THRESHOLD_MINUTES: 10,
  MAX_ABSENCE_DAYS: 60,
} as const;

export const OVERRIDE_FOR_CODE: Record<string, string> = {
  SKILL_MISMATCH: 'override_skill',
  MAX_HOURS_EXCEEDED: 'override_hours',
};

const FAMILIARITY_WINDOW_DAYS = 60;

const finding = (
  code: string,
  severity: Finding['severity'],
  message: string,
  data: Record<string, unknown> = {},
): Finding => ({ code, severity, message, data });

const overlaps = (aStart: Date, aEnd: Date, bStart: Date, bEnd: Date): boolean =>
  aStart.getTime() < bEnd.getTime() && aEnd.getTime() > bStart.getTime();

const timeOnly = (stamp: string): string => stamp.slice(11, 16);

const shortStamp = (stamp: string): string => {
  const date = parse(stamp);
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][date.getDay()];
  return `${weekday} ${date.getDate()}.${date.getMonth() + 1}. ${timeOnly(stamp)}`;
};

const hoursLabel = (minutes: number): string => {
  const value = minutes / 60;
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
};

const ordinalSuffix = (n: number): string => {
  if (n % 100 >= 11 && n % 100 <= 13) return 'th';
  return ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th';
};

const minutesBetween = (from: Date, to: Date): number => Math.round((to.getTime() - from.getTime()) / 60_000);

/** Every reason putting `userId` on this window at this site is a problem. */
export function evaluateConflicts(
  db: Db,
  userId: number,
  startsAt: Date,
  endsAt: Date,
  siteId: number,
  excludeShiftId: number | null,
): Finding[] {
  const findings: Finding[] = [];

  const user = db.users.find((candidate) => candidate.id === userId);
  if (!user) {
    return [finding('USER_NOT_FOUND', 'hard', 'That person does not exist.')];
  }
  if (!user.is_active) {
    findings.push(finding('USER_INACTIVE', 'hard', `${user.full_name} is no longer an active employee.`));
  }

  // --- hard: already off work -----------------------------------------
  const absence = db.absences
    .filter(
      (record) =>
        record.user_id === userId &&
        record.status === 'active' &&
        overlaps(parse(record.starts_at), parse(record.ends_at), startsAt, endsAt),
    )
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at))[0];

  if (absence) {
    findings.push(
      finding(
        'ON_ABSENCE',
        'hard',
        `${user.full_name} is marked ${absence.reason} from ${shortStamp(absence.starts_at)} to ${shortStamp(absence.ends_at)}.`,
        { absence_id: absence.id, reason: absence.reason },
      ),
    );
  }

  // --- hard: cannot be in two places at once ---------------------------
  const siteById = new Map(db.sites.map((site) => [site.id, site]));
  const clashes = db.shifts
    .filter(
      (shift) =>
        shift.assigned_user_id === userId &&
        (shift.status === 'assigned' || shift.status === 'in_progress') &&
        shift.id !== excludeShiftId &&
        overlaps(parse(shift.starts_at), parse(shift.ends_at), startsAt, endsAt),
    )
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at))
    .slice(0, 3);

  for (const clash of clashes) {
    findings.push(
      finding(
        'DOUBLE_BOOKED',
        'hard',
        `Already booked at ${siteById.get(clash.site_id)?.name ?? 'another site'}, ${timeOnly(clash.starts_at)}-${timeOnly(clash.ends_at)}.`,
        { shift_id: clash.id, site_name: siteById.get(clash.site_id)?.name ?? null },
      ),
    );
  }

  // --- soft: site requires competences the cleaner lacks ---------------
  const site = siteById.get(siteId);
  const skillNameByCode = new Map(db.skills.map((skill) => [skill.code, skill.name]));
  const missing = (site?.required_skills ?? [])
    .filter((code) => !user.skills.includes(code))
    .map((code) => ({ code, name: skillNameByCode.get(code) ?? code }))
    .sort((a, b) => a.name.localeCompare(b.name));

  if (missing.length > 0) {
    findings.push(
      finding(
        'SKILL_MISMATCH',
        'soft',
        `Missing required training: ${missing.map((skill) => skill.name).join(', ')}.`,
        { missing_skills: missing },
      ),
    );
  }

  // --- soft: weekly hour cap -------------------------------------------
  const weekStart = mondayOf(startsAt);
  const weekEnd = addDays(weekStart, 7);

  const bookedMinutes = db.shifts
    .filter(
      (shift) =>
        shift.assigned_user_id === userId &&
        shift.id !== excludeShiftId &&
        ['assigned', 'in_progress', 'completed'].includes(shift.status) &&
        parse(shift.starts_at) >= weekStart &&
        parse(shift.starts_at) < weekEnd,
    )
    .reduce((total, shift) => total + minutesBetween(parse(shift.starts_at), parse(shift.ends_at)), 0);

  const shiftMinutes = minutesBetween(startsAt, endsAt);
  const capMinutes = Math.round(user.weekly_max_hours * 60);
  const totalMinutes = bookedMinutes + shiftMinutes;

  if (capMinutes > 0 && totalMinutes > capMinutes) {
    findings.push(
      finding(
        'MAX_HOURS_EXCEEDED',
        'soft',
        `Week would reach ${hoursLabel(totalMinutes)} h, over the ${hoursLabel(capMinutes)} h contract limit.`,
        {
          booked_hours: Number((bookedMinutes / 60).toFixed(2)),
          shift_hours: Number((shiftMinutes / 60).toFixed(2)),
          total_hours: Number((totalMinutes / 60).toFixed(2)),
          limit_hours: Number((capMinutes / 60).toFixed(2)),
        },
      ),
    );
  }

  // --- info: travel time -----------------------------------------------
  const zone = site?.travel_zone ?? 'central';
  const sameDay = db.shifts.filter(
    (shift) =>
      shift.assigned_user_id === userId &&
      shift.id !== excludeShiftId &&
      ['assigned', 'in_progress', 'completed'].includes(shift.status) &&
      startOfDay(parse(shift.starts_at)).getTime() === startOfDay(startsAt).getTime(),
  );

  const before = sameDay
    .filter((shift) => parse(shift.ends_at).getTime() <= startsAt.getTime())
    .sort((a, b) => b.ends_at.localeCompare(a.ends_at))[0];

  if (before) {
    const gap = minutesBetween(parse(before.ends_at), startsAt);
    const beforeZone = siteById.get(before.site_id)?.travel_zone ?? 'central';
    const needed = beforeZone === zone ? RULES.TRAVEL_BUFFER_SAME_ZONE : RULES.TRAVEL_BUFFER_CROSS_ZONE;
    if (gap < needed) {
      findings.push(
        finding(
          'TIGHT_TRAVEL',
          'info',
          `Only ${Math.max(gap, 0)} min after ${siteById.get(before.site_id)?.name ?? 'the previous job'} (needs about ${needed} min).`,
          { gap_minutes: gap, needed_minutes: needed, direction: 'before' },
        ),
      );
    }
  }

  const after = sameDay
    .filter((shift) => parse(shift.starts_at).getTime() >= endsAt.getTime())
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at))[0];

  if (after) {
    const gap = minutesBetween(endsAt, parse(after.starts_at));
    const afterZone = siteById.get(after.site_id)?.travel_zone ?? 'central';
    const needed = afterZone === zone ? RULES.TRAVEL_BUFFER_SAME_ZONE : RULES.TRAVEL_BUFFER_CROSS_ZONE;
    if (gap < needed) {
      findings.push(
        finding(
          'TIGHT_TRAVEL',
          'info',
          `Only ${Math.max(gap, 0)} min before ${siteById.get(after.site_id)?.name ?? 'the next job'} (needs about ${needed} min).`,
          { gap_minutes: gap, needed_minutes: needed, direction: 'after' },
        ),
      );
    }
  }

  // --- info: heavy day --------------------------------------------------
  if (sameDay.length + 1 > RULES.BUSY_DAY_SHIFT_COUNT) {
    const nth = sameDay.length + 1;
    findings.push(
      finding('BUSY_DAY', 'info', `Would be their ${nth}${ordinalSuffix(nth)} job that day.`, {
        shifts_that_day: nth,
      }),
    );
  }

  return findings;
}

export const withSeverity = (findings: Finding[], severity: Finding['severity']): Finding[] =>
  findings.filter((item) => item.severity === severity);

interface CandidateContext {
  weekHours: number;
  weekLimitHours: number;
  headroomHours: number;
  visits: number;
  shiftsThatDay: number;
}

function contextFor(db: Db, userId: number, shift: DbShift, weeklyMaxHours: number): CandidateContext {
  const startsAt = parse(shift.starts_at);
  const endsAt = parse(shift.ends_at);
  const weekStart = mondayOf(startsAt);
  const weekEnd = addDays(weekStart, 7);

  const bookedMinutes = db.shifts
    .filter(
      (other) =>
        other.assigned_user_id === userId &&
        other.id !== shift.id &&
        ['assigned', 'in_progress', 'completed'].includes(other.status) &&
        parse(other.starts_at) >= weekStart &&
        parse(other.starts_at) < weekEnd,
    )
    .reduce((total, other) => total + minutesBetween(parse(other.starts_at), parse(other.ends_at)), 0);

  const shiftMinutes = minutesBetween(startsAt, endsAt);
  const familiarityFrom = addDays(startsAt, -FAMILIARITY_WINDOW_DAYS);

  const visits = db.shifts.filter(
    (other) =>
      other.assigned_user_id === userId &&
      other.site_id === shift.site_id &&
      other.id !== shift.id &&
      ['completed', 'assigned', 'in_progress'].includes(other.status) &&
      parse(other.starts_at) >= familiarityFrom,
  ).length;

  const shiftsThatDay = db.shifts.filter(
    (other) =>
      other.assigned_user_id === userId &&
      other.id !== shift.id &&
      ['assigned', 'in_progress', 'completed'].includes(other.status) &&
      startOfDay(parse(other.starts_at)).getTime() === startOfDay(startsAt).getTime(),
  ).length;

  const weekHours = (bookedMinutes + shiftMinutes) / 60;

  return {
    weekHours: Number(weekHours.toFixed(2)),
    weekLimitHours: Number(weeklyMaxHours.toFixed(2)),
    headroomHours: Number((weeklyMaxHours - weekHours).toFixed(2)),
    visits,
    shiftsThatDay,
  };
}

function scoreCandidate(
  context: CandidateContext,
  soft: Finding[],
  info: Finding[],
): { score: number; reasons: string[] } {
  let score = 60;
  const reasons: string[] = [];

  if (context.visits > 0) {
    score += Math.min(20, 8 + context.visits * 2);
    reasons.push(`Has cleaned this site ${context.visits} time${context.visits === 1 ? '' : 's'} recently`);
  } else {
    reasons.push('New to this site');
  }

  if (context.headroomHours >= 8) {
    score += 14;
    reasons.push(`${Math.round(context.headroomHours)} h still free this week`);
  } else if (context.headroomHours >= 2) {
    score += 8;
    reasons.push(`${context.headroomHours.toFixed(1)} h left this week`);
  } else if (context.headroomHours >= 0) {
    score += 2;
    reasons.push('Close to their weekly limit');
  }

  if (context.shiftsThatDay === 0) {
    score += 5;
    reasons.push('Nothing else booked that day');
  }

  for (const item of info) {
    if (item.code === 'TIGHT_TRAVEL') score -= 12;
    if (item.code === 'BUSY_DAY') score -= 6;
    reasons.push(item.message);
  }

  for (const item of soft) {
    score -= 25;
    reasons.push(item.message);
  }

  return { score: Math.max(0, Math.min(100, score)), reasons };
}

/** Ranked, explained substitute list for one shift. */
export function findSubstitutes(db: Db, shift: DbShift): CandidateBuckets {
  const startsAt = parse(shift.starts_at);
  const endsAt = parse(shift.ends_at);

  const available: Candidate[] = [];
  const needsOverride: Candidate[] = [];
  const blocked: Candidate[] = [];

  const cleaners = db.users
    .filter((user) => user.role === 'cleaner' && user.is_active)
    .sort((a, b) => a.full_name.localeCompare(b.full_name));

  for (const user of cleaners) {
    if (shift.assigned_user_id !== null && user.id === shift.assigned_user_id) {
      continue;
    }

    const findings = evaluateConflicts(db, user.id, startsAt, endsAt, shift.site_id, shift.id);
    const hard = withSeverity(findings, 'hard');
    const soft = withSeverity(findings, 'soft');
    const info = withSeverity(findings, 'info');

    const context = contextFor(db, user.id, shift, user.weekly_max_hours);

    const base = {
      user_id: user.id,
      full_name: user.full_name,
      phone: user.phone,
      home_city: user.home_city,
      week_hours: context.weekHours,
      week_limit_hours: context.weekLimitHours,
      visits_last_60d: context.visits,
      blockers: hard,
      warnings: [...soft, ...info],
      required_overrides: [...new Set(soft.map((item) => OVERRIDE_FOR_CODE[item.code] ?? 'override_other'))],
    };

    if (hard.length > 0) {
      blocked.push({ ...base, score: 0, reasons: hard.map((item) => item.message) });
      continue;
    }

    const { score, reasons } = scoreCandidate(context, soft, info);
    const candidate: Candidate = { ...base, score, reasons };

    if (soft.length > 0) {
      needsOverride.push(candidate);
    } else {
      available.push(candidate);
    }
  }

  const byScore = (a: Candidate, b: Candidate): number =>
    b.score - a.score || a.full_name.localeCompare(b.full_name);

  available.sort(byScore);
  needsOverride.sort(byScore);
  blocked.sort((a, b) => a.full_name.localeCompare(b.full_name));

  return { available, needs_override: needsOverride, blocked };
}

/** Monday-based week index used by the planner header. */
export const weekdayIndex = isoWeekday;
