<?php

declare(strict_types=1);

namespace CleanShift\Service;

use CleanShift\Database;
use DateTimeImmutable;

/**
 * The planning rules engine.
 *
 * Given "put cleaner X on this shift", it returns every reason that is a
 * problem, each tagged with a severity:
 *
 *   hard -> physically impossible or forbidden; no override exists
 *   soft -> allowed, but the supervisor has to say so explicitly
 *   info -> worth knowing, never blocks
 *
 * The same engine backs both the candidate list (so the UI can rank and
 * explain) and the actual assign call (so a stale UI can never write an
 * invalid plan). That re-check on write is the important half: the browser
 * list may be seconds out of date.
 */
final class ConflictChecker
{
    /**
     * @return list<array{code:string,severity:string,message:string,data:array<string,mixed>}>
     */
    public static function evaluate(
        int $userId,
        DateTimeImmutable $startsAt,
        DateTimeImmutable $endsAt,
        int $siteId,
        ?int $excludeShiftId = null
    ): array {
        $findings = [];

        $user = Database::one(
            'SELECT id, full_name, role, is_active, weekly_max_hours FROM users WHERE id = ?',
            [$userId]
        );

        if ($user === null) {
            return [self::finding('USER_NOT_FOUND', Rules::SEVERITY_HARD, 'That person does not exist.')];
        }
        if ((int) $user['is_active'] !== 1) {
            $findings[] = self::finding(
                'USER_INACTIVE',
                Rules::SEVERITY_HARD,
                sprintf('%s is no longer an active employee.', $user['full_name'])
            );
        }
        if ($user['role'] !== 'cleaner' && $user['role'] !== 'supervisor') {
            $findings[] = self::finding('USER_ROLE_INVALID', Rules::SEVERITY_HARD, 'That person cannot be assigned to shifts.');
        }

        $start = $startsAt->format('Y-m-d H:i:s');
        $end = $endsAt->format('Y-m-d H:i:s');

        // --- hard: already off work ------------------------------------
        $absence = Database::one(
            "SELECT id, reason, starts_at, ends_at
               FROM absences
              WHERE user_id = ? AND status = 'active'
                AND starts_at < ? AND ends_at > ?
              ORDER BY starts_at LIMIT 1",
            [$userId, $end, $start]
        );
        if ($absence !== null) {
            $findings[] = self::finding(
                'ON_ABSENCE',
                Rules::SEVERITY_HARD,
                sprintf(
                    '%s is marked %s from %s to %s.',
                    $user['full_name'],
                    (string) $absence['reason'],
                    self::shortStamp((string) $absence['starts_at']),
                    self::shortStamp((string) $absence['ends_at'])
                ),
                ['absence_id' => (int) $absence['id'], 'reason' => $absence['reason']]
            );
        }

        // --- hard: cannot be in two places at once ---------------------
        $overlapSql = "SELECT s.id, s.starts_at, s.ends_at, si.name AS site_name
                         FROM shifts s
                         JOIN sites si ON si.id = s.site_id
                        WHERE s.assigned_user_id = ?
                          AND s.status IN ('assigned','in_progress')
                          AND s.starts_at < ? AND s.ends_at > ?";
        $overlapParams = [$userId, $end, $start];
        if ($excludeShiftId !== null) {
            $overlapSql .= ' AND s.id <> ?';
            $overlapParams[] = $excludeShiftId;
        }
        $overlapSql .= ' ORDER BY s.starts_at LIMIT 3';

        foreach (Database::all($overlapSql, $overlapParams) as $clash) {
            $findings[] = self::finding(
                'DOUBLE_BOOKED',
                Rules::SEVERITY_HARD,
                sprintf(
                    'Already booked at %s, %s-%s.',
                    (string) $clash['site_name'],
                    self::timeOnly((string) $clash['starts_at']),
                    self::timeOnly((string) $clash['ends_at'])
                ),
                ['shift_id' => (int) $clash['id'], 'site_name' => $clash['site_name']]
            );
        }

        // --- soft: site requires competences the cleaner lacks ---------
        $missingSkills = Database::all(
            'SELECT sk.id, sk.code, sk.name
               FROM site_skills ss
               JOIN skills sk ON sk.id = ss.skill_id
              WHERE ss.site_id = ?
                AND sk.id NOT IN (SELECT skill_id FROM user_skills WHERE user_id = ?)
              ORDER BY sk.name',
            [$siteId, $userId]
        );
        if ($missingSkills !== []) {
            $names = array_map(static fn(array $r): string => (string) $r['name'], $missingSkills);
            $findings[] = self::finding(
                'SKILL_MISMATCH',
                Rules::SEVERITY_SOFT,
                'Missing required training: ' . implode(', ', $names) . '.',
                ['missing_skills' => array_map(
                    static fn(array $r): array => ['code' => $r['code'], 'name' => $r['name']],
                    $missingSkills
                )]
            );
        }

        // --- soft: would blow through the weekly hour cap --------------
        $weekStart = self::weekStart($startsAt);
        $weekEnd = $weekStart->modify('+7 days');
        $bookedMinutesSql = "SELECT COALESCE(SUM(TIMESTAMPDIFF(MINUTE, s.starts_at, s.ends_at)), 0)
                               FROM shifts s
                              WHERE s.assigned_user_id = ?
                                AND s.status IN ('assigned','in_progress','completed')
                                AND s.starts_at >= ? AND s.starts_at < ?";
        $bookedParams = [$userId, $weekStart->format('Y-m-d H:i:s'), $weekEnd->format('Y-m-d H:i:s')];
        if ($excludeShiftId !== null) {
            $bookedMinutesSql .= ' AND s.id <> ?';
            $bookedParams[] = $excludeShiftId;
        }

        $bookedMinutes = (int) Database::scalar($bookedMinutesSql, $bookedParams);
        $shiftMinutes = (int) round(($endsAt->getTimestamp() - $startsAt->getTimestamp()) / 60);
        $capMinutes = (int) round(((float) $user['weekly_max_hours']) * 60);
        $totalMinutes = $bookedMinutes + $shiftMinutes;

        if ($capMinutes > 0 && $totalMinutes > $capMinutes) {
            $findings[] = self::finding(
                'MAX_HOURS_EXCEEDED',
                Rules::SEVERITY_SOFT,
                sprintf(
                    'Week would reach %s h, over the %s h contract limit.',
                    self::hours($totalMinutes),
                    self::hours($capMinutes)
                ),
                [
                    'booked_hours' => round($bookedMinutes / 60, 2),
                    'shift_hours'  => round($shiftMinutes / 60, 2),
                    'total_hours'  => round($totalMinutes / 60, 2),
                    'limit_hours'  => round($capMinutes / 60, 2),
                    'week_start'   => $weekStart->format('Y-m-d'),
                ]
            );
        }

        // --- info: not enough time to travel between jobs --------------
        $zone = (string) (Database::scalar('SELECT travel_zone FROM sites WHERE id = ?', [$siteId]) ?? 'central');
        foreach (self::travelWarnings($userId, $startsAt, $endsAt, $zone, $excludeShiftId) as $warning) {
            $findings[] = $warning;
        }

        // --- info: heavy day ------------------------------------------
        $sameDaySql = "SELECT COUNT(*) FROM shifts
                        WHERE assigned_user_id = ?
                          AND status IN ('assigned','in_progress','completed')
                          AND DATE(starts_at) = ?";
        $sameDayParams = [$userId, $startsAt->format('Y-m-d')];
        if ($excludeShiftId !== null) {
            $sameDaySql .= ' AND id <> ?';
            $sameDayParams[] = $excludeShiftId;
        }
        $sameDayCount = (int) Database::scalar($sameDaySql, $sameDayParams);
        if ($sameDayCount + 1 > Rules::BUSY_DAY_SHIFT_COUNT) {
            $findings[] = self::finding(
                'BUSY_DAY',
                Rules::SEVERITY_INFO,
                sprintf('Would be their %d%s job that day.', $sameDayCount + 1, self::ordinalSuffix($sameDayCount + 1)),
                ['shifts_that_day' => $sameDayCount + 1]
            );
        }

        return $findings;
    }

