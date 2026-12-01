/**
 * Tests for the in-browser demo backend.
 *
 * The hosted demo runs on MockApiClient rather than the PHP API, so it needs
 * its own proof that the rules behave the same way. These assertions mirror
 * the ones in backend/tests/api_test.php: same scenario, same error codes.
 *
 * Run with:  npm test
 */

import { ApiError } from '../src/api/types';
import { DEMO_PASSWORD, fmtDate, showcaseDay } from '../src/api/mock/data';
import { MockApiClient } from '../src/api/mock/mockClient';

// ---------------------------------------------------------------------
// minimal browser shims so the client can run under Node
// ---------------------------------------------------------------------

const memoryStore = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (key: string) => memoryStore.get(key) ?? null,
  setItem: (key: string, value: string) => void memoryStore.set(key, value),
  removeItem: (key: string) => void memoryStore.delete(key),
  clear: () => memoryStore.clear(),
};
(globalThis as any).window = { location: { search: '' } };

// ---------------------------------------------------------------------
// tiny harness
// ---------------------------------------------------------------------

let passed = 0;
let failed = 0;
const failures: string[] = [];
let group = '';

const GREEN = '[32m';
const RED = '[31m';
const BOLD = '[1m';
const RESET = '[0m';

function describe(name: string): void {
  group = name;
  console.log(`\n${BOLD}${name}${RESET}`);
}

function ok(condition: boolean, what: string, extra = ''): void {
  if (condition) {
    passed++;
    console.log(`  ${GREEN}PASS${RESET}  ${what}`);
    return;
  }
  failed++;
  failures.push(`${group} / ${what}${extra ? `  -> ${extra}` : ''}`);
  console.log(`  ${RED}FAIL${RESET}  ${what}${extra ? `  -> ${extra}` : ''}`);
}

function same<T>(expected: T, actual: T, what: string): void {
  ok(
    expected === actual,
    what,
    expected === actual ? '' : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
  );
}

/** Asserts that `fn` rejects with a specific API status + code. */
async function expectError(
  fn: () => Promise<unknown>,
  status: number,
  code: string,
  what: string,
): Promise<ApiError | null> {
  try {
    await fn();
    ok(false, what, 'no error was thrown');
    return null;
  } catch (error) {
    if (!(error instanceof ApiError)) {
      ok(false, what, `threw a non-API error: ${String(error)}`);
      return null;
    }
    ok(
      error.status === status && error.code === code,
      what,
      error.status === status && error.code === code ? '' : `got ${error.status} ${error.code}`,
    );
    return error;
  }
}

// ---------------------------------------------------------------------

