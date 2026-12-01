<?php

declare(strict_types=1);

namespace CleanShift\Demo;

use CleanShift\Database;
use DateTimeImmutable;

/**
 * Fictitious demo dataset.
 *
 * Everything here is invented: the company, the customer sites, the staff and
 * their phone numbers. E-mail addresses use the reserved `.example` TLD so
 * they cannot resolve or receive mail.
 *
 * Dates are generated relative to "today" (last week, this week, next week),
 * so the board is always populated no matter when the demo is started.
 *
 * The schedule is deliberately engineered, not random, so that the interesting
 * paths are reproducible on any day you run it:
 *
 *   - Riverside Medical Centre requires BOTH hygiene passport and biohazard
 *     training. On the showcase day the only three people who hold both are
 *     Ritva (assigned there), Satu (booked 08-12 elsewhere) and Leila
 *     (booked 07-11 elsewhere). Reporting Ritva sick therefore produces a
 *     shift with NO fully-qualified substitute - the OVERRIDE_REQUIRED path.
 *   - Her other shift that day (Granite Tower) has several clean candidates -
 *     the happy path.
 *   - Oskar Lind is a 15 h/week trainee already booked for 13 h, so almost
 *     any extra shift trips MAX_HOURS_EXCEEDED.
 */
final class Seeder
{
    public const DEMO_PASSWORD = 'demo1234';

