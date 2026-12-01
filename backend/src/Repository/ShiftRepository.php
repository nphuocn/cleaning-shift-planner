<?php

declare(strict_types=1);

namespace CleanShift\Repository;

use CleanShift\Database;
use CleanShift\Http\ApiException;
use CleanShift\Service\Rules;

/**
 * Reads shifts and shapes them into the JSON the UI consumes.
 *
 * Tasks and required skills are fetched in one extra query each and stitched
 * in memory rather than per shift, to keep the week view at three queries
 * instead of N+1.
 */
final class ShiftRepository
{
    private const BASE_SELECT = "
        SELECT s.id, s.site_id, s.assigned_user_id, s.starts_at, s.ends_at, s.status,
               s.instructions, s.needs_attention, s.skill_override, s.hours_override,
               s.checked_in_at, s.checked_out_at, s.completion_note, s.cancel_reason,
               s.version, s.created_at, s.updated_at,
               si.name AS site_name, si.address AS site_address, si.city AS site_city,
               si.travel_zone AS site_zone, si.access_info AS site_access_info,
               si.contact_name AS site_contact_name, si.contact_phone AS site_contact_phone,
               u.full_name AS assignee_name, u.phone AS assignee_phone
          FROM shifts s
          JOIN sites si ON si.id = s.site_id
     LEFT JOIN users u ON u.id = s.assigned_user_id";

    /** @return array<string,mixed> raw row, as stored */
    public static function rawOrFail(int $id): array
    {
        $row = Database::one('SELECT * FROM shifts WHERE id = ?', [$id]);
        if ($row === null) {
            throw ApiException::notFound("Shift #$id does not exist.");
        }
        return $row;
    }

    /**
     * Locks the row for the duration of the surrounding transaction so two
     * concurrent assigns cannot both pass the conflict checks.
     *
     * @return array<string,mixed>
     */
    public static function lockOrFail(int $id): array
    {
        $row = Database::one('SELECT * FROM shifts WHERE id = ? FOR UPDATE', [$id]);
        if ($row === null) {
            throw ApiException::notFound("Shift #$id does not exist.");
        }
        return $row;
    }

    /** @return array<string,mixed>|null */
    public static function find(int $id): ?array
    {
        $row = Database::one(self::BASE_SELECT . ' WHERE s.id = ?', [$id]);
        if ($row === null) {
            return null;
        }
        $hydrated = self::hydrateMany([$row]);
        return $hydrated[0] ?? null;
    }

    /** @return array<string,mixed> */
    public static function findOrFail(int $id): array
    {
        $shift = self::find($id);
        if ($shift === null) {
            throw ApiException::notFound("Shift #$id does not exist.");
        }
        return $shift;
    }

    /**
     * @param array{from?:string,to?:string,site_id?:int,user_id?:int,status?:string,needs_attention?:bool} $filters
     * @return list<array<string,mixed>>
     */
    public static function search(array $filters): array
    {
        $sql = self::BASE_SELECT . ' WHERE 1 = 1';
        $params = [];

        if (isset($filters['from'])) {
            $sql .= ' AND s.starts_at >= ?';
            $params[] = $filters['from'];
        }
        if (isset($filters['to'])) {
            $sql .= ' AND s.starts_at < ?';
            $params[] = $filters['to'];
        }
        if (isset($filters['site_id'])) {
            $sql .= ' AND s.site_id = ?';
            $params[] = $filters['site_id'];
        }
        if (isset($filters['user_id'])) {
            $sql .= ' AND s.assigned_user_id = ?';
            $params[] = $filters['user_id'];
        }
        if (isset($filters['status']) && $filters['status'] !== '') {
            $statuses = array_values(array_filter(array_map('trim', explode(',', $filters['status']))));
            if ($statuses !== []) {
                $sql .= ' AND s.status IN (' . implode(',', array_fill(0, count($statuses), '?')) . ')';
                foreach ($statuses as $status) {
                    $params[] = $status;
                }
            }
        }
        if (!empty($filters['needs_attention'])) {
            $sql .= ' AND s.needs_attention = 1';
        }

        $sql .= ' ORDER BY s.starts_at ASC, si.name ASC';

        return self::hydrateMany(Database::all($sql, $params));
    }

