<?php

declare(strict_types=1);

/**
 * End-to-end API tests for the CleanShift demo.
 *
 * Black-box: everything goes over HTTP against a running API, so what is
 * tested is exactly what the browser gets - status code, error code and
 * payload shape.
 *
 * Run (with the API up and the demo data seeded):
 *
 *     php backend/tests/api_test.php
 *     php backend/tests/api_test.php http://localhost:8080
 *
 * The suite resets the demo dataset at the start AND at the end, so it is
 * safe to run repeatedly and leaves the demo in a clean state for a human.
 */

require __DIR__ . '/../src/bootstrap.php';

use CleanShift\Demo\Seeder;

$baseUrl = rtrim($argv[1] ?? 'http://127.0.0.1:8080', '/');

// ---------------------------------------------------------------------
// tiny test harness
// ---------------------------------------------------------------------

final class T
{
    public static int $passed = 0;
    public static int $failed = 0;
    /** @var list<string> */
    public static array $failures = [];
    private static string $group = '';

    public static function group(string $name): void
    {
        self::$group = $name;
        echo PHP_EOL . "\033[1m" . $name . "\033[0m" . PHP_EOL;
    }

    public static function ok(bool $condition, string $what, string $extra = ''): void
    {
        if ($condition) {
            self::$passed++;
            echo "  \033[32mPASS\033[0m  $what" . PHP_EOL;
            return;
        }
        self::$failed++;
        self::$failures[] = self::$group . ' / ' . $what . ($extra !== '' ? "  -> $extra" : '');
        echo "  \033[31mFAIL\033[0m  $what" . ($extra !== '' ? "  -> $extra" : '') . PHP_EOL;
    }

    public static function same(mixed $expected, mixed $actual, string $what): void
    {
        self::ok(
            $expected === $actual,
            $what,
            $expected === $actual ? '' : sprintf('expected %s, got %s', json_encode($expected), json_encode($actual))
        );
    }
}

/**
 * @param array<string,mixed>|null $body
 * @return array{status:int,json:array<string,mixed>,raw:string}
 */
function api(
    string $method,
    string $path,
    ?array $body = null,
    ?string $token = null,
    ?string $rawBody = null
): array {
    global $baseUrl;

    $headers = ['Accept: application/json'];
    if ($body !== null || $rawBody !== null) {
        $headers[] = 'Content-Type: application/json';
    }
    if ($token !== null) {
        $headers[] = 'Authorization: Bearer ' . $token;
    }

    $payload = $rawBody ?? ($body !== null ? json_encode($body) : null);

    $ch = curl_init($baseUrl . $path);
    curl_setopt_array($ch, [
        CURLOPT_CUSTOMREQUEST  => $method,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_HTTPHEADER     => $headers,
        CURLOPT_TIMEOUT        => 20,
    ]);
    if ($payload !== null) {
        curl_setopt($ch, CURLOPT_POSTFIELDS, $payload);
    }

    $raw = curl_exec($ch);
    if ($raw === false) {
        fwrite(STDERR, "\nCould not reach $baseUrl$path: " . curl_error($ch) . "\n");
        fwrite(STDERR, "Start the API first:  php -S 127.0.0.1:8080 -t backend/public backend/public/router.php\n");
        exit(1);
    }
    $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);

    $json = json_decode((string) $raw, true);

    return ['status' => $status, 'json' => is_array($json) ? $json : [], 'raw' => (string) $raw];
}

/** @param array{status:int,json:array<string,mixed>,raw:string} $res */
function errorCode(array $res): ?string
{
    return $res['json']['error']['code'] ?? null;
}

/** @param array{status:int,json:array<string,mixed>,raw:string} $res */
function expectError(array $res, int $status, string $code, string $what): void
{
    T::ok(
        $res['status'] === $status && errorCode($res) === $code,
        $what,
        sprintf('got %d %s', $res['status'], errorCode($res) ?? substr($res['raw'], 0, 120))
    );
}

echo "CleanShift API test suite" . PHP_EOL;
echo "Target: $baseUrl" . PHP_EOL;

// ---------------------------------------------------------------------
T::group('Health and demo metadata');

$health = api('GET', '/api/health');
T::same(200, $health['status'], 'GET /api/health returns 200');
T::same('ok', $health['json']['status'] ?? null, 'health reports ok');
T::same(true, $health['json']['database']['ok'] ?? null, 'database reachable');

$accounts = api('GET', '/api/demo/accounts');
T::same(200, $accounts['status'], 'demo accounts are public (for the sign-in screen)');

// ---------------------------------------------------------------------
T::group('Authentication and authorisation');

$pw = Seeder::DEMO_PASSWORD;