    /** @var array<string,array{name:string,address:string,city:string,zone:string,access:string,contact:string,phone:string,skills:list<string>,tasks:list<string>}> */
    private const SITES = [
        'aurora' => [
            'name' => 'Aurora Office Park', 'address' => 'Valonkatu 12', 'city' => 'Tampere',
            'zone' => 'central', 'access' => 'Key safe by the loading bay, code from the planner',
            'contact' => 'Riikka Aalto', 'phone' => '+358 40 000 0101',
            'skills' => [],
            'tasks' => ['Entrance and lobby floors', 'Desks and meeting rooms', 'Washrooms', 'Kitchen and dishwasher', 'Waste and recycling'],
        ],
        'birch' => [
            'name' => 'Birch Lane Dental', 'address' => 'Koivukuja 3', 'city' => 'Tampere',
            'zone' => 'north', 'access' => 'Staff entrance, badge required',
            'contact' => 'Dr. Olli Rinne', 'phone' => '+358 40 000 0102',
            'skills' => ['hygiene_passport'],
            'tasks' => ['Treatment rooms (disinfect)', 'Waiting room', 'Washrooms', 'Instrument area wipe-down', 'Clinical waste out'],
        ],
        'harbour' => [
            'name' => 'Harbour View Hotel', 'address' => 'Satamatie 8', 'city' => 'Tampere',
            'zone' => 'harbour', 'access' => 'Report to night reception on arrival',
            'contact' => 'Jari Kallio', 'phone' => '+358 40 000 0103',
            'skills' => ['floor_machine'],
            'tasks' => ['Lobby and reception', 'Lifts and stairwells', 'Public washrooms', 'Breakfast area', 'Machine-scrub corridor floors'],
        ],
        'northside' => [
            'name' => 'Northside Primary School', 'address' => 'Pohjoiskatu 44', 'city' => 'Tampere',
            'zone' => 'north', 'access' => 'Caretaker opens at 15:45',
            'contact' => 'Eeva Salminen', 'phone' => '+358 40 000 0104',
            'skills' => [],
            'tasks' => ['Classrooms 1-6', 'Corridors and lockers', 'Washrooms', 'Gym hall', 'Waste out'],
        ],
        'lakeside' => [
            'name' => 'Lakeside Gym', 'address' => 'Rantapolku 5', 'city' => 'Tampere',
            'zone' => 'west', 'access' => 'Last customer out at 20:00, alarm on exit',
            'contact' => 'Teemu Haka', 'phone' => '+358 40 000 0105',
            'skills' => ['floor_machine'],
            'tasks' => ['Changing rooms', 'Showers (disinfect)', 'Gym floor and equipment wipe', 'Mirrors and glass', 'Waste out'],
        ],
        'riverside' => [
            'name' => 'Riverside Medical Centre', 'address' => 'Jokirannantie 21', 'city' => 'Tampere',
            'zone' => 'central', 'access' => 'Side door B, clinical waste route via basement',
            'contact' => 'Dr. Maria Pohja', 'phone' => '+358 40 000 0106',
            'skills' => ['hygiene_passport', 'biohazard'],
            'tasks' => ['Consultation rooms (disinfect)', 'Reception and waiting area', 'Washrooms', 'Clinical waste handling', 'Floor disinfection'],
        ],
        'granite' => [
            'name' => 'Granite Tower Offices', 'address' => 'Graniittikatu 1', 'city' => 'Tampere',
            'zone' => 'central', 'access' => 'Alarm must be set on exit - code holders only',
            'contact' => 'Sami Vuori', 'phone' => '+358 40 000 0107',
            'skills' => ['alarm_code'],
            'tasks' => ['Floors 1-3 offices', 'Meeting rooms', 'Washrooms', 'Kitchenettes', 'Set alarm on exit'],
        ],
        'meadow' => [
            'name' => 'Meadow Daycare', 'address' => 'Niittytie 9', 'city' => 'Tampere',
            'zone' => 'west', 'access' => 'Gate code changes monthly, ask the planner',
            'contact' => 'Paula Niemi', 'phone' => '+358 40 000 0108',
            'skills' => ['hygiene_passport'],
            'tasks' => ['Play rooms', 'Nap room', 'Child washrooms', 'Kitchen area', 'Toy surface disinfection'],
        ],
        'station' => [
            'name' => 'Station Road Retail', 'address' => 'Asemakatu 30', 'city' => 'Tampere',
            'zone' => 'central', 'access' => 'Staff door at the rear, after closing only',
            'contact' => 'Heidi Lampi', 'phone' => '+358 40 000 0109',
            'skills' => [],
            'tasks' => ['Shop floor', 'Fitting rooms', 'Staff room', 'Washrooms', 'Waste and cardboard'],
        ],
        'willow' => [
            'name' => 'Willow Care Home', 'address' => 'Pajutie 6', 'city' => 'Tampere',
            'zone' => 'north', 'access' => 'Quiet hours before 08:00, residents sleeping',
            'contact' => 'Anneli Hakala', 'phone' => '+358 40 000 0110',
            'skills' => ['hygiene_passport', 'biohazard'],
            'tasks' => ['Resident rooms (common areas)', 'Dining room', 'Washrooms and bathing room', 'Laundry area', 'Clinical waste out'],
        ],
    ];

    /** @var array<string,array{code:string,name:string}> */
    private const SKILLS = [
        'hygiene_passport' => ['code' => 'hygiene_passport', 'name' => 'Hygiene passport'],
        'biohazard'        => ['code' => 'biohazard',        'name' => 'Clinical / biohazard waste'],
        'floor_machine'    => ['code' => 'floor_machine',    'name' => 'Floor machine licence'],
        'alarm_code'       => ['code' => 'alarm_code',       'name' => 'Alarm and key handling'],
        'window_work'      => ['code' => 'window_work',      'name' => 'Window work at height'],
    ];