    /**
     * Looks at the nearest shift before and after the window and complains if
     * the gap is too small to physically get there.
     *
     * @return list<array{code:string,severity:string,message:string,data:array<string,mixed>}>
     */
    private static function travelWarnings(
        int $userId,
        DateTimeImmutable $startsAt,
        DateTimeImmutable $endsAt,
        string $zone,
        ?int $excludeShiftId
    ): array {
        $out = [];
        $exclude = $excludeShiftId !== null ? ' AND s.id <> ' . (int) $excludeShiftId : '';

        $before = Database::one(
            "SELECT s.id, s.ends_at, si.name AS site_name, si.travel_zone
               FROM shifts s JOIN sites si ON si.id = s.site_id
              WHERE s.assigned_user_id = ? AND s.status IN ('assigned','in_progress','completed')
                AND s.ends_at <= ? AND DATE(s.starts_at) = ?$exclude
              ORDER BY s.ends_at DESC LIMIT 1",
            [$userId, $startsAt->format('Y-m-d H:i:s'), $startsAt->format('Y-m-d')]
        );

        if ($before !== null) {
            $gap = (int) round(($startsAt->getTimestamp() - strtotime((string) $before['ends_at'])) / 60);
            $needed = ((string) $before['travel_zone'] === $zone)
                ? Rules::TRAVEL_BUFFER_SAME_ZONE
                : Rules::TRAVEL_BUFFER_CROSS_ZONE;
            if ($gap < $needed) {
                $out[] = self::finding(
                    'TIGHT_TRAVEL',
                    Rules::SEVERITY_INFO,
                    sprintf(
                        'Only %d min after %s (needs about %d min).',
                        max($gap, 0),
                        (string) $before['site_name'],
                        $needed
                    ),
                    ['gap_minutes' => $gap, 'needed_minutes' => $needed, 'direction' => 'before']
                );
            }
        }

        $after = Database::one(
            "SELECT s.id, s.starts_at, si.name AS site_name, si.travel_zone
               FROM shifts s JOIN sites si ON si.id = s.site_id
              WHERE s.assigned_user_id = ? AND s.status IN ('assigned','in_progress','completed')
                AND s.starts_at >= ? AND DATE(s.starts_at) = ?$exclude
              ORDER BY s.starts_at ASC LIMIT 1",
            [$userId, $endsAt->format('Y-m-d H:i:s'), $startsAt->format('Y-m-d')]
        );

        if ($after !== null) {
            $gap = (int) round((strtotime((string) $after['starts_at']) - $endsAt->getTimestamp()) / 60);
            $needed = ((string) $after['travel_zone'] === $zone)
                ? Rules::TRAVEL_BUFFER_SAME_ZONE
                : Rules::TRAVEL_BUFFER_CROSS_ZONE;
            if ($gap < $needed) {
                $out[] = self::finding(
                    'TIGHT_TRAVEL',
                    Rules::SEVERITY_INFO,
                    sprintf(
                        'Only %d min before %s (needs about %d min).',
                        max($gap, 0),
                        (string) $after['site_name'],
                        $needed
                    ),
                    ['gap_minutes' => $gap, 'needed_minutes' => $needed, 'direction' => 'after']
                );
            }
        }

        return $out;
    }