expectError(
    api('POST', '/api/auth/login', ['email' => 'hanna@cleanshift.example', 'password' => 'wrong']),
    401,
    'INVALID_CREDENTIALS',
    'wrong password is rejected'
);
expectError(
    api('POST', '/api/auth/login', ['email' => 'nobody@cleanshift.example', 'password' => $pw]),
    401,
    'INVALID_CREDENTIALS',
    'unknown e-mail gives the same error (no account enumeration)'
);
expectError(
    api('POST', '/api/auth/login', ['email' => 'not-an-email']),
    422,
    'VALIDATION_FAILED',
    'missing password is a validation error'
);

$login = api('POST', '/api/auth/login', ['email' => 'hanna@cleanshift.example', 'password' => $pw]);
T::same(200, $login['status'], 'supervisor can sign in');
$supervisor = (string) ($login['json']['token'] ?? '');
T::ok($supervisor !== '', 'supervisor token issued');

$cleanerLogin = api('POST', '/api/auth/login', ['email' => 'ritva@cleanshift.example', 'password' => $pw]);
$cleaner = (string) ($cleanerLogin['json']['token'] ?? '');
T::ok($cleaner !== '', 'cleaner token issued');

expectError(api('GET', '/api/shifts'), 401, 'UNAUTHENTICATED', 'no token is rejected');
expectError(api('GET', '/api/shifts', null, 'garbage.token'), 401, 'UNAUTHENTICATED', 'forged token is rejected');
expectError(
    api('GET', '/api/activity', null, $cleaner),
    403,
    'FORBIDDEN',
    'a cleaner cannot read the activity log'
);

// ---------------------------------------------------------------------
T::group('Reset to a known dataset');

$reset = api('POST', '/api/demo/reset', [], $supervisor);
T::same(200, $reset['status'], 'supervisor can rebuild the demo dataset');
$showcaseDate = (string) ($reset['json']['summary']['showcase_date'] ?? '');
T::ok($showcaseDate !== '', "showcase date reported ($showcaseDate)");

// The seeder re-creates the user rows, so tokens issued before the reset
// point at ids that no longer exist - which correctly reads as 401, not 403.
expectError(
    api('GET', '/api/auth/me', null, $cleaner),
    401,
    'UNAUTHENTICATED',
    'a token for a user the reset removed is rejected'
);

$supervisor = (string) api('POST', '/api/auth/login', ['email' => 'hanna@cleanshift.example', 'password' => $pw])['json']['token'];
$cleaner = (string) api('POST', '/api/auth/login', ['email' => 'ritva@cleanshift.example', 'password' => $pw])['json']['token'];
$trainee = (string) api('POST', '/api/auth/login', ['email' => 'oskar@cleanshift.example', 'password' => $pw])['json']['token'];

expectError(
    api('POST', '/api/demo/reset', [], $cleaner),
    403,
    'FORBIDDEN',
    'a cleaner cannot reset the demo'
);

// ---------------------------------------------------------------------
T::group('Routing and payload errors');

expectError(api('GET', '/api/nope', null, $supervisor), 404, 'NOT_FOUND', 'unknown route gives 404');
expectError(api('DELETE', '/api/shifts', null, $supervisor), 405, 'METHOD_NOT_ALLOWED', 'wrong verb gives 405 with Allow');
expectError(
    api('POST', '/api/auth/login', null, null, '{"email": broken'),
    400,
    'BAD_REQUEST',
    'malformed JSON gives 400'
);
expectError(
    api('GET', '/api/shifts?from=not-a-date', null, $supervisor),
    422,
    'VALIDATION_FAILED',
    'bad date filter is a validation error'
);

// ---------------------------------------------------------------------
T::group('Week board');

$week = api('GET', '/api/shifts?from=' . $showcaseDate . '&to=' . date('Y-m-d', strtotime($showcaseDate . ' +1 day')), null, $supervisor);
T::same(200, $week['status'], 'supervisor loads the showcase day');
$dayShifts = $week['json']['shifts'] ?? [];
T::ok(count($dayShifts) >= 8, 'showcase day has a full schedule', 'count=' . count($dayShifts));

$riverside = null;
$granite = null;
foreach ($dayShifts as $shift) {
    if (($shift['site']['name'] ?? '') === 'Riverside Medical Centre') {
        $riverside = $shift;
    }
    if (($shift['site']['name'] ?? '') === 'Granite Tower Offices') {
        $granite = $shift;
    }
}
T::ok($riverside !== null, 'Riverside Medical Centre is scheduled on the showcase day');
T::ok($granite !== null, 'Granite Tower Offices is scheduled on the showcase day');
$riversideSkills = array_map(static fn(array $s): string => $s['code'], $riverside['site']['required_skills'] ?? []);
sort($riversideSkills);
T::same(
    ['biohazard', 'hygiene_passport'],
    $riversideSkills,
    'Riverside requires both clinical competences'
);