    /** @var array<string,array{name:string,role:string,hours:float,city:string,phone:string,skills:list<string>}> */
    private const STAFF = [
        'hanna' => [
            'name' => 'Hanna Koskinen', 'role' => 'supervisor', 'hours' => 38.0, 'city' => 'Tampere',
            'phone' => '+358 40 000 0201', 'skills' => ['hygiene_passport', 'alarm_code'],
        ],
        'petri' => [
            'name' => 'Petri Rantala', 'role' => 'supervisor', 'hours' => 38.0, 'city' => 'Tampere',
            'phone' => '+358 40 000 0202', 'skills' => ['alarm_code'],
        ],
        'aino'   => ['name' => 'Aino Virtanen',  'role' => 'cleaner', 'hours' => 38.0, 'city' => 'Tampere',  'phone' => '+358 40 000 0301', 'skills' => ['hygiene_passport', 'alarm_code']],
        'mikko'  => ['name' => 'Mikko Laine',    'role' => 'cleaner', 'hours' => 38.0, 'city' => 'Tampere',  'phone' => '+358 40 000 0302', 'skills' => ['floor_machine', 'alarm_code']],
        'satu'   => ['name' => 'Satu Korhonen',  'role' => 'cleaner', 'hours' => 30.0, 'city' => 'Nokia',    'phone' => '+358 40 000 0303', 'skills' => ['hygiene_passport', 'biohazard']],
        'jonas'  => ['name' => 'Jonas Berg',     'role' => 'cleaner', 'hours' => 38.0, 'city' => 'Tampere',  'phone' => '+358 40 000 0304', 'skills' => ['floor_machine', 'window_work']],
        'elina'  => ['name' => 'Elina Makinen',  'role' => 'cleaner', 'hours' => 20.0, 'city' => 'Pirkkala', 'phone' => '+358 40 000 0305', 'skills' => ['hygiene_passport']],
        'pavel'  => ['name' => 'Pavel Novak',    'role' => 'cleaner', 'hours' => 38.0, 'city' => 'Tampere',  'phone' => '+358 40 000 0306', 'skills' => ['alarm_code', 'floor_machine']],
        'leila'  => ['name' => 'Leila Hassan',   'role' => 'cleaner', 'hours' => 25.0, 'city' => 'Tampere',  'phone' => '+358 40 000 0307', 'skills' => ['hygiene_passport', 'biohazard', 'alarm_code']],
        'tomas'  => ['name' => 'Tomas Nieminen', 'role' => 'cleaner', 'hours' => 38.0, 'city' => 'Ylojarvi', 'phone' => '+358 40 000 0308', 'skills' => ['window_work']],
        'marju'  => ['name' => 'Marju Tamm',     'role' => 'cleaner', 'hours' => 30.0, 'city' => 'Tampere',  'phone' => '+358 40 000 0309', 'skills' => ['hygiene_passport', 'alarm_code']],
        'oskar'  => ['name' => 'Oskar Lind',     'role' => 'cleaner', 'hours' => 15.0, 'city' => 'Tampere',  'phone' => '+358 40 000 0310', 'skills' => []],
        'ritva'  => ['name' => 'Ritva Salo',     'role' => 'cleaner', 'hours' => 38.0, 'city' => 'Tampere',  'phone' => '+358 40 000 0311', 'skills' => ['hygiene_passport', 'biohazard', 'floor_machine', 'alarm_code']],
        'dmitri' => ['name' => 'Dmitri Volkov',  'role' => 'cleaner', 'hours' => 38.0, 'city' => 'Tampere',  'phone' => '+358 40 000 0312', 'skills' => ['floor_machine', 'window_work', 'alarm_code']],
    ];

    /**
     * Recurring contracts: [site, ISO weekdays (1=Mon), start time, minutes, cleaner].
     *
     * @var list<array{0:string,1:list<int>,2:string,3:int,4:string}>
     */
    private const CONTRACTS = [
        ['aurora',    [1, 3, 5],       '17:00', 180, 'aino'],
        ['aurora',    [2, 4],          '17:00', 180, 'marju'],
        ['aurora',    [6],             '10:00', 300, 'pavel'],
        ['birch',     [1, 2, 3, 4, 5], '07:00', 240, 'leila'],
        ['harbour',   [1, 2, 3, 4, 5], '06:00', 240, 'dmitri'],
        ['harbour',   [6],             '06:00', 240, 'oskar'],
        ['northside', [1, 3, 5],       '16:00', 180, 'oskar'],
        ['northside', [2, 4],          '16:00', 180, 'tomas'],
        ['lakeside',  [2, 4, 6],       '20:00', 120, 'mikko'],
        ['riverside', [1, 2, 3, 4, 5], '08:00', 180, 'ritva'],
        ['granite',   [1, 2, 3, 4, 5], '13:00', 180, 'ritva'],
        ['meadow',    [1, 2, 3, 4, 5], '18:00', 120, 'elina'],
        ['station',   [1, 2, 3, 4, 5], '21:00', 120, 'jonas'],
        ['station',   [6],             '10:00', 180, 'pavel'],
        ['willow',    [1, 2, 3, 4, 5], '08:00', 240, 'satu'],
    ];