    /**
     * @param list<array<string,mixed>> $rows
     * @return list<array<string,mixed>>
     */
    private static function hydrateMany(array $rows): array
    {
        if ($rows === []) {
            return [];
        }

        $shiftIds = array_map(static fn(array $r): int => (int) $r['id'], $rows);
        $siteIds = array_values(array_unique(array_map(static fn(array $r): int => (int) $r['site_id'], $rows)));

        $tasksByShift = [];
        $placeholders = implode(',', array_fill(0, count($shiftIds), '?'));
        foreach (
            Database::all(
                "SELECT id, shift_id, label, is_done, done_at, sort_order
                   FROM shift_tasks WHERE shift_id IN ($placeholders)
                  ORDER BY shift_id, sort_order, id",
                $shiftIds
            ) as $task
        ) {
            $tasksByShift[(int) $task['shift_id']][] = [
                'id'      => (int) $task['id'],
                'label'   => (string) $task['label'],
                'is_done' => (bool) $task['is_done'],
                'done_at' => $task['done_at'],
            ];
        }

        $skillsBySite = [];
        $sitePlaceholders = implode(',', array_fill(0, count($siteIds), '?'));
        foreach (
            Database::all(
                "SELECT ss.site_id, sk.code, sk.name
                   FROM site_skills ss JOIN skills sk ON sk.id = ss.skill_id
                  WHERE ss.site_id IN ($sitePlaceholders)
                  ORDER BY sk.name",
                $siteIds
            ) as $skill
        ) {
            $skillsBySite[(int) $skill['site_id']][] = [
                'code' => (string) $skill['code'],
                'name' => (string) $skill['name'],
            ];
        }

        $now = time();

        return array_map(
            static function (array $row) use ($tasksByShift, $skillsBySite, $now): array {
                $id = (int) $row['id'];
                $siteId = (int) $row['site_id'];
                $tasks = $tasksByShift[$id] ?? [];
                $doneCount = count(array_filter($tasks, static fn(array $t): bool => $t['is_done']));

                $startTs = strtotime((string) $row['starts_at']);
                $endTs = strtotime((string) $row['ends_at']);
                $status = (string) $row['status'];

                $lateMinutes = null;
                if ($row['checked_in_at'] !== null) {
                    $lateMinutes = (int) round((strtotime((string) $row['checked_in_at']) - $startTs) / 60);
                }

                return [
                    'id'        => $id,
                    'starts_at' => (string) $row['starts_at'],
                    'ends_at'   => (string) $row['ends_at'],
                    'duration_hours' => round(($endTs - $startTs) / 3600, 2),
                    'status'    => $status,
                    'instructions'    => $row['instructions'],
                    'needs_attention' => (bool) $row['needs_attention'],
                    'skill_override'  => (bool) $row['skill_override'],
                    'hours_override'  => (bool) $row['hours_override'],
                    'checked_in_at'   => $row['checked_in_at'],
                    'checked_out_at'  => $row['checked_out_at'],
                    'completion_note' => $row['completion_note'],
                    'cancel_reason'   => $row['cancel_reason'],
                    'version'         => (int) $row['version'],
                    'site' => [
                        'id'              => $siteId,
                        'name'            => (string) $row['site_name'],
                        'address'         => (string) $row['site_address'],
                        'city'            => (string) $row['site_city'],
                        'travel_zone'     => (string) $row['site_zone'],
                        'access_info'     => $row['site_access_info'],
                        'contact_name'    => $row['site_contact_name'],
                        'contact_phone'   => $row['site_contact_phone'],
                        'required_skills' => $skillsBySite[$siteId] ?? [],
                    ],
                    'assignee' => $row['assigned_user_id'] === null ? null : [
                        'id'        => (int) $row['assigned_user_id'],
                        'full_name' => (string) $row['assignee_name'],
                        'phone'     => $row['assignee_phone'],
                    ],
                    'tasks' => $tasks,
                    'task_summary' => ['done' => $doneCount, 'total' => count($tasks)],
                    'timing' => [
                        // Past its end time and nobody finished it: the planner
                        // needs to see this even before the sweep runs.
                        'is_overdue'      => $endTs < $now && in_array($status, ['unassigned', 'assigned'], true),
                        'is_starting_soon' => $status === 'assigned' && $startTs > $now && $startTs - $now <= 3600,
                        'late_minutes'    => $lateMinutes,
                        'was_late'        => $lateMinutes !== null && $lateMinutes > Rules::CHECKIN_LATE_THRESHOLD_MINUTES,
                    ],
                ];
            },
            $rows
        );
    }

    /**
     * Marks shifts that are past their end time and were never started as
     * `missed`. Idempotent, so it is safe to call on every week load; this is
     * what stops a forgotten job from silently looking "assigned" forever.
     *
     * @return int number of shifts swept
     */
    public static function sweepMissed(): int
    {
        $stmt = Database::run(
            "UPDATE shifts
                SET status = 'missed', needs_attention = 1, version = version + 1
              WHERE ends_at < NOW()
                AND status IN ('assigned','unassigned')"
        );
        return $stmt->rowCount();
    }
}