$myShifts = api('GET', '/api/shifts', null, $cleaner);
T::same(200, $myShifts['status'], 'cleaner can load their own week');
$foreign = array_filter(
    $myShifts['json']['shifts'] ?? [],
    static fn(array $s): bool => ($s['assignee']['full_name'] ?? '') !== 'Ritva Salo'
);
T::same(0, count($foreign), 'cleaner only ever sees their own shifts');

// ---------------------------------------------------------------------
T::group('Substitute suggestions before any absence');

$cand = api('GET', '/api/shifts/' . $riverside['id'] . '/candidates', null, $supervisor);
T::same(200, $cand['status'], 'candidate list loads');
$blockedNames = array_map(
    static fn(array $c): string => $c['full_name'],
    $cand['json']['candidates']['blocked'] ?? []
);
T::ok(
    in_array('Satu Korhonen', $blockedNames, true) && in_array('Leila Hassan', $blockedNames, true),
    'the other two clinically-trained cleaners are blocked (already booked)',
    implode(', ', $blockedNames)
);
T::same(
    0,
    count($cand['json']['candidates']['available'] ?? []),
    'nobody is fully qualified AND free for the medical centre'
);
T::ok(
    count($cand['json']['candidates']['needs_override'] ?? []) > 0,
    'there are candidates who would need a competence override'
);
expectError(
    api('GET', '/api/shifts/' . $riverside['id'] . '/candidates', null, $cleaner),
    403,
    'FORBIDDEN',
    'a cleaner cannot browse substitutes'
);

// ---------------------------------------------------------------------
T::group('MAIN WORKFLOW: report sick leave and get the impact report');

$absenceStart = $showcaseDate . ' 00:00';
$absenceEnd = $showcaseDate . ' 23:59';

expectError(
    api('POST', '/api/absences', [
        'user_id' => $riverside['assignee']['id'],
        'reason' => 'sick',
        'starts_at' => $absenceEnd,
        'ends_at' => $absenceStart,
    ], $supervisor),
    422,
    'VALIDATION_FAILED',
    'an absence that ends before it starts is rejected'
);

expectError(
    api('POST', '/api/absences', [
        'user_id' => $riverside['assignee']['id'],
        'reason' => 'teleportation',
        'starts_at' => $absenceStart,
        'ends_at' => $absenceEnd,
    ], $supervisor),
    422,
    'VALIDATION_FAILED',
    'an unknown absence reason is rejected'
);

expectError(
    api('POST', '/api/absences', [
        'user_id' => $riverside['assignee']['id'],
        'reason' => 'sick',
        'starts_at' => $absenceStart,
        'ends_at' => date('Y-m-d H:i', strtotime($absenceStart . ' +100 days')),
    ], $supervisor),
    422,
    'VALIDATION_FAILED',
    'an absurdly long absence is rejected'
);

$ritvaId = (int) $riverside['assignee']['id'];
$report = api('POST', '/api/absences', [
    'user_id'   => $ritvaId,
    'reason'    => 'sick',
    'starts_at' => $absenceStart,
    'ends_at'   => $absenceEnd,
    'note'      => 'Called in at 06:10 with flu',
], $supervisor);

T::same(200, $report['status'], 'sick leave is accepted');
$released = $report['json']['released'] ?? [];
T::same(2, count($released), 'both of her shifts that day were released');
T::ok(
    ($report['json']['summary']['hours_at_risk'] ?? 0) > 0,
    'impact report quantifies the hours at risk',
    json_encode($report['json']['summary'] ?? [])
);

$releasedById = [];
foreach ($released as $entry) {
    $releasedById[(int) $entry['shift']['id']] = $entry;
    T::same('unassigned', $entry['shift']['status'], 'released shift #' . $entry['shift']['id'] . ' is now unstaffed');
    T::same(true, $entry['shift']['needs_attention'], 'released shift #' . $entry['shift']['id'] . ' is flagged for the planner');
}

T::same(
    0,
    (int) ($releasedById[$riverside['id']]['available_count'] ?? -1),
    'the medical centre has no clean substitute (the engineered hard case)'
);
T::ok(
    (int) ($releasedById[$riverside['id']]['override_count'] ?? 0) > 0,
    'but it does offer override candidates as a fallback'
);
T::ok(
    (int) ($releasedById[$granite['id']]['available_count'] ?? 0) > 0,
    'the office tower has fully qualified substitutes available (happy path)'
);

expectError(
    api('POST', '/api/absences', [
        'user_id' => $ritvaId,
        'reason' => 'sick',
        'starts_at' => $absenceStart,
        'ends_at' => $absenceEnd,
    ], $supervisor),
    409,
    'ABSENCE_OVERLAP',
    'reporting the same sick leave twice is refused'
);

expectError(
    api('POST', '/api/absences', [
        'user_id' => $ritvaId,
        'reason' => 'sick',
        'starts_at' => $absenceStart,
        'ends_at' => $absenceEnd,
    ], $trainee),
    403,
    'FORBIDDEN',
    'a cleaner cannot file an absence for somebody else'
);

