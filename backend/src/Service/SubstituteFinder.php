<?php

declare(strict_types=1);

namespace CleanShift\Service;

use CleanShift\Database;
use DateTimeImmutable;

/**
 * Turns "who can cover this shift?" into a ranked, explained list.
 *
 * Every active cleaner is run through the ConflictChecker and lands in one
 * of three buckets:
 *
 *   available      - no blockers at all, ranked best first
 *   needs_override - only soft rules fail; assignable if the supervisor says so
 *   blocked        - a hard rule fails; shown greyed out with the reason,
 *                    because "why can't I pick Mira?" is the question a
 *                    planner actually asks
 *
 * Ranking is intentionally simple and explainable - a planner has to be able
 * to disagree with it, so every point of the score comes back as text.
 */
final class SubstituteFinder
{
    /** Days of history that count as "knows this site". */
    private const FAMILIARITY_WINDOW_DAYS = 60;

    /**
     * @return array{
     *   available: list<array<string,mixed>>,
     *   needs_override: list<array<string,mixed>>,
     *   blocked: list<array<string,mixed>>
     * }
     */
    public static function forShift(array $shift): array
    {
        $startsAt = new DateTimeImmutable((string) $shift['starts_at']);
        $endsAt = new DateTimeImmutable((string) $shift['ends_at']);
        $siteId = (int) $shift['site_id'];
        $shiftId = (int) $shift['id'];
        $currentUserId = $shift['assigned_user_id'] !== null ? (int) $shift['assigned_user_id'] : null;

        $candidates = Database::all(
            "SELECT id, full_name, phone, home_city, weekly_max_hours
               FROM users
              WHERE role = 'cleaner' AND is_active = 1
              ORDER BY full_name"
        );

        $available = [];
        $needsOverride = [];
        $blocked = [];

        foreach ($candidates as $candidate) {
            $userId = (int) $candidate['id'];
            if ($currentUserId !== null && $userId === $currentUserId) {
                continue; // already on this shift; nothing to suggest
            }

            $findings = ConflictChecker::evaluate($userId, $startsAt, $endsAt, $siteId, $shiftId);

            $hard = ConflictChecker::withSeverity($findings, Rules::SEVERITY_HARD);
            $soft = ConflictChecker::withSeverity($findings, Rules::SEVERITY_SOFT);
            $info = ConflictChecker::withSeverity($findings, Rules::SEVERITY_INFO);

            $context = self::context($userId, $siteId, $startsAt, $endsAt, (float) $candidate['weekly_max_hours'], $shiftId);
            $entry = [
                'user_id'          => $userId,
                'full_name'        => (string) $candidate['full_name'],
                'phone'            => $candidate['phone'],
                'home_city'        => $candidate['home_city'],
                'week_hours'       => $context['week_hours'],
                'week_limit_hours' => $context['week_limit_hours'],
                'visits_last_60d'  => $context['visits'],
                'blockers'         => $hard,
                'warnings'         => array_merge($soft, $info),
                'required_overrides' => array_values(array_unique(array_map(
                    static fn(array $f): string => Rules::OVERRIDE_FOR_CODE[$f['code']] ?? 'override_other',
                    $soft
                ))),
            ];

            if ($hard !== []) {
                $entry['score'] = 0;
                $entry['reasons'] = array_map(static fn(array $f): string => $f['message'], $hard);
                $blocked[] = $entry;
                continue;
            }

            [$score, $reasons] = self::score($context, $soft, $info);
            $entry['score'] = $score;
            $entry['reasons'] = $reasons;

            if ($soft !== []) {
                $needsOverride[] = $entry;
            } else {
                $available[] = $entry;
            }
        }

        $byScore = static function (array $a, array $b): int {
            return $b['score'] <=> $a['score'] ?: strcmp((string) $a['full_name'], (string) $b['full_name']);
        };
        usort($available, $byScore);
        usort($needsOverride, $byScore);
        usort($blocked, static fn(array $a, array $b): int => strcmp((string) $a['full_name'], (string) $b['full_name']));

        return [
            'available'      => $available,
            'needs_override' => $needsOverride,
            'blocked'        => $blocked,
        ];
    }

