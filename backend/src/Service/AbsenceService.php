<?php

declare(strict_types=1);

namespace CleanShift\Service;

use CleanShift\Auth\CurrentUser;
use CleanShift\Database;
use CleanShift\Http\ApiException;
use CleanShift\Repository\ShiftRepository;
use DateTimeImmutable;

/**
 * The workflow this demo is built around.
 *
 * A cleaner calls in sick. One POST does all of the following atomically:
 *
 *   1. validates the absence window and rejects overlaps with an existing one
 *   2. finds every shift the absence collides with
 *   3. releases the ones that can still be re-staffed, flagging them for the
 *      planner, and leaves the untouchable ones (already finished, already
 *      in the past) alone with an explicit reason
 *   4. asks the SubstituteFinder for the best cover for each released shift
 *   5. writes the audit trail and queues the notifications
 *
 * The response is an "impact report": what broke, what it is going to cost to
 * fix, and who to call first. That report is the thing a supervisor actually
 * needs at 06:30, and it is why this is one endpoint instead of five.
 */
final class AbsenceService
{
    /**
     * @return array{absence:array<string,mixed>,released:list<array<string,mixed>>,skipped:list<array<string,mixed>>,summary:array<string,mixed>}
     */
    public static function report(
        CurrentUser $actor,
        int $userId,
        string $reason,
        DateTimeImmutable $startsAt,
        DateTimeImmutable $endsAt,
        ?string $note
    ): array {
        // A cleaner may report their own absence; only a supervisor may file
        // one on somebody else's behalf.
        if (!$actor->isSupervisor() && $actor->id() !== $userId) {
            throw ApiException::forbidden('You can only report an absence for yourself.');
        }

        self::assertWindow($startsAt, $endsAt);

        return Database::transaction(function () use ($actor, $userId, $reason, $startsAt, $endsAt, $note): array {
            $user = Database::one('SELECT id, full_name, role, is_active FROM users WHERE id = ? FOR UPDATE', [$userId]);
            if ($user === null) {
                throw ApiException::unprocessable('UNKNOWN_USER', "User #$userId does not exist.", ['user_id' => $userId]);
            }
            if ((int) $user['is_active'] !== 1) {
                throw ApiException::unprocessable(
                    'USER_INACTIVE',
                    sprintf('%s is not an active employee.', (string) $user['full_name']),
                    ['user_id' => $userId]
                );
            }

            $start = $startsAt->format('Y-m-d H:i:s');
            $end = $endsAt->format('Y-m-d H:i:s');

            // Exception: double-reporting the same sick leave. Common in
            // practice (cleaner texts, then the supervisor also files it).
            $existing = Database::one(
                "SELECT id, reason, starts_at, ends_at FROM absences
                  WHERE user_id = ? AND status = 'active'
                    AND starts_at < ? AND ends_at > ?
                  ORDER BY starts_at LIMIT 1",
                [$userId, $end, $start]
            );
            if ($existing !== null) {
                throw ApiException::conflict(
                    'ABSENCE_OVERLAP',
                    sprintf(
                        '%s already has a %s absence recorded from %s to %s.',
                        (string) $user['full_name'],
                        (string) $existing['reason'],
                        date('j.n. H:i', strtotime((string) $existing['starts_at'])),
                        date('j.n. H:i', strtotime((string) $existing['ends_at']))
                    ),
                    ['existing_absence' => $existing, 'user_id' => $userId]
                );
            }

            Database::run(
                'INSERT INTO absences (user_id, reason, starts_at, ends_at, status, note, created_by)
                 VALUES (?, ?, ?, ?, ?, ?, ?)',
                [$userId, $reason, $start, $end, 'active', $note, $actor->id()]
            );
            $absenceId = Database::lastInsertId();

            $collisions = Database::all(
                "SELECT s.*, si.name AS site_name
                   FROM shifts s JOIN sites si ON si.id = s.site_id
                  WHERE s.assigned_user_id = ?
                    AND s.starts_at < ? AND s.ends_at > ?
                  ORDER BY s.starts_at",
                [$userId, $end, $start]
            );

            $released = [];
            $skipped = [];
            $now = time();

            foreach ($collisions as $shift) {
                $shiftId = (int) $shift['id'];
                $status = (string) $shift['status'];
                $endTs = strtotime((string) $shift['ends_at']);

                // Exceptions: things the workflow must NOT silently rewrite.
                if (in_array($status, ['completed', 'cancelled', 'missed'], true)) {
                    $skipped[] = [
                        'shift'  => ShiftRepository::findOrFail($shiftId),
                        'reason' => match ($status) {
                            'completed' => 'Already completed - left as the record of work done.',
                            'cancelled' => 'Already cancelled.',
                            default     => 'Already recorded as missed.',
                        },
                    ];
                    continue;
                }
                if ($endTs <= $now) {
                    $skipped[] = [
                        'shift'  => ShiftRepository::findOrFail($shiftId),
                        'reason' => 'Already in the past - nothing left to re-staff.',
                    ];
                    continue;
                }

                $wasInProgress = $status === 'in_progress';
                $noteSuffix = $wasInProgress
                    ? trim(((string) ($shift['completion_note'] ?? '')) . ' [Interrupted: cleaner reported ' . $reason . ']')
                    : $shift['completion_note'];

                Database::run(
                    "UPDATE shifts
                        SET assigned_user_id = NULL, status = 'unassigned', needs_attention = 1,
                            skill_override = 0, hours_override = 0,
                            checked_in_at = NULL, completion_note = ?,
                            version = version + 1
                      WHERE id = ?",
                    [$noteSuffix !== '' ? $noteSuffix : null, $shiftId]
                );

                AuditLog::write(
                    'shift',
                    $shiftId,
                    'shift.released_by_absence',
                    sprintf(
                        '%s released from %s (%s) - %s absence',
                        (string) $user['full_name'],
                        (string) $shift['site_name'],
                        ShiftService::windowLabel(
                            new DateTimeImmutable((string) $shift['starts_at']),
                            new DateTimeImmutable((string) $shift['ends_at'])
                        ),
                        $reason
                    ),
                    $actor,
                    ['absence_id' => $absenceId, 'previous_user_id' => $userId, 'was_in_progress' => $wasInProgress]
                );

                $fresh = ShiftRepository::findOrFail($shiftId);
                $candidates = SubstituteFinder::forShift(ShiftRepository::rawOrFail($shiftId));

                $released[] = [
                    'shift'              => $fresh,
                    'was_in_progress'    => $wasInProgress,
                    'available_count'    => count($candidates['available']),
                    'override_count'     => count($candidates['needs_override']),
                    'top_candidates'     => array_slice($candidates['available'], 0, 3),
                    'fallback_candidates' => $candidates['available'] === []
                        ? array_slice($candidates['needs_override'], 0, 3)
                        : [],
                ];

                Notifier::queue(
                    null,
                    'Planning desk',
                    'push',
                    'Shift needs cover',
                    sprintf(
                        '%s (%s) lost its cleaner because %s reported %s. %s',
                        (string) $shift['site_name'],
                        ShiftService::windowLabel(
                            new DateTimeImmutable((string) $shift['starts_at']),
                            new DateTimeImmutable((string) $shift['ends_at'])
                        ),
                        (string) $user['full_name'],
                        $reason,
                        count($candidates['available']) > 0
                            ? count($candidates['available']) . ' cleaner(s) are free.'
                            : 'No free cleaner found - needs a decision.'
                    ),
                    $shiftId
                );
            }

            AuditLog::write(
                'absence',
                $absenceId,
                'absence.reported',
                sprintf(
                    '%s absence for %s, %s to %s: %d shift(s) released, %d left untouched',
                    ucfirst($reason),
                    (string) $user['full_name'],
                    $startsAt->format('j.n. H:i'),
                    $endsAt->format('j.n. H:i'),
                    count($released),
                    count($skipped)
                ),
                $actor,
                [
                    'user_id'       => $userId,
                    'released_ids'  => array_map(static fn(array $r): int => (int) $r['shift']['id'], $released),
                    'skipped_ids'   => array_map(static fn(array $r): int => (int) $r['shift']['id'], $skipped),
                ]
            );

            Notifier::queue(
                $userId,
                (string) $user['full_name'],
                'sms',
                'Absence recorded',
                sprintf(
                    'Your %s absence from %s to %s is recorded. %d of your shifts are being re-staffed. Get well soon.',
                    $reason,
                    $startsAt->format('j.n. H:i'),
                    $endsAt->format('j.n. H:i'),
                    count($released)
                )
            );

            $uncoverable = array_values(array_filter(
                $released,
                static fn(array $r): bool => $r['available_count'] === 0 && $r['override_count'] === 0
            ));

            return [
                'absence' => self::findOrFail($absenceId),
                'released' => $released,
                'skipped'  => $skipped,
                'summary'  => [
                    'released_count'    => count($released),
                    'skipped_count'     => count($skipped),
                    'uncoverable_count' => count($uncoverable),
                    'hours_at_risk'     => round(array_sum(array_map(
                        static fn(array $r): float => (float) $r['shift']['duration_hours'],
                        $released
                    )), 2),
                ],
            ];
        });
    }