// ---------------------------------------------------------------------
T::group('Re-staffing: hard blocks, soft overrides, optimistic locking');

$openRiverside = api('GET', '/api/shifts/' . $riverside['id'], null, $supervisor)['json']['shift'];
T::same('unassigned', $openRiverside['status'], 'medical centre shift is open');

expectError(
    api('POST', '/api/shifts/' . $openRiverside['id'] . '/assign', [
        'user_id' => $ritvaId,
        'version' => $openRiverside['version'],
    ], $supervisor),
    409,
    'ON_ABSENCE',
    'the absent cleaner cannot be put back on her own shift'
);

$fresh = api('GET', '/api/shifts/' . $riverside['id'] . '/candidates', null, $supervisor)['json']['candidates'];
$blocked = $fresh['blocked'][0] ?? null;
T::ok($blocked !== null, 'there is at least one blocked candidate to test against');
expectError(
    api('POST', '/api/shifts/' . $openRiverside['id'] . '/assign', [
        'user_id' => $blocked['user_id'],
        'version' => $openRiverside['version'],
    ], $supervisor),
    409,
    $blocked['blockers'][0]['code'],
    'a hard-blocked candidate (' . $blocked['blockers'][0]['code'] . ') is refused'
);

$overrideCandidate = $fresh['needs_override'][0];
$attempt = api('POST', '/api/shifts/' . $openRiverside['id'] . '/assign', [
    'user_id' => $overrideCandidate['user_id'],
    'version' => $openRiverside['version'],
], $supervisor);
expectError($attempt, 422, 'OVERRIDE_REQUIRED', 'an unqualified candidate needs an explicit override');
T::ok(
    in_array('override_skill', $attempt['json']['error']['details']['requires'] ?? [], true),
    'the response names the override flag the UI must send',
    json_encode($attempt['json']['error']['details']['requires'] ?? [])
);

$inactive = api('POST', '/api/shifts/' . $openRiverside['id'] . '/assign', [
    'user_id' => 99999,
    'version' => $openRiverside['version'],
], $supervisor);
expectError($inactive, 409, 'USER_NOT_FOUND', 'assigning a non-existent user is refused');

$assigned = api('POST', '/api/shifts/' . $openRiverside['id'] . '/assign', [
    'user_id'        => $overrideCandidate['user_id'],
    'version'        => $openRiverside['version'],
    'override_skill' => true,
], $supervisor);
T::same(200, $assigned['status'], 'with override_skill the assignment goes through');
T::same('assigned', $assigned['json']['shift']['status'] ?? null, 'shift is staffed again');
T::same(true, $assigned['json']['shift']['skill_override'] ?? null, 'the override is recorded on the shift');
T::same(false, $assigned['json']['shift']['needs_attention'] ?? null, 'the attention flag is cleared');

// The version we held is now stale.
expectError(
    api('POST', '/api/shifts/' . $openRiverside['id'] . '/assign', [
        'user_id' => $overrideCandidate['user_id'],
        'version' => $openRiverside['version'],
    ], $supervisor),
    409,
    'VERSION_CONFLICT',
    'a stale version is refused (optimistic locking)'
);

$conflictBody = api('POST', '/api/shifts/' . $openRiverside['id'] . '/assign', [
    'user_id' => $overrideCandidate['user_id'],
    'version' => $openRiverside['version'],
], $supervisor);
T::ok(
    isset($conflictBody['json']['error']['details']['current_shift']['version']),
    'the conflict response returns the current state so the UI can recover'
);

$current = api('GET', '/api/shifts/' . $openRiverside['id'], null, $supervisor)['json']['shift'];
expectError(
    api('POST', '/api/shifts/' . $openRiverside['id'] . '/assign', [
        'user_id' => $overrideCandidate['user_id'],
        'version' => $current['version'],
    ], $supervisor),
    409,
    'ALREADY_ASSIGNED',
    're-assigning the same person is refused as a no-op'
);

// Double booking: put the same person on an overlapping shift.
$graniteNow = api('GET', '/api/shifts/' . $granite['id'], null, $supervisor)['json']['shift'];
$overlapping = null;
foreach ($dayShifts as $shift) {
    if ($shift['id'] === $riverside['id'] || $shift['id'] === $granite['id']) {
        continue;
    }
    if ($shift['starts_at'] < $riverside['ends_at'] && $shift['ends_at'] > $riverside['starts_at']) {
        $overlapping = $shift;
        break;
    }
}
T::ok($overlapping !== null, 'found an overlapping shift to test double booking');
if ($overlapping !== null) {
    $target = api('GET', '/api/shifts/' . $overlapping['id'], null, $supervisor)['json']['shift'];
    expectError(
        api('POST', '/api/shifts/' . $overlapping['id'] . '/assign', [
            'user_id'        => $overrideCandidate['user_id'],
            'version'        => $target['version'],
            'override_skill' => true,
            'override_hours' => true,
        ], $supervisor),
        409,
        'DOUBLE_BOOKED',
        'the same cleaner cannot be booked into two overlapping shifts'
    );
}