    /**
     * @param list<array{code:string,severity:string,message:string,data:array<string,mixed>}> $findings
     * @return list<array{code:string,severity:string,message:string,data:array<string,mixed>}>
     */
    public static function withSeverity(array $findings, string $severity): array
    {
        return array_values(array_filter($findings, static fn(array $f): bool => $f['severity'] === $severity));
    }

    /** Monday 00:00 of the week the given moment falls in. */
    public static function weekStart(DateTimeImmutable $moment): DateTimeImmutable
    {
        $daysFromMonday = ((int) $moment->format('N')) - 1;
        return $moment->setTime(0, 0)->modify("-$daysFromMonday days");
    }

    /** @param array<string,mixed> $data */
    private static function finding(string $code, string $severity, string $message, array $data = []): array
    {
        return ['code' => $code, 'severity' => $severity, 'message' => $message, 'data' => $data];
    }

    private static function hours(int $minutes): string
    {
        return rtrim(rtrim(number_format($minutes / 60, 1, '.', ''), '0'), '.');
    }

    private static function timeOnly(string $stamp): string
    {
        return date('H:i', strtotime($stamp));
    }

    private static function shortStamp(string $stamp): string
    {
        return date('D j.n. H:i', strtotime($stamp));
    }

    private static function ordinalSuffix(int $n): string
    {
        if ($n % 100 >= 11 && $n % 100 <= 13) {
            return 'th';
        }
        return ['th', 'st', 'nd', 'rd'][$n % 10] ?? 'th';
    }
}