    /**
     * Cancel an absence (false alarm, cleaner recovered early).
     *
     * Deliberately does NOT auto-restore the shifts: by the time somebody
     * cancels, a substitute has usually been booked, and silently swapping
     * them back out again would be worse than making the planner look.
     * The response lists what is still open so they can decide.
     *
     * @return array<string,mixed>
     */
    public static function cancel(CurrentUser $actor, int $absenceId): array
    {
        return Database::transaction(function () use ($actor, $absenceId): array {
            $absence = Database::one('SELECT * FROM absences WHERE id = ? FOR UPDATE', [$absenceId]);
            if ($absence === null) {
                throw ApiException::notFound("Absence #$absenceId does not exist.");
            }
            if (!$actor->isSupervisor() && $actor->id() !== (int) $absence['user_id']) {
                throw ApiException::forbidden('You can only cancel your own absence.');
            }
            if ((string) $absence['status'] === 'cancelled') {
                throw ApiException::conflict('ALREADY_CANCELLED', 'This absence is already cancelled.');
            }

            Database::run("UPDATE absences SET status = 'cancelled' WHERE id = ?", [$absenceId]);

            $user = Database::one('SELECT full_name FROM users WHERE id = ?', [$absence['user_id']]);

            // Which shifts released by this absence are still without a cleaner?
            $stillOpen = Database::all(
                "SELECT s.id FROM shifts s
                   JOIN audit_log a ON a.entity_type = 'shift' AND a.entity_id = s.id
                                   AND a.action = 'shift.released_by_absence'
                  WHERE s.status = 'unassigned'
                    AND s.starts_at < ? AND s.ends_at > ?
                  GROUP BY s.id
                  ORDER BY s.starts_at",
                [(string) $absence['ends_at'], (string) $absence['starts_at']]
            );

            AuditLog::write(
                'absence',
                $absenceId,
                'absence.cancelled',
                sprintf('Absence for %s cancelled', (string) ($user['full_name'] ?? '?')),
                $actor,
                ['still_unstaffed_shift_ids' => array_map(static fn(array $r): int => (int) $r['id'], $stillOpen)]
            );

            return [
                'absence' => self::findOrFail($absenceId),
                'still_unstaffed' => array_map(
                    static fn(array $r): array => ShiftRepository::findOrFail((int) $r['id']),
                    $stillOpen
                ),
            ];
        });
    }