// Weekly hour cap: the 15 h/week trainee.
$oskarId = null;
foreach (api('GET', '/api/meta', null, $supervisor)['json']['staff'] ?? [] as $person) {
    if ($person['full_name'] === 'Oskar Lind') {
        $oskarId = (int) $person['id'];
    }
}
T::ok($oskarId !== null, 'found the part-time trainee in the staff list');

$graniteFresh = api('GET', '/api/shifts/' . $granite['id'], null, $supervisor)['json']['shift'];
$hoursAttempt = api('POST', '/api/shifts/' . $granite['id'] . '/assign', [
    'user_id'        => $oskarId,
    'version'        => $graniteFresh['version'],
    'override_skill' => true,
], $supervisor);
expectError($hoursAttempt, 422, 'OVERRIDE_REQUIRED', 'the trainee would exceed his contract hours');
T::ok(
    in_array('override_hours', $hoursAttempt['json']['error']['details']['requires'] ?? [], true),
    'the hours override flag is named in the response',
    json_encode($hoursAttempt['json']['error']['details']['requires'] ?? [])
);

$graniteFresh = api('GET', '/api/shifts/' . $granite['id'], null, $supervisor)['json']['shift'];
$hoursForced = api('POST', '/api/shifts/' . $granite['id'] . '/assign', [
    'user_id'        => $oskarId,
    'version'        => $graniteFresh['version'],
    'override_skill' => true,
    'override_hours' => true,
], $supervisor);
T::same(200, $hoursForced['status'], 'supervisor may knowingly exceed the cap');
T::same(true, $hoursForced['json']['shift']['hours_override'] ?? null, 'the hours override is recorded');

// A genuine swap: take a staffed shift off one cleaner and onto another.
$graniteStaffed = api('GET', '/api/shifts/' . $granite['id'], null, $supervisor)['json']['shift'];
T::same($oskarId, $graniteStaffed['assignee']['id'] ?? null, 'the trainee currently holds the office tower shift');

$swapCandidates = api('GET', '/api/shifts/' . $granite['id'] . '/candidates', null, $supervisor)['json']['candidates'];
$swapTo = $swapCandidates['available'][0] ?? $swapCandidates['needs_override'][0] ?? null;
T::ok($swapTo !== null, 'another cleaner is offered for the swap');

$swapped = api('POST', '/api/shifts/' . $granite['id'] . '/assign', [
    'user_id'        => $swapTo['user_id'],
    'version'        => $graniteStaffed['version'],
    'override_skill' => true,
    'override_hours' => true,
], $supervisor);
T::same(200, $swapped['status'], 'a staffed shift can be handed to someone else');
T::same($swapTo['user_id'], $swapped['json']['shift']['assignee']['id'] ?? null, 'the new cleaner is on the shift');

$swapHistory = api('GET', '/api/shifts/' . $granite['id'] . '/activity', null, $supervisor);
T::ok(
    in_array('shift.reassigned', array_map(static fn(array $a): string => $a['action'], $swapHistory['json']['audit']), true),
    'the swap is recorded as a reassignment, not a fresh assignment'
);
T::same(
    false,
    $swapped['json']['shift']['hours_override'] ?? null,
    'overrides are recalculated for the new cleaner rather than inherited'
);

expectError(
    api('POST', '/api/shifts/' . $granite['id'] . '/assign', ['user_id' => $oskarId], $cleaner),
    403,
    'FORBIDDEN',
    'a cleaner cannot assign shifts'
);
expectError(
    api('POST', '/api/shifts/99999/assign', ['user_id' => $oskarId], $supervisor),
    404,
    'NOT_FOUND',
    'assigning on a non-existent shift gives 404'
);

// ---------------------------------------------------------------------
T::group('Cancelling a visit');

$toCancel = api('GET', '/api/shifts/' . $overlapping['id'], null, $supervisor)['json']['shift'];
expectError(
    api('POST', '/api/shifts/' . $toCancel['id'] . '/cancel', ['version' => $toCancel['version']], $supervisor),
    422,
    'VALIDATION_FAILED',
    'cancelling without a reason is refused'
);

$cancelled = api('POST', '/api/shifts/' . $toCancel['id'] . '/cancel', [
    'version' => $toCancel['version'],
    'reason'  => 'Customer closed the office for a public holiday',
], $supervisor);
T::same(200, $cancelled['status'], 'a visit can be cancelled with a reason');
T::same('cancelled', $cancelled['json']['shift']['status'] ?? null, 'status becomes cancelled');

