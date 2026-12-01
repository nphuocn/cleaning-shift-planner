<?php

declare(strict_types=1);

namespace CleanShift\Service;

use CleanShift\Database;
use DateTimeImmutable;

/**
 * The numbers the planner looks at first: is the week covered, who is
 * overloaded, and what still needs a decision.
 */
final class CoverageService
{
    /** @return array<string,mixed> */
    public static function forRange(DateTimeImmutable $from, DateTimeImmutable $to): array
    {
        $fromSql = $from->format('Y-m-d H:i:s');
        $toSql = $to->format('Y-m-d H:i:s');

        $statusRows = Database::all(
            'SELECT status, COUNT(*) AS n,
                    COALESCE(SUM(TIMESTAMPDIFF(MINUTE, starts_at, ends_at)), 0) AS minutes
               FROM shifts
              WHERE starts_at >= ? AND starts_at < ?
              GROUP BY status',
            [$fromSql, $toSql]
        );

        $byStatus = [
            'unassigned' => 0, 'assigned' => 0, 'in_progress' => 0,
            'completed'  => 0, 'missed'   => 0, 'cancelled'   => 0,
        ];
        $totalMinutes = 0;
        foreach ($statusRows as $row) {
            $byStatus[(string) $row['status']] = (int) $row['n'];
            if ((string) $row['status'] !== 'cancelled') {
                $totalMinutes += (int) $row['minutes'];
            }
        }

        $plannable = array_sum($byStatus) - $byStatus['cancelled'];
        $staffed = $byStatus['assigned'] + $byStatus['in_progress'] + $byStatus['completed'];

        $needsAttention = (int) Database::scalar(
            'SELECT COUNT(*) FROM shifts WHERE needs_attention = 1 AND starts_at >= ? AND starts_at < ?',
            [$fromSql, $toSql]
        );

        $openFuture = (int) Database::scalar(
            "SELECT COUNT(*) FROM shifts
              WHERE status = 'unassigned' AND ends_at > NOW() AND starts_at >= ? AND starts_at < ?",
            [$fromSql, $toSql]
        );

        $overdue = (int) Database::scalar(
            "SELECT COUNT(*) FROM shifts
              WHERE status IN ('unassigned','assigned') AND ends_at < NOW()
                AND starts_at >= ? AND starts_at < ?",
            [$fromSql, $toSql]
        );

        $workload = Database::all(
            "SELECT u.id, u.full_name, u.weekly_max_hours,
                    COALESCE(SUM(TIMESTAMPDIFF(MINUTE, s.starts_at, s.ends_at)), 0) AS minutes,
                    COUNT(s.id) AS shift_count
               FROM users u
          LEFT JOIN shifts s ON s.assigned_user_id = u.id
                            AND s.status IN ('assigned','in_progress','completed')
                            AND s.starts_at >= ? AND s.starts_at < ?
              WHERE u.role = 'cleaner' AND u.is_active = 1
              GROUP BY u.id, u.full_name, u.weekly_max_hours
              ORDER BY minutes DESC, u.full_name",
            [$fromSql, $toSql]
        );

        $workload = array_map(
            static function (array $row): array {
                $hours = round(((int) $row['minutes']) / 60, 2);
                $limit = round((float) $row['weekly_max_hours'], 2);
                return [
                    'user_id'      => (int) $row['id'],
                    'full_name'    => (string) $row['full_name'],
                    'hours'        => $hours,
                    'limit_hours'  => $limit,
                    'shift_count'  => (int) $row['shift_count'],
                    'utilisation'  => $limit > 0 ? round($hours / $limit, 3) : null,
                    'over_limit'   => $limit > 0 && $hours > $limit,
                ];
            },
            $workload
        );

        $absentNow = Database::all(
            "SELECT a.id, a.user_id, a.reason, a.starts_at, a.ends_at, u.full_name
               FROM absences a JOIN users u ON u.id = a.user_id
              WHERE a.status = 'active' AND a.starts_at < ? AND a.ends_at > ?
              ORDER BY a.starts_at",
            [$toSql, $fromSql]
        );

        return [
            'range' => ['from' => $from->format('Y-m-d'), 'to' => $to->format('Y-m-d')],
            'shifts_by_status' => $byStatus,
            'totals' => [
                'shifts'          => array_sum($byStatus),
                'plannable'       => $plannable,
                'staffed'         => $staffed,
                'planned_hours'   => round($totalMinutes / 60, 2),
                'coverage_rate'   => $plannable > 0 ? round($staffed / $plannable, 3) : null,
                'needs_attention' => $needsAttention,
                'open_future'     => $openFuture,
                'overdue'         => $overdue,
            ],
            'workload' => $workload,
            'absences_in_range' => array_map(
                static function (array $row): array {
                    $row['id'] = (int) $row['id'];
                    $row['user_id'] = (int) $row['user_id'];
                    return $row;
                },
                $absentNow
            ),
        ];
    }
}