    /** @return list<array<string,mixed>> */
    public static function list(?int $userId = null, ?string $status = 'active', int $limit = 100): array
    {
        $sql = "SELECT a.id, a.user_id, a.reason, a.starts_at, a.ends_at, a.status, a.note,
                       a.created_by, a.created_at,
                       u.full_name AS user_name, c.full_name AS created_by_name
                  FROM absences a
                  JOIN users u ON u.id = a.user_id
             LEFT JOIN users c ON c.id = a.created_by
                 WHERE 1 = 1";
        $params = [];
        if ($userId !== null) {
            $sql .= ' AND a.user_id = ?';
            $params[] = $userId;
        }
        if ($status !== null && $status !== 'all') {
            $sql .= ' AND a.status = ?';
            $params[] = $status;
        }
        $sql .= ' ORDER BY a.starts_at DESC LIMIT ' . max(1, min(300, $limit));

        return array_map(
            static function (array $row): array {
                $row['id'] = (int) $row['id'];
                $row['user_id'] = (int) $row['user_id'];
                $row['is_current'] = strtotime((string) $row['starts_at']) <= time()
                    && strtotime((string) $row['ends_at']) > time()
                    && (string) $row['status'] === 'active';
                return $row;
            },
            Database::all($sql, $params)
        );
    }

    /** @return array<string,mixed> */
    private static function findOrFail(int $absenceId): array
    {
        $rows = Database::all(
            "SELECT a.id, a.user_id, a.reason, a.starts_at, a.ends_at, a.status, a.note,
                    a.created_by, a.created_at,
                    u.full_name AS user_name, c.full_name AS created_by_name
               FROM absences a
               JOIN users u ON u.id = a.user_id
          LEFT JOIN users c ON c.id = a.created_by
              WHERE a.id = ?",
            [$absenceId]
        );
        if ($rows === []) {
            throw ApiException::notFound("Absence #$absenceId does not exist.");
        }
        $row = $rows[0];
        $row['id'] = (int) $row['id'];
        $row['user_id'] = (int) $row['user_id'];
        return $row;
    }

    private static function assertWindow(DateTimeImmutable $startsAt, DateTimeImmutable $endsAt): void
    {
        $errors = [];
        if ($endsAt <= $startsAt) {
            $errors['ends_at'] = 'The absence must end after it starts.';
        } else {
            $days = ($endsAt->getTimestamp() - $startsAt->getTimestamp()) / 86400;
            if ($days > Rules::MAX_ABSENCE_DAYS) {
                $errors['ends_at'] = sprintf(
                    'An absence longer than %d days has to be entered as a leave of absence, not here.',
                    Rules::MAX_ABSENCE_DAYS
                );
            }
        }
        // Guard against fat-fingered years (2206 instead of 2026).
        if ($startsAt < new DateTimeImmutable('-1 year')) {
            $errors['starts_at'] = 'That start date is more than a year in the past - please check it.';
        }
        if ($startsAt > new DateTimeImmutable('+1 year')) {
            $errors['starts_at'] = 'That start date is more than a year away - please check it.';
        }
        if ($errors !== []) {
            throw ApiException::validation($errors);
        }
    }
}