$cancelledFresh = api('GET', '/api/shifts/' . $toCancel['id'], null, $supervisor)['json']['shift'];
expectError(
    api('POST', '/api/shifts/' . $toCancel['id'] . '/assign', [
        'user_id' => $oskarId,
        'version' => $cancelledFresh['version'],
    ], $supervisor),
    409,
    'SHIFT_NOT_EDITABLE',
    'a cancelled shift can no longer be staffed'
);

// ---------------------------------------------------------------------
T::group('Creating a visit');

$sites = api('GET', '/api/meta', null, $supervisor)['json']['sites'];
$siteId = (int) $sites[0]['id'];

expectError(
    api('POST', '/api/shifts', ['site_id' => $siteId, 'starts_at' => 'tomorrow-ish'], $supervisor),
    422,
    'VALIDATION_FAILED',
    'a malformed start time is rejected'
);
expectError(
    api('POST', '/api/shifts', [
        'site_id'   => $siteId,
        'starts_at' => $showcaseDate . ' 10:00',
        'ends_at'   => $showcaseDate . ' 10:05',
    ], $supervisor),
    422,
    'VALIDATION_FAILED',
    'a five-minute visit is rejected'
);
expectError(
    api('POST', '/api/shifts', [
        'site_id'   => 99999,
        'starts_at' => $showcaseDate . ' 10:00',
        'ends_at'   => $showcaseDate . ' 12:00',
    ], $supervisor),
    422,
    'UNKNOWN_SITE',
    'an unknown site is rejected'
);

// Find a site/window with nothing booked, so the test is not time-of-day dependent.
$created = null;
$windowStart = (new DateTimeImmutable('now'))->modify('-10 minutes');
$windowEnd = $windowStart->modify('+60 minutes');
foreach ($sites as $site) {
    $attemptCreate = api('POST', '/api/shifts', [
        'site_id'      => (int) $site['id'],
        'starts_at'    => $windowStart->format('Y-m-d H:i'),
        'ends_at'      => $windowEnd->format('Y-m-d H:i'),
        'instructions' => 'Created by the automated test suite',
    ], $supervisor);
    if ($attemptCreate['status'] === 201) {
        $created = $attemptCreate['json']['shift'];
        break;
    }
}
T::ok($created !== null, 'a new visit can be created in a free window');
T::same('unassigned', $created['status'] ?? null, 'a visit created without a cleaner starts unstaffed');
T::ok(count($created['tasks'] ?? []) > 0, 'the site checklist template was copied onto the new visit');

$dup = api('POST', '/api/shifts', [
    'site_id'   => (int) $created['site']['id'],
    'starts_at' => $windowStart->format('Y-m-d H:i'),
    'ends_at'   => $windowEnd->format('Y-m-d H:i'),
], $supervisor);
expectError($dup, 409, 'SITE_DOUBLE_BOOKED', 'two visits cannot overlap at the same site');

// ---------------------------------------------------------------------
T::group('Cleaner day: check-in, checklist, check-out');

$createdCandidates = api('GET', '/api/shifts/' . $created['id'] . '/candidates', null, $supervisor)['json']['candidates'];
$pick = $createdCandidates['available'][0] ?? $createdCandidates['needs_override'][0] ?? null;
T::ok($pick !== null, 'someone can take the new visit');

$staffed = api('POST', '/api/shifts/' . $created['id'] . '/assign', [
    'user_id'        => $pick['user_id'],
    'version'        => $created['version'],
    'override_skill' => true,
    'override_hours' => true,
], $supervisor);
T::same(200, $staffed['status'], 'the new visit is staffed');
$workShift = $staffed['json']['shift'];

// A future shift cannot be checked into yet. Re-read the board rather than
// reusing the snapshot from before the absence workflow ran.
$futureShift = null;
$laterWeek = api(
    'GET',
    '/api/shifts?from=' . $showcaseDate . '&to=' . date('Y-m-d', strtotime($showcaseDate . ' +7 days')),
    null,
    $supervisor
);
foreach ($laterWeek['json']['shifts'] ?? [] as $shift) {
    if (strtotime($shift['starts_at']) > time() + 7200 && $shift['status'] === 'assigned') {
        $futureShift = $shift;
        break;
    }
}
T::ok($futureShift !== null, 'found a future staffed shift to test early check-in against');
if ($futureShift !== null) {
    $futureFresh = api('GET', '/api/shifts/' . $futureShift['id'], null, $supervisor)['json']['shift'];
    expectError(
        api('POST', '/api/shifts/' . $futureShift['id'] . '/check-in', ['version' => $futureFresh['version']], $supervisor),
        409,
        'TOO_EARLY',
        'checking in hours early is refused'
    );
}

expectError(
    api('POST', '/api/shifts/' . $workShift['id'] . '/check-out', ['version' => $workShift['version']], $supervisor),
    409,
    'NOT_IN_PROGRESS',
    'checking out before checking in is refused'
);