async function main(): Promise<void> {
  console.log('CleanShift in-browser demo backend test suite');

  const api = new MockApiClient();
  const showcaseDate = fmtDate(showcaseDay());

  // -------------------------------------------------------------
  describe('Authentication and authorisation');

  await expectError(
    () => api.login('hanna@cleanshift.example', 'wrong'),
    401,
    'INVALID_CREDENTIALS',
    'wrong password is rejected',
  );
  await expectError(
    () => api.login('nobody@cleanshift.example', DEMO_PASSWORD),
    401,
    'INVALID_CREDENTIALS',
    'unknown e-mail gives the same error',
  );
  await expectError(
    () => api.login('veera@cleanshift.example', DEMO_PASSWORD),
    403,
    'FORBIDDEN',
    'a deactivated account cannot sign in',
  );

  const supervisor = await api.login('hanna@cleanshift.example', DEMO_PASSWORD);
  same('supervisor', supervisor.user.role, 'supervisor signs in');

  // -------------------------------------------------------------
  describe('Week board and the engineered scenario');

  const week = await api.listShifts({ from: showcaseDate, to: nextDay(showcaseDate) });
  ok(week.shifts.length >= 8, 'the showcase day has a full schedule', `count=${week.shifts.length}`);

  const riverside = week.shifts.find((shift) => shift.site.name === 'Riverside Medical Centre');
  const granite = week.shifts.find((shift) => shift.site.name === 'Granite Tower Offices');
  ok(riverside !== undefined, 'Riverside Medical Centre is scheduled');
  ok(granite !== undefined, 'Granite Tower Offices is scheduled');
  if (riverside === undefined || granite === undefined) {
    return report();
  }

  const requiredCodes = riverside.site.required_skills.map((skill) => skill.code).sort();
  same('biohazard,hygiene_passport', requiredCodes.join(','), 'Riverside requires both clinical competences');

  const before = await api.candidates(riverside.id);
  same(0, before.candidates.available.length, 'nobody is both free and fully qualified for the medical centre');
  ok(before.candidates.needs_override.length > 0, 'override candidates do exist');
  const blockedNames = before.candidates.blocked.map((candidate) => candidate.full_name);
  ok(
    blockedNames.includes('Satu Korhonen') && blockedNames.includes('Leila Hassan'),
    'the other two clinically-trained cleaners are blocked as already booked',
    blockedNames.join(', '),
  );

  // -------------------------------------------------------------
  describe('Validation on the absence form');

  const ritvaId = riverside.assignee?.id ?? 0;
  ok(ritvaId > 0, 'the medical centre has a cleaner to take off it');

  await expectError(
    () =>
      api.reportAbsence({
        user_id: ritvaId,
        reason: 'sick',
        starts_at: `${showcaseDate} 23:59`,
        ends_at: `${showcaseDate} 00:00`,
      }),
    422,
    'VALIDATION_FAILED',
    'an absence that ends before it starts is rejected',
  );
  await expectError(
    () =>
      api.reportAbsence({
        user_id: ritvaId,
        reason: 'teleportation' as never,
        starts_at: `${showcaseDate} 00:00`,
        ends_at: `${showcaseDate} 23:59`,
      }),
    422,
    'VALIDATION_FAILED',
    'an unknown reason is rejected',
  );
  await expectError(
    () =>
      api.reportAbsence({
        user_id: ritvaId,
        reason: 'sick',
        starts_at: `${showcaseDate} 00:00`,
        ends_at: `${addDaysTo(showcaseDate, 100)} 00:00`,
      }),
    422,
    'VALIDATION_FAILED',
    'an absurdly long absence is rejected',
  );
  await expectError(
    () =>
      api.reportAbsence({
        user_id: 999999,
        reason: 'sick',
        starts_at: `${showcaseDate} 00:00`,
        ends_at: `${showcaseDate} 23:59`,
      }),
    422,
    'UNKNOWN_USER',
    'an unknown person is rejected',
  );

  // -------------------------------------------------------------
  describe('MAIN WORKFLOW: sick leave and the impact report');

  const report1 = await api.reportAbsence({
    user_id: ritvaId,
    reason: 'sick',
    starts_at: `${showcaseDate} 00:00`,
    ends_at: `${showcaseDate} 23:59`,
    note: 'Called in at 06:10 with flu',
  });

  same(2, report1.released.length, 'both of her visits that day were released');
  ok(report1.summary.hours_at_risk > 0, 'the report quantifies the hours at risk');

  const releasedById = new Map(report1.released.map((entry) => [entry.shift.id, entry]));
  for (const entry of report1.released) {
    same('unassigned', entry.shift.status, `released visit #${entry.shift.id} is unstaffed`);
    same(true, entry.shift.needs_attention, `released visit #${entry.shift.id} is flagged`);
  }
  same(0, releasedById.get(riverside.id)?.available_count ?? -1, 'the medical centre has no clean substitute');
  ok((releasedById.get(riverside.id)?.override_count ?? 0) > 0, 'but it offers override candidates');
  ok((releasedById.get(granite.id)?.available_count ?? 0) > 0, 'the office tower has clean substitutes');

  await expectError(
    () =>
      api.reportAbsence({
        user_id: ritvaId,
        reason: 'sick',
        starts_at: `${showcaseDate} 00:00`,
        ends_at: `${showcaseDate} 23:59`,
      }),
    409,
    'ABSENCE_OVERLAP',
    'reporting the same sick leave twice is refused',
  );

  // -------------------------------------------------------------
  describe('Re-staffing: hard blocks, soft overrides, optimistic locking');

  const openRiverside = await api.getShift(riverside.id);
  same('unassigned', openRiverside.status, 'the medical centre visit is open');

  await expectError(
    () => api.assignShift(openRiverside.id, { user_id: ritvaId, version: openRiverside.version }),
    409,
    'ON_ABSENCE',
    'the absent cleaner cannot be put back on her own visit',
  );

  const buckets = (await api.candidates(riverside.id)).candidates;
  const blockedCandidate = buckets.blocked[0]!;
  await expectError(
    () =>
      api.assignShift(openRiverside.id, {
        user_id: blockedCandidate.user_id,
        version: openRiverside.version,
      }),
    409,
    blockedCandidate.blockers[0]!.code,
    `a hard-blocked candidate (${blockedCandidate.blockers[0]!.code}) is refused`,
  );

  const overrideCandidate = buckets.needs_override[0]!;
  const overrideError = await expectError(
    () =>
      api.assignShift(openRiverside.id, {
        user_id: overrideCandidate.user_id,
        version: openRiverside.version,
      }),
    422,
    'OVERRIDE_REQUIRED',
    'an unqualified candidate needs an explicit override',
  );
  ok(
    overrideError?.requiredOverrides.includes('override_skill') === true,
    'the refusal names the override flag the UI must send',
    JSON.stringify(overrideError?.requiredOverrides ?? []),
  );

  const assigned = await api.assignShift(openRiverside.id, {
    user_id: overrideCandidate.user_id,
    version: openRiverside.version,
    override_skill: true,
  });
  same('assigned', assigned.shift.status, 'with the override the assignment goes through');
  same(true, assigned.shift.skill_override, 'the override is recorded on the visit');
  same(false, assigned.shift.needs_attention, 'the attention flag is cleared');

  const conflict = await expectError(
    () =>
      api.assignShift(openRiverside.id, {
        user_id: overrideCandidate.user_id,
        version: openRiverside.version,
      }),
    409,
    'VERSION_CONFLICT',
    'a stale version is refused (optimistic locking)',
  );
  ok(conflict?.currentShift !== null, 'the conflict carries the current state so the UI can recover');

  const current = await api.getShift(openRiverside.id);
  await expectError(
    () => api.assignShift(current.id, { user_id: overrideCandidate.user_id, version: current.version }),
    409,
    'ALREADY_ASSIGNED',
    're-assigning the same person is refused as a no-op',
  );

  // Double booking against an overlapping visit on the same day.
  const overlapping = week.shifts.find(
    (shift) =>
      shift.id !== riverside.id &&
      shift.id !== granite.id &&
      shift.starts_at < riverside.ends_at &&
      shift.ends_at > riverside.starts_at,
  );
  ok(overlapping !== undefined, 'found an overlapping visit to test double booking');
  if (overlapping !== undefined) {
    const target = await api.getShift(overlapping.id);
    await expectError(
      () =>
        api.assignShift(target.id, {
          user_id: overrideCandidate.user_id,
          version: target.version,
          override_skill: true,
          override_hours: true,
        }),
      409,
      'DOUBLE_BOOKED',
      'the same cleaner cannot be booked into two overlapping visits',
    );
  }

  // Weekly hour cap on the part-time trainee.
  const meta = await api.bootstrap();
  const oskar = meta.staff.find((person) => person.full_name === 'Oskar Lind');
  ok(oskar !== undefined, 'the part-time trainee is in the staff list');

  const graniteFresh = await api.getShift(granite.id);
  const hoursError = await expectError(
    () =>
      api.assignShift(graniteFresh.id, {
        user_id: oskar!.id,
        version: graniteFresh.version,
        override_skill: true,
      }),
    422,
    'OVERRIDE_REQUIRED',
    'the trainee would exceed his contract hours',
  );
  ok(
    hoursError?.requiredOverrides.includes('override_hours') === true,
    'the hours override flag is named in the refusal',
    JSON.stringify(hoursError?.requiredOverrides ?? []),
  );

  const forced = await api.assignShift(graniteFresh.id, {
    user_id: oskar!.id,
    version: graniteFresh.version,
    override_skill: true,
    override_hours: true,
  });
  same(true, forced.shift.hours_override, 'the supervisor may knowingly exceed the cap');

  // A genuine swap off a staffed visit.
  const swapCandidates = (await api.candidates(granite.id)).candidates;
  const swapTo = swapCandidates.available[0] ?? swapCandidates.needs_override[0]!;
  const swapped = await api.assignShift(granite.id, {
    user_id: swapTo.user_id,
    version: forced.shift.version,
    override_skill: true,
    override_hours: true,
  });
  same(swapTo.user_id, swapped.shift.assignee?.id ?? 0, 'a staffed visit can be handed to someone else');
  const swapHistory = await api.shiftActivity(granite.id);
  ok(
    swapHistory.some((entry) => entry.action === 'shift.reassigned'),
    'the swap is recorded as a reassignment, not a fresh assignment',
  );

  // -------------------------------------------------------------
  describe('Creating and cancelling visits');

  await expectError(
    () =>
      api.createShift({
        site_id: meta.sites[0]!.id,
        starts_at: `${showcaseDate} 10:00`,
        ends_at: `${showcaseDate} 10:05`,
      }),
    422,
    'VALIDATION_FAILED',
    'a five-minute visit is rejected',
  );
  await expectError(
    () =>
      api.createShift({
        site_id: 999999,
        starts_at: `${showcaseDate} 10:00`,
        ends_at: `${showcaseDate} 12:00`,
      }),
    422,
    'UNKNOWN_SITE',
    'an unknown site is rejected',
  );

  const now = new Date();
  const windowStart = new Date(now.getTime() - 10 * 60_000);
  const windowEnd = new Date(windowStart.getTime() + 60 * 60_000);
  let created: Awaited<ReturnType<typeof api.createShift>> | null = null;
  for (const site of meta.sites) {
    try {
      created = await api.createShift({
        site_id: site.id,
        starts_at: stamp(windowStart),
        ends_at: stamp(windowEnd),
        instructions: 'Created by the automated test suite',
      });
      break;
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== 'SITE_DOUBLE_BOOKED') throw error;
    }
  }
  ok(created !== null, 'a new visit can be created in a free window');
  if (created === null) return report();

  same('unassigned', created.shift.status, 'a visit created without a cleaner starts unstaffed');
  ok(created.shift.tasks.length > 0, "the site's checklist template was copied onto it");

  await expectError(
    () =>
      api.createShift({
        site_id: created!.shift.site.id,
        starts_at: stamp(windowStart),
        ends_at: stamp(windowEnd),
      }),
    409,
    'SITE_DOUBLE_BOOKED',
    'two visits cannot overlap at the same site',
  );

  // -------------------------------------------------------------
  describe('Cleaner day: check-in, checklist, check-out');

  const pickBuckets = (await api.candidates(created.shift.id)).candidates;
  const picked = pickBuckets.available[0] ?? pickBuckets.needs_override[0]!;
  const staffed = await api.assignShift(created.shift.id, {
    user_id: picked.user_id,
    version: created.shift.version,
    override_skill: true,
    override_hours: true,
  });

  // A visit later in the week cannot be checked into yet.
  const laterWeek = await api.listShifts({ from: showcaseDate, to: addDaysTo(showcaseDate, 7) });
  const future = laterWeek.shifts.find(
    (shift) => shift.status === 'assigned' && new Date(shift.starts_at.replace(' ', 'T')).getTime() > Date.now() + 7_200_000,
  );
  ok(future !== undefined, 'found a future staffed visit to test early check-in');
  if (future !== undefined) {
    await expectError(
      () => api.checkIn(future.id, future.version),
      409,
      'TOO_EARLY',
      'checking in hours early is refused',
    );
  }

  await expectError(
    () => api.checkOut(staffed.shift.id, staffed.shift.version),
    409,
    'NOT_IN_PROGRESS',
    'checking out before checking in is refused',
  );

  const checkedIn = await api.checkIn(staffed.shift.id, staffed.shift.version);
  same('in_progress', checkedIn.shift.status, 'check-in succeeds inside the grace window');

  await expectError(
    () => api.checkIn(checkedIn.shift.id, checkedIn.shift.version),
    409,
    'ALREADY_CHECKED_IN',
    'checking in twice is refused',
  );

  const incomplete = await expectError(
    () => api.checkOut(checkedIn.shift.id, checkedIn.shift.version),
    422,
    'TASKS_INCOMPLETE',
    'checking out with an untouched checklist is refused',
  );
  ok(
    Array.isArray(incomplete?.details.outstanding) && incomplete!.details.outstanding.length > 0,
    'the refusal lists exactly which tasks are open',
  );

  let working = checkedIn.shift;
  for (const task of working.tasks) {
    working = await api.setTaskDone(working.id, task.id, true);
  }
  same(working.task_summary.total, working.task_summary.done, 'the whole checklist can be ticked off');

  await expectError(
    () => api.setTaskDone(working.id, 999999, true),
    404,
    'NOT_FOUND',
    'a task from another visit cannot be ticked',
  );

  const completed = await api.checkOut(working.id, working.version);
  same('completed', completed.shift.status, 'check-out succeeds with a complete checklist');

  await expectError(
    () => api.checkOut(completed.shift.id, completed.shift.version),
    409,
    'ALREADY_COMPLETED',
    'checking out twice is refused',
  );
  await expectError(
    () => api.setTaskDone(completed.shift.id, completed.shift.tasks[0]!.id, false),
    409,
    'TASKS_LOCKED',
    'the checklist is locked after check-out',
  );

  // -------------------------------------------------------------
  describe('Check-out with an explanation instead of a full checklist');

  const secondStart = new Date(Date.now() - 5 * 60_000);
  let second: Awaited<ReturnType<typeof api.createShift>> | null = null;
  for (const site of meta.sites) {
    try {
      second = await api.createShift({
        site_id: site.id,
        starts_at: stamp(secondStart),
        ends_at: stamp(new Date(secondStart.getTime() + 90 * 60_000)),
      });
      break;
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== 'SITE_DOUBLE_BOOKED') throw error;
    }
  }
  ok(second !== null, 'a second test visit was created');
  if (second !== null) {
    const secondBuckets = (await api.candidates(second.shift.id)).candidates;
    const secondPick = secondBuckets.available[0] ?? secondBuckets.needs_override[0]!;
    const secondStaffed = await api.assignShift(second.shift.id, {
      user_id: secondPick.user_id,
      version: second.shift.version,
      override_skill: true,
      override_hours: true,
    });
    const secondIn = await api.checkIn(second.shift.id, secondStaffed.shift.version);
    const withNote = await api.checkOut(
      second.shift.id,
      secondIn.shift.version,
      'Water shut off in the building, washrooms could not be cleaned.',
    );
    same('completed', withNote.shift.status, 'a note lets the cleaner finish an incomplete job');
    same(true, withNote.shift.needs_attention, 'but it is flagged for the planner');
    ok(withNote.warnings.length > 0, 'the API warns that the job finished with open tasks');
  }

  // -------------------------------------------------------------
  describe('Role separation');

  await api.login('oskar@cleanshift.example', DEMO_PASSWORD);
  await expectError(() => api.activity(), 403, 'FORBIDDEN', 'a cleaner cannot read the activity log');
  await expectError(
    () => api.candidates(riverside.id),
    403,
    'FORBIDDEN',
    'a cleaner cannot browse substitutes',
  );
  await expectError(
    () => api.assignShift(riverside.id, { user_id: 1, version: 1 }),
    403,
    'FORBIDDEN',
    'a cleaner cannot assign visits',
  );
  await expectError(
    () =>
      api.reportAbsence({
        user_id: ritvaId,
        reason: 'sick',
        starts_at: `${showcaseDate} 00:00`,
        ends_at: `${showcaseDate} 23:59`,
      }),
    403,
    'FORBIDDEN',
    'a cleaner cannot file an absence for somebody else',
  );

  const ownShifts = await api.listShifts({});
  const foreign = ownShifts.shifts.filter((shift) => shift.assignee?.full_name !== 'Oskar Lind');
  same(0, foreign.length, 'a cleaner only ever sees their own visits');

  // -------------------------------------------------------------
  describe('Absence cancellation and reporting');

  await api.login('hanna@cleanshift.example', DEMO_PASSWORD);

  const absences = await api.listAbsences('active');
  const ritvaAbsence = absences.find((absence) => absence.user_id === ritvaId);
  ok(ritvaAbsence !== undefined, 'the reported sick leave is listed');
  if (ritvaAbsence !== undefined) {
    const cancelled = await api.cancelAbsence(ritvaAbsence.id);
    same('cancelled', cancelled.absence.status, 'an absence can be cancelled');
    ok(
      Array.isArray(cancelled.still_unstaffed),
      'the response reports what is still unstaffed rather than silently restoring it',
    );
    await expectError(
      () => api.cancelAbsence(ritvaAbsence.id),
      409,
      'ALREADY_CANCELLED',
      'cancelling twice is refused',
    );
  }
  await expectError(() => api.cancelAbsence(999999), 404, 'NOT_FOUND', 'cancelling an unknown absence gives 404');

  const activity = await api.activity(300);
  const actions = activity.audit.map((entry) => entry.action);
  for (const expected of [
    'absence.reported',
    'shift.released_by_absence',
    'shift.assigned',
    'shift.reassigned',
    'shift.checked_in',
    'shift.completed',
    'absence.cancelled',
  ]) {
    ok(actions.includes(expected), `audit trail contains ${expected}`);
  }
  ok(activity.notifications.length > 0, 'the simulated outbox has messages');

  const coverage = await api.coverage(showcaseDate, addDaysTo(showcaseDate, 7));
  ok(coverage.totals.coverage_rate !== null, 'coverage rate is reported');
  ok(coverage.workload.length > 0, 'per-cleaner workload is reported');
  const consistent = coverage.workload.every(
    (row) => row.limit_hours <= 0 || row.over_limit === row.hours > row.limit_hours,
  );
  ok(consistent, 'over_limit agrees with the raw hours it is derived from');

  await expectError(
    () => api.coverage(showcaseDate, showcaseDate),
    422,
    'VALIDATION_FAILED',
    'an empty date range is rejected',
  );

  // -------------------------------------------------------------
  describe('Demo reset');

  await api.resetDemo();
  const afterReset = await api.listAbsences('active');
  same(
    0,
    afterReset.filter((absence) => absence.user_id === ritvaId && absence.reason === 'sick').length,
    'the reset clears the absence that the test reported',
  );
  const whoami = await api.me();
  same('hanna@cleanshift.example', whoami.email, 'the reset keeps you signed in as the same person');

  report();
}

function report(): void {
  console.log(`\n${'='.repeat(60)}`);
  console.log(`Passed: ${passed}   Failed: ${failed}`);
  if (failed > 0) {
    console.log('\nFailures:');
    for (const failure of failures) console.log(`  - ${failure}`);
  }
  console.log('='.repeat(60));
  if (failed > 0) {
    (globalThis as any).process?.exit?.(1);
  }
}

// --- small date helpers used only by the tests ------------------------

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function stamp(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function nextDay(dateKey: string): string {
  return addDaysTo(dateKey, 1);
}

function addDaysTo(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const date = new Date(y!, m! - 1, d! + days);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

main().catch((error: unknown) => {
  console.error('\nThe suite crashed:', error);
  (globalThis as any).process?.exit?.(1);
});