    /**
     * Wipe and refill the demo tables.
     *
     * Uses DELETE rather than TRUNCATE so the whole reset is one transaction -
     * TRUNCATE would force an implicit commit and could leave the demo
     * half-seeded if anything failed partway.
     *
     * @return array<string,mixed> summary for the CLI / API response
     */
    public static function run(): array
    {
        return Database::transaction(static function (): array {
            foreach (
                ['audit_log', 'notifications', 'shift_tasks', 'shifts', 'absences',
                    'site_skills', 'user_skills', 'sites', 'users', 'skills'] as $table
            ) {
                Database::run("DELETE FROM $table");
            }

            $skillIds = self::insertSkills();
            $userIds = self::insertStaff($skillIds);
            $siteIds = self::insertSites($skillIds);
            $counts = self::insertSchedule($siteIds, $userIds);
            self::insertAbsences($userIds);
            self::applyAbsenceConsistency();
            self::seedActivity($userIds);

            return [
                'skills'        => count($skillIds),
                'users'         => count($userIds),
                'sites'         => count($siteIds),
                'shifts'        => $counts['shifts'],
                'tasks'         => $counts['tasks'],
                'showcase_date' => self::showcaseDay()->format('Y-m-d'),
                'password'      => self::DEMO_PASSWORD,
            ];
        });
    }

    /** @return array<string,int> */
    private static function insertSkills(): array
    {
        $ids = [];
        foreach (self::SKILLS as $key => $skill) {
            Database::run('INSERT INTO skills (code, name) VALUES (?, ?)', [$skill['code'], $skill['name']]);
            $ids[$key] = Database::lastInsertId();
        }
        return $ids;
    }

    /**
     * @param array<string,int> $skillIds
     * @return array<string,int>
     */
    private static function insertStaff(array $skillIds): array
    {
        $hash = password_hash(self::DEMO_PASSWORD, PASSWORD_DEFAULT);
        $ids = [];

        foreach (self::STAFF as $key => $person) {
            Database::run(
                'INSERT INTO users (full_name, email, role, password_hash, phone, weekly_max_hours, home_city, is_active)
                 VALUES (?, ?, ?, ?, ?, ?, ?, 1)',
                [
                    $person['name'],
                    $key . '@cleanshift.example',
                    $person['role'],
                    $hash,
                    $person['phone'],
                    $person['hours'],
                    $person['city'],
                ]
            );
            $userId = Database::lastInsertId();
            $ids[$key] = $userId;

            foreach ($person['skills'] as $skillKey) {
                Database::run(
                    'INSERT INTO user_skills (user_id, skill_id) VALUES (?, ?)',
                    [$userId, $skillIds[$skillKey]]
                );
            }
        }

        // One inactive leaver, so the UI has to cope with staff who must never
        // be offered as a substitute.
        Database::run(
            'INSERT INTO users (full_name, email, role, password_hash, phone, weekly_max_hours, home_city, is_active)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0)',
            ['Veera Laakso', 'veera@cleanshift.example', 'cleaner', $hash, '+358 40 000 0313', 38.0, 'Tampere']
        );
        $ids['veera'] = Database::lastInsertId();

        return $ids;
    }