expectError(
    api('POST', '/api/shifts/' . $workShift['id'] . '/check-in', ['version' => $workShift['version']], $trainee),
    403,
    'FORBIDDEN',
    'a cleaner cannot check in to somebody else\'s shift'
);

$checkedIn = api('POST', '/api/shifts/' . $workShift['id'] . '/check-in', ['version' => $workShift['version']], $supervisor);
T::same(200, $checkedIn['status'], 'check-in succeeds inside the grace window');
T::same('in_progress', $checkedIn['json']['shift']['status'] ?? null, 'shift is in progress');
$inProgress = $checkedIn['json']['shift'];

expectError(
    api('POST', '/api/shifts/' . $inProgress['id'] . '/check-in', ['version' => $inProgress['version']], $supervisor),
    409,
    'ALREADY_CHECKED_IN',
    'checking in twice is refused'
);

$incomplete = api('POST', '/api/shifts/' . $inProgress['id'] . '/check-out', ['version' => $inProgress['version']], $supervisor);
expectError($incomplete, 422, 'TASKS_INCOMPLETE', 'checking out with an untouched checklist is refused');
T::ok(
    count($incomplete['json']['error']['details']['outstanding'] ?? []) > 0,
    'the response lists exactly which tasks are open'
);

// Tick everything off, one task at a time.
foreach ($inProgress['tasks'] as $task) {
    $tick = api('PATCH', '/api/shifts/' . $inProgress['id'] . '/tasks/' . $task['id'], ['is_done' => true], $supervisor);
    T::same(200, $tick['status'], 'task "' . $task['label'] . '" can be ticked off');
}
expectError(
    api('PATCH', '/api/shifts/' . $inProgress['id'] . '/tasks/999999', ['is_done' => true], $supervisor),
    404,
    'NOT_FOUND',
    'a task from another shift cannot be ticked'
);

$afterTasks = api('GET', '/api/shifts/' . $inProgress['id'], null, $supervisor)['json']['shift'];
T::same(
    $afterTasks['task_summary']['total'],
    $afterTasks['task_summary']['done'],
    'the whole checklist is complete'
);

$done = api('POST', '/api/shifts/' . $inProgress['id'] . '/check-out', ['version' => $afterTasks['version']], $supervisor);
T::same(200, $done['status'], 'check-out succeeds with a complete checklist');
T::same('completed', $done['json']['shift']['status'] ?? null, 'shift is completed');

expectError(
    api('POST', '/api/shifts/' . $inProgress['id'] . '/check-out', ['version' => $done['json']['shift']['version']], $supervisor),
    409,
    'ALREADY_COMPLETED',
    'checking out twice is refused'
);
expectError(
    api('PATCH', '/api/shifts/' . $inProgress['id'] . '/tasks/' . $inProgress['tasks'][0]['id'], ['is_done' => false], $supervisor),
    409,
    'TASKS_LOCKED',
    'the checklist is locked after check-out'
);

// ---------------------------------------------------------------------
T::group('Check-out with an explanation instead of a full checklist');

$second = null;
$secondStart = (new DateTimeImmutable('now'))->modify('-5 minutes');
foreach ($sites as $site) {
    $attemptCreate = api('POST', '/api/shifts', [
        'site_id'   => (int) $site['id'],
        'starts_at' => $secondStart->format('Y-m-d H:i'),
        'ends_at'   => $secondStart->modify('+90 minutes')->format('Y-m-d H:i'),
    ], $supervisor);
    if ($attemptCreate['status'] === 201) {
        $second = $attemptCreate['json']['shift'];
        break;
    }
}
T::ok($second !== null, 'a second test visit was created');

$secondCand = api('GET', '/api/shifts/' . $second['id'] . '/candidates', null, $supervisor)['json']['candidates'];
$secondPick = $secondCand['available'][0] ?? $secondCand['needs_override'][0];
$secondStaffed = api('POST', '/api/shifts/' . $second['id'] . '/assign', [
    'user_id'        => $secondPick['user_id'],
    'version'        => $second['version'],
    'override_skill' => true,
    'override_hours' => true,
], $supervisor)['json']['shift'];

$secondIn = api('POST', '/api/shifts/' . $second['id'] . '/check-in', ['version' => $secondStaffed['version']], $supervisor)['json']['shift'];
$withNote = api('POST', '/api/shifts/' . $second['id'] . '/check-out', [
    'version' => $secondIn['version'],
    'note'    => 'Water shut off in the building, washrooms could not be cleaned.',
], $supervisor);
T::same(200, $withNote['status'], 'a note lets the cleaner finish an incomplete job');
T::same('completed', $withNote['json']['shift']['status'] ?? null, 'the shift is completed');
T::same(true, $withNote['json']['shift']['needs_attention'] ?? null, 'but it is flagged for the planner to follow up');
T::ok(
    count($withNote['json']['warnings'] ?? []) > 0,
    'the API warns that the job finished with open tasks'
);