    /**
     * Facts used both for ranking and for the explanation text.
     *
     * @return array{week_hours:float,week_limit_hours:float,headroom_hours:float,visits:int,shifts_that_day:int}
     */
    private static function context(
        int $userId,
        int $siteId,
        DateTimeImmutable $startsAt,
        DateTimeImmutable $endsAt,
        float $weeklyMaxHours,
        int $excludeShiftId
    ): array {
        $weekStart = ConflictChecker::weekStart($startsAt);
        $weekEnd = $weekStart->modify('+7 days');

        $bookedMinutes = (int) Database::scalar(
            "SELECT COALESCE(SUM(TIMESTAMPDIFF(MINUTE, starts_at, ends_at)), 0)
               FROM shifts
              WHERE assigned_user_id = ?
                AND status IN ('assigned','in_progress','completed')
                AND starts_at >= ? AND starts_at < ? AND id <> ?",
            [$userId, $weekStart->format('Y-m-d H:i:s'), $weekEnd->format('Y-m-d H:i:s'), $excludeShiftId]
        );

        $shiftMinutes = (int) round(($endsAt->getTimestamp() - $startsAt->getTimestamp()) / 60);

        $visits = (int) Database::scalar(
            "SELECT COUNT(*) FROM shifts
              WHERE assigned_user_id = ? AND site_id = ?
                AND status IN ('completed','assigned','in_progress')
                AND starts_at >= ? AND id <> ?",
            [
                $userId,
                $siteId,
                $startsAt->modify('-' . self::FAMILIARITY_WINDOW_DAYS . ' days')->format('Y-m-d H:i:s'),
                $excludeShiftId,
            ]
        );

        $shiftsThatDay = (int) Database::scalar(
            "SELECT COUNT(*) FROM shifts
              WHERE assigned_user_id = ? AND status IN ('assigned','in_progress','completed')
                AND DATE(starts_at) = ? AND id <> ?",
            [$userId, $startsAt->format('Y-m-d'), $excludeShiftId]
        );

        return [
            'week_hours'       => round(($bookedMinutes + $shiftMinutes) / 60, 2),
            'week_limit_hours' => round($weeklyMaxHours, 2),
            'headroom_hours'   => round($weeklyMaxHours - ($bookedMinutes + $shiftMinutes) / 60, 2),
            'visits'           => $visits,
            'shifts_that_day'  => $shiftsThatDay,
        ];
    }

    /**
     * @param array{week_hours:float,week_limit_hours:float,headroom_hours:float,visits:int,shifts_that_day:int} $context
     * @param list<array<string,mixed>> $soft
     * @param list<array<string,mixed>> $info
     * @return array{0:int,1:list<string>}
     */
    private static function score(array $context, array $soft, array $info): array
    {
        $score = 60;
        $reasons = [];

        if ($context['visits'] > 0) {
            $bonus = min(20, 8 + $context['visits'] * 2);
            $score += $bonus;
            $reasons[] = sprintf(
                'Has cleaned this site %d time%s recently',
                $context['visits'],
                $context['visits'] === 1 ? '' : 's'
            );
        } else {
            $reasons[] = 'New to this site';
        }

        // Prefer people with room left in their week, but do not reward
        // someone who is almost empty so heavily that familiarity never wins.
        if ($context['headroom_hours'] >= 8) {
            $score += 14;
            $reasons[] = sprintf('%.0f h still free this week', $context['headroom_hours']);
        } elseif ($context['headroom_hours'] >= 2) {
            $score += 8;
            $reasons[] = sprintf('%.1f h left this week', $context['headroom_hours']);
        } elseif ($context['headroom_hours'] >= 0) {
            $score += 2;
            $reasons[] = 'Close to their weekly limit';
        }

        if ($context['shifts_that_day'] === 0) {
            $score += 5;
            $reasons[] = 'Nothing else booked that day';
        }

        foreach ($info as $finding) {
            if ($finding['code'] === 'TIGHT_TRAVEL') {
                $score -= 12;
            }
            if ($finding['code'] === 'BUSY_DAY') {
                $score -= 6;
            }
            $reasons[] = (string) $finding['message'];
        }

        foreach ($soft as $finding) {
            $score -= 25;
            $reasons[] = (string) $finding['message'];
        }

        return [max(0, min(100, $score)), array_values($reasons)];
    }
}