    /**
     * @param array<string,int> $skillIds
     * @return array<string,int>
     */
    private static function insertSites(array $skillIds): array
    {
        $ids = [];
        foreach (self::SITES as $key => $site) {
            Database::run(
                'INSERT INTO sites (name, address, city, travel_zone, access_info, contact_name, contact_phone, is_active)
                 VALUES (?, ?, ?, ?, ?, ?, ?, 1)',
                [
                    $site['name'], $site['address'], $site['city'], $site['zone'],
                    $site['access'], $site['contact'], $site['phone'],
                ]
            );
            $siteId = Database::lastInsertId();
            $ids[$key] = $siteId;

            foreach ($site['skills'] as $skillKey) {
                Database::run(
                    'INSERT INTO site_skills (site_id, skill_id) VALUES (?, ?)',
                    [$siteId, $skillIds[$skillKey]]
                );
            }
        }
        return $ids;
    }

    /**
     * Generate last week, this week and next week from the recurring
     * contracts, then apply the hand-picked exceptions.
     *
     * @param array<string,int> $siteIds
     * @param array<string,int> $userIds
     * @return array{shifts:int,tasks:int}
     */
    private static function insertSchedule(array $siteIds, array $userIds): array
    {
        $now = new DateTimeImmutable('now');
        $thisMonday = new DateTimeImmutable('monday this week 00:00');
        $shiftCount = 0;
        $taskCount = 0;

        // shiftIndex['siteKey|Y-m-d'] = shift id, used by the exception pass.
        $shiftIndex = [];

        foreach ([-7, 0, 7] as $weekOffset) {
            $weekStart = $thisMonday->modify(sprintf('%+d days', $weekOffset));

            foreach (self::CONTRACTS as [$siteKey, $weekdays, $startTime, $minutes, $cleanerKey]) {
                foreach ($weekdays as $weekday) {
                    [$hour, $minute] = array_map('intval', explode(':', $startTime));
                    $startsAt = $weekStart->modify('+' . ($weekday - 1) . ' days')->setTime($hour, $minute);
                    $endsAt = $startsAt->modify("+$minutes minutes");

                    $isPast = $endsAt <= $now;
                    $isRunning = $startsAt <= $now && $endsAt > $now;

                    $status = $isPast ? 'completed' : ($isRunning ? 'in_progress' : 'assigned');
                    $checkedIn = null;
                    $checkedOut = null;
                    if ($isPast || $isRunning) {
                        // Deterministic jitter so repeated seeds look identical.
                        $jitter = (($shiftCount * 7) % 9) - 2;
                        $checkedIn = $startsAt->modify(sprintf('%+d minutes', $jitter))->format('Y-m-d H:i:s');
                    }
                    if ($isPast) {
                        $checkedOut = $endsAt->modify(sprintf('-%d minutes', ($shiftCount * 3) % 7))->format('Y-m-d H:i:s');
                    }

                    Database::run(
                        'INSERT INTO shifts (site_id, assigned_user_id, starts_at, ends_at, status,
                                             instructions, needs_attention, checked_in_at, checked_out_at)
                         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)',
                        [
                            $siteIds[$siteKey],
                            $userIds[$cleanerKey],
                            $startsAt->format('Y-m-d H:i:s'),
                            $endsAt->format('Y-m-d H:i:s'),
                            $status,
                            null,
                            $checkedIn,
                            $checkedOut,
                        ]
                    );
                    $shiftId = Database::lastInsertId();
                    $shiftIndex[$siteKey . '|' . $startsAt->format('Y-m-d')] = $shiftId;
                    $shiftCount++;

                    // Checklist: fully done when completed, partly done when running.
                    $labels = self::SITES[$siteKey]['tasks'];
                    foreach (array_values($labels) as $i => $label) {
                        $done = $isPast || ($isRunning && $i < 2);
                        Database::run(
                            'INSERT INTO shift_tasks (shift_id, label, is_done, done_at, sort_order) VALUES (?, ?, ?, ?, ?)',
                            [
                                $shiftId,
                                $label,
                                $done ? 1 : 0,
                                $done ? $startsAt->modify('+' . (10 + $i * 12) . ' minutes')->format('Y-m-d H:i:s') : null,
                                $i,
                            ]
                        );
                        $taskCount++;
                    }
                }
            }
        }

        self::applyScheduleExceptions($shiftIndex, $thisMonday);

        return ['shifts' => $shiftCount, 'tasks' => $taskCount];
    }

    /**
     * The hand-placed "real life happened" states that make the demo worth
     * clicking through.
     *
     * @param array<string,int> $shiftIndex
     */
    private static function applyScheduleExceptions(array $shiftIndex, DateTimeImmutable $thisMonday): void
    {
        $lastWeek = $thisMonday->modify('-7 days');

        // 1. A job nobody turned up to last Thursday.
        $missedKey = 'lakeside|' . $lastWeek->modify('+3 days')->format('Y-m-d');
        if (isset($shiftIndex[$missedKey])) {
            $id = $shiftIndex[$missedKey];
            Database::run(
                "UPDATE shifts
                    SET status = 'missed', needs_attention = 1, checked_in_at = NULL,
                        checked_out_at = NULL, completion_note = 'No check-in recorded. Customer called to complain.'
                  WHERE id = ?",
                [$id]
            );
            Database::run('UPDATE shift_tasks SET is_done = 0, done_at = NULL WHERE shift_id = ?', [$id]);
        }

        // 2. A job finished with something left undone, plus the explanation.
        $partialKey = 'station|' . $lastWeek->modify('+2 days')->format('Y-m-d');
        if (isset($shiftIndex[$partialKey])) {
            $id = $shiftIndex[$partialKey];
            Database::run(
                "UPDATE shifts
                    SET needs_attention = 1,
                        completion_note = 'Fitting rooms still full of stock at closing - could not reach the floor.'
                  WHERE id = ?",
                [$id]
            );
            Database::run(
                "UPDATE shift_tasks SET is_done = 0, done_at = NULL
                  WHERE shift_id = ? AND label = 'Fitting rooms'",
                [$id]
            );
        }

        // 3. Two open shifts the day after the showcase day, so the planner
        //    lands on a board that already needs attention.
        $openDay = self::showcaseDay()->modify('+1 day');
        if ((int) $openDay->format('N') > 5) {
            $openDay = $openDay->modify('next monday');
        }
        foreach (['aurora', 'meadow'] as $siteKey) {
            $key = $siteKey . '|' . $openDay->format('Y-m-d');
            if (isset($shiftIndex[$key])) {
                Database::run(
                    "UPDATE shifts
                        SET assigned_user_id = NULL, status = 'unassigned', needs_attention = 1,
                            checked_in_at = NULL, checked_out_at = NULL
                      WHERE id = ? AND ends_at > NOW()",
                    [$shiftIndex[$key]]
                );
            }
        }

        // 4. A note on the showcase day's medical-centre visit, because it is
        //    the one a tester is steered towards.
        $showcaseKey = 'riverside|' . self::showcaseDay()->format('Y-m-d');
        if (isset($shiftIndex[$showcaseKey])) {
            Database::run(
                "UPDATE shifts SET instructions = 'Vaccination clinic running - rooms 2 and 3 must be done last.'
                  WHERE id = ?",
                [$shiftIndex[$showcaseKey]]
            );
        }
    }

    /** @param array<string,int> $userIds */
    private static function insertAbsences(array $userIds): void
    {
        $nextMonday = new DateTimeImmutable('monday next week 00:00');
        $today = new DateTimeImmutable('today');

        // A planned holiday next week.
        Database::run(
            'INSERT INTO absences (user_id, reason, starts_at, ends_at, status, note, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?)',
            [
                $userIds['jonas'],
                'vacation',
                $nextMonday->format('Y-m-d H:i:s'),
                $nextMonday->modify('+3 days')->format('Y-m-d H:i:s'),
                'active',
                'Approved in October',
                $userIds['hanna'],
            ]
        );

        // Someone already off sick today, so the board opens with a live gap.
        Database::run(
            'INSERT INTO absences (user_id, reason, starts_at, ends_at, status, note, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?)',
            [
                $userIds['elina'],
                'sick',
                $today->format('Y-m-d H:i:s'),
                $today->modify('+1 day')->format('Y-m-d H:i:s'),
                'active',
                'Called in at 06:10',
                $userIds['hanna'],
            ]
        );
    }

    /**
     * Keep the seeded plan consistent with the seeded absences: nobody may be
     * booked during their own absence. This mirrors exactly what the live
     * workflow does, so the dataset cannot start out violating its own rules.
     */
    private static function applyAbsenceConsistency(): void
    {
        $clashes = Database::all(
            "SELECT s.id
               FROM shifts s
               JOIN absences a ON a.user_id = s.assigned_user_id AND a.status = 'active'
              WHERE s.starts_at < a.ends_at AND s.ends_at > a.starts_at
                AND s.status IN ('assigned','in_progress')"
        );

        foreach ($clashes as $row) {
            Database::run(
                "UPDATE shifts
                    SET assigned_user_id = NULL, status = 'unassigned', needs_attention = 1,
                        checked_in_at = NULL, checked_out_at = NULL
                  WHERE id = ?",
                [(int) $row['id']]
            );
        }
    }

    /**
     * A couple of log lines and outbox entries so the Activity page is not
     * empty on first load.
     *
     * @param array<string,int> $userIds
     */
    private static function seedActivity(array $userIds): void
    {
        Database::run(
            'INSERT INTO audit_log (entity_type, entity_id, action, actor_user_id, actor_label, summary, payload, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [
                'system', null, 'demo.seeded', $userIds['hanna'], 'Hanna Koskinen',
                'Demo dataset generated (fictitious data, no real customers or staff)',
                json_encode(['source' => 'Seeder']),
                date('Y-m-d H:i:s'),
            ]
        );

        $unstaffed = Database::all(
            "SELECT s.id, si.name, s.starts_at FROM shifts s JOIN sites si ON si.id = s.site_id
              WHERE s.status = 'unassigned' AND s.ends_at > NOW() ORDER BY s.starts_at LIMIT 5"
        );
        foreach ($unstaffed as $row) {
            Database::run(
                'INSERT INTO notifications (recipient_user_id, recipient_label, channel, subject, body, shift_id, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?)',
                [
                    null,
                    'Planning desk',
                    'push',
                    'Shift needs cover',
                    sprintf(
                        '%s on %s has no cleaner assigned.',
                        (string) $row['name'],
                        date('D j.n. H:i', strtotime((string) $row['starts_at']))
                    ),
                    (int) $row['id'],
                    date('Y-m-d H:i:s'),
                ]
            );
        }
    }

    /**
     * The day the demo steers testers towards: tomorrow, or next Monday when
     * tomorrow falls on a weekend (the engineered contracts are weekday-only).
     */
    public static function showcaseDay(): DateTimeImmutable
    {
        $day = new DateTimeImmutable('tomorrow');
        while ((int) $day->format('N') > 5) {
            $day = $day->modify('+1 day');
        }
        return $day;
    }

    /** @return list<array{email:string,role:string,name:string}> */
    public static function demoAccounts(): array
    {
        return [
            ['email' => 'hanna@cleanshift.example', 'role' => 'supervisor', 'name' => 'Hanna Koskinen'],
            ['email' => 'ritva@cleanshift.example', 'role' => 'cleaner',    'name' => 'Ritva Salo'],
            ['email' => 'oskar@cleanshift.example', 'role' => 'cleaner',    'name' => 'Oskar Lind'],
        ];
    }
}