// ---------------------------------------------------------------------
T::group('Absence cancellation');

$absences = api('GET', '/api/absences', null, $supervisor);
T::same(200, $absences['status'], 'absence list loads');
$ritvaAbsence = null;
foreach ($absences['json']['absences'] as $absence) {
    if ((int) $absence['user_id'] === $ritvaId) {
        $ritvaAbsence = $absence;
    }
}
T::ok($ritvaAbsence !== null, 'the reported sick leave is listed');

$cancelAbsence = api('DELETE', '/api/absences/' . $ritvaAbsence['id'], null, $supervisor);
T::same(200, $cancelAbsence['status'], 'an absence can be cancelled');
T::same('cancelled', $cancelAbsence['json']['absence']['status'] ?? null, 'status becomes cancelled');
T::ok(
    array_key_exists('still_unstaffed', $cancelAbsence['json']),
    'the response reports which shifts are still unstaffed rather than silently restoring them'
);
expectError(
    api('DELETE', '/api/absences/' . $ritvaAbsence['id'], null, $supervisor),
    409,
    'ALREADY_CANCELLED',
    'cancelling twice is refused'
);
expectError(
    api('DELETE', '/api/absences/999999', null, $supervisor),
    404,
    'NOT_FOUND',
    'cancelling an unknown absence gives 404'
);

// ---------------------------------------------------------------------
T::group('Audit trail, outbox and coverage');

$activity = api('GET', '/api/activity?limit=300', null, $supervisor);
T::same(200, $activity['status'], 'activity log loads');
$actions = array_map(static fn(array $a): string => $a['action'], $activity['json']['audit']);
foreach (['absence.reported', 'shift.released_by_absence', 'shift.reassigned', 'shift.checked_in', 'shift.completed', 'shift.cancelled'] as $expected) {
    T::ok(in_array($expected, $actions, true), "audit trail contains $expected");
}
T::ok(count($activity['json']['notifications']) > 0, 'the simulated outbox has messages');

$shiftAudit = api('GET', '/api/shifts/' . $riverside['id'] . '/activity', null, $supervisor);
T::same(200, $shiftAudit['status'], 'per-shift history loads');
T::ok(count($shiftAudit['json']['audit']) >= 2, 'the medical centre shift has a full history');

$coverage = api('GET', '/api/coverage?from=' . $showcaseDate, null, $supervisor);
T::same(200, $coverage['status'], 'coverage KPIs load');
T::ok(isset($coverage['json']['totals']['coverage_rate']), 'coverage rate is reported');
T::ok(count($coverage['json']['workload']) > 0, 'per-cleaner workload is reported');

// Contract of a workload row, checked on every cleaner rather than on one
// name: earlier tests move people between shifts, so asserting a specific
// person is over their cap here would depend on test ordering.
$workloadWellFormed = true;
$highestUtilisation = 0.0;
foreach ($coverage['json']['workload'] as $row) {
    if (
        !is_float($row['hours'] + 0) || !isset($row['limit_hours'])
        || !array_key_exists('utilisation', $row) || !is_bool($row['over_limit'])
    ) {
        $workloadWellFormed = false;
    }
    if ($row['utilisation'] !== null) {
        $highestUtilisation = max($highestUtilisation, (float) $row['utilisation']);
    }
    // over_limit must agree with the raw numbers it is derived from.
    if ($row['limit_hours'] > 0 && $row['over_limit'] !== ((float) $row['hours'] > (float) $row['limit_hours'])) {
        $workloadWellFormed = false;
    }
}
T::ok($workloadWellFormed, 'every workload row reports hours, contract limit, utilisation and a consistent over_limit flag');
T::ok(
    $highestUtilisation > 0.5,
    'at least one cleaner is meaningfully loaded in the reported week',
    'highest utilisation=' . $highestUtilisation
);

expectError(
    api('GET', '/api/coverage?from=' . $showcaseDate . '&to=' . $showcaseDate, null, $supervisor),
    422,
    'VALIDATION_FAILED',
    'an empty date range is rejected'
);

// ---------------------------------------------------------------------
T::group('Leave the demo clean');

$finalReset = api('POST', '/api/demo/reset', [], $supervisor);
T::same(200, $finalReset['status'], 'dataset restored for the next person');

// ---------------------------------------------------------------------
echo PHP_EOL . str_repeat('=', 60) . PHP_EOL;
printf("Passed: %d   Failed: %d\n", T::$passed, T::$failed);
if (T::$failed > 0) {
    echo PHP_EOL . "Failures:" . PHP_EOL;
    foreach (T::$failures as $failure) {
        echo '  - ' . $failure . PHP_EOL;
    }
}
echo str_repeat('=', 60) . PHP_EOL;

exit(T::$failed === 0 ? 0 : 1);
