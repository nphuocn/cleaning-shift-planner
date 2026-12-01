<?php

declare(strict_types=1);

namespace CleanShift\Service;

use CleanShift\Auth\CurrentUser;
use CleanShift\Database;
use CleanShift\Http\ApiException;
use CleanShift\Repository\ShiftRepository;
use DateTimeImmutable;

/**
 * The cleaner's side of the day: check in on arrival, tick off the checklist,
 * check out when done.
 *
 * This is the second half of "manage daily work" - and the half that produces
 * the evidence the planner needs. A supervisor can act on a cleaner's behalf
 * (phone calls still happen), but the audit trail records who really did it.
 */
final class FieldWorkService
{
    /** @return array{shift:array<string,mixed>,warnings:list<array<string,mixed>>} */
    public static function checkIn(CurrentUser $actor, int $shiftId, ?int $expectedVersion): array
    {
        return Database::transaction(function () use ($actor, $shiftId, $expectedVersion): array {
            $shift = ShiftRepository::lockOrFail($shiftId);
            self::assertOwnership($actor, $shift, 'check in to');
            self::assertVersion($shift, $expectedVersion);

            $status = (string) $shift['status'];
            if ($status === 'in_progress') {
                throw ApiException::conflict(
                    'ALREADY_CHECKED_IN',
                    'You are already checked in to this shift.',
                    ['checked_in_at' => $shift['checked_in_at']]
                );
            }
            if ($status !== 'assigned') {
                throw ApiException::conflict(
                    'NOT_CHECKABLE',
                    match ($status) {
                        'unassigned' => 'This shift has no cleaner assigned yet, so it cannot be started.',
                        'completed'  => 'This shift is already completed.',
                        'cancelled'  => 'This shift was cancelled.',
                        'missed'     => 'This shift is recorded as missed. Ask your supervisor to reopen it.',
                        default      => 'This shift cannot be started right now.',
                    },
                    ['status' => $status]
                );
            }

            $startsAt = new DateTimeImmutable((string) $shift['starts_at']);
            $now = new DateTimeImmutable('now');
            $minutesEarly = (int) round(($startsAt->getTimestamp() - $now->getTimestamp()) / 60);

            // Exception: checking in hours early is almost always the wrong
            // shift being opened, so refuse it rather than corrupt the record.
            if ($minutesEarly > Rules::CHECKIN_EARLY_GRACE_MINUTES) {
                throw ApiException::conflict(
                    'TOO_EARLY',
                    sprintf(
                        'This shift starts in %d minutes. You can check in from %s.',
                        $minutesEarly,
                        $startsAt->modify('-' . Rules::CHECKIN_EARLY_GRACE_MINUTES . ' minutes')->format('H:i')
                    ),
                    [
                        'starts_at'        => $shift['starts_at'],
                        'minutes_early'    => $minutesEarly,
                        'earliest_checkin' => $startsAt->modify('-' . Rules::CHECKIN_EARLY_GRACE_MINUTES . ' minutes')->format('Y-m-d H:i:s'),
                    ]
                );
            }

            Database::run(
                "UPDATE shifts SET status = 'in_progress', checked_in_at = NOW(), version = version + 1
                  WHERE id = ? AND version = ?",
                [$shiftId, (int) $shift['version']]
            );

            $lateMinutes = max(0, -$minutesEarly);
            $site = Database::one('SELECT name FROM sites WHERE id = ?', [$shift['site_id']]);

            AuditLog::write(
                'shift',
                $shiftId,
                'shift.checked_in',
                sprintf(
                    'Checked in at %s%s',
                    (string) ($site['name'] ?? '?'),
                    $lateMinutes > Rules::CHECKIN_LATE_THRESHOLD_MINUTES ? sprintf(' (%d min late)', $lateMinutes) : ''
                ),
                $actor,
                ['late_minutes' => $lateMinutes]
            );

            $warnings = [];
            if ($lateMinutes > Rules::CHECKIN_LATE_THRESHOLD_MINUTES) {
                $warnings[] = [
                    'code'     => 'LATE_CHECKIN',
                    'severity' => Rules::SEVERITY_INFO,
                    'message'  => sprintf('Checked in %d minutes after the planned start.', $lateMinutes),
                    'data'     => ['late_minutes' => $lateMinutes],
                ];
                Notifier::queue(
                    null,
                    'Planning desk',
                    'push',
                    'Late start',
                    sprintf(
                        '%s checked in %d min late at %s.',
                        $actor->name(),
                        $lateMinutes,
                        (string) ($site['name'] ?? '?')
                    ),
                    $shiftId
                );
            }

            return ['shift' => ShiftRepository::findOrFail($shiftId), 'warnings' => $warnings];
        });
    }

    /**
     * Finish a shift. If the checklist is not complete the first attempt is
     * rejected with the outstanding items; sending a note is the cleaner
     * explaining why, which is then kept with the record.
     *
     * @return array{shift:array<string,mixed>,warnings:list<array<string,mixed>>}
     */
    public static function checkOut(CurrentUser $actor, int $shiftId, ?int $expectedVersion, ?string $note): array
    {
        return Database::transaction(function () use ($actor, $shiftId, $expectedVersion, $note): array {
            $shift = ShiftRepository::lockOrFail($shiftId);
            self::assertOwnership($actor, $shift, 'check out of');
            self::assertVersion($shift, $expectedVersion);

            $status = (string) $shift['status'];
            if ($status === 'completed') {
                throw ApiException::conflict('ALREADY_COMPLETED', 'This shift is already checked out.', ['status' => $status]);
            }
            if ($status !== 'in_progress') {
                throw ApiException::conflict(
                    'NOT_IN_PROGRESS',
                    'You have to check in before you can check out.',
                    ['status' => $status]
                );
            }

            $outstanding = Database::all(
                'SELECT id, label FROM shift_tasks WHERE shift_id = ? AND is_done = 0 ORDER BY sort_order, id',
                [$shiftId]
            );

            if ($outstanding !== [] && ($note === null || trim($note) === '')) {
                throw ApiException::unprocessable(
                    'TASKS_INCOMPLETE',
                    sprintf(
                        '%d task%s still open. Tick them off, or write a short note explaining what was left undone.',
                        count($outstanding),
                        count($outstanding) === 1 ? ' is' : 's are'
                    ),
                    [
                        'outstanding' => array_map(
                            static fn(array $t): array => ['id' => (int) $t['id'], 'label' => (string) $t['label']],
                            $outstanding
                        ),
                        'requires' => ['note'],
                    ]
                );
            }

            Database::run(
                "UPDATE shifts
                    SET status = 'completed', checked_out_at = NOW(), completion_note = ?,
                        needs_attention = ?, version = version + 1
                  WHERE id = ? AND version = ?",
                [
                    $note !== null && trim($note) !== '' ? trim($note) : $shift['completion_note'],
                    $outstanding !== [] ? 1 : 0,
                    $shiftId,
                    (int) $shift['version'],
                ]
            );

            $site = Database::one('SELECT name, contact_name FROM sites WHERE id = ?', [$shift['site_id']]);

            AuditLog::write(
                'shift',
                $shiftId,
                'shift.completed',
                sprintf(
                    'Completed at %s%s',
                    (string) ($site['name'] ?? '?'),
                    $outstanding !== [] ? sprintf(' with %d task(s) left open', count($outstanding)) : ''
                ),
                $actor,
                [
                    'outstanding_tasks' => array_map(static fn(array $t): string => (string) $t['label'], $outstanding),
                    'note'              => $note,
                ]
            );

            $warnings = [];
            if ($outstanding !== []) {
                $warnings[] = [
                    'code'     => 'COMPLETED_WITH_OPEN_TASKS',
                    'severity' => Rules::SEVERITY_INFO,
                    'message'  => sprintf(
                        'Flagged for the planner: %s left undone.',
                        implode(', ', array_map(static fn(array $t): string => (string) $t['label'], $outstanding))
                    ),
                    'data'     => [],
                ];
                Notifier::queue(
                    null,
                    'Planning desk',
                    'push',
                    'Shift finished with open tasks',
                    sprintf(
                        '%s finished at %s but left %d task(s): %s. Note: %s',
                        $actor->name(),
                        (string) ($site['name'] ?? '?'),
                        count($outstanding),
                        implode(', ', array_map(static fn(array $t): string => (string) $t['label'], $outstanding)),
                        $note ?? '-'
                    ),
                    $shiftId
                );
            }

            return ['shift' => ShiftRepository::findOrFail($shiftId), 'warnings' => $warnings];
        });
    }

    /** @return array<string,mixed> */
    public static function setTaskDone(CurrentUser $actor, int $shiftId, int $taskId, bool $isDone): array
    {
        return Database::transaction(function () use ($actor, $shiftId, $taskId, $isDone): array {
            $shift = ShiftRepository::lockOrFail($shiftId);
            self::assertOwnership($actor, $shift, 'update the checklist of');

            $status = (string) $shift['status'];
            if (!in_array($status, ['in_progress', 'assigned'], true)) {
                throw ApiException::conflict(
                    'TASKS_LOCKED',
                    $status === 'completed'
                        ? 'This shift is checked out, so the checklist is locked.'
                        : sprintf('The checklist cannot be edited while the shift is %s.', $status),
                    ['status' => $status]
                );
            }

            $task = Database::one('SELECT id, label, is_done FROM shift_tasks WHERE id = ? AND shift_id = ?', [$taskId, $shiftId]);
            if ($task === null) {
                throw ApiException::notFound("Task #$taskId is not part of shift #$shiftId.");
            }

            Database::run(
                'UPDATE shift_tasks SET is_done = ?, done_at = ? WHERE id = ?',
                [$isDone ? 1 : 0, $isDone ? date('Y-m-d H:i:s') : null, $taskId]
            );

            return ShiftRepository::findOrFail($shiftId);
        });
    }

    /**
     * A cleaner may only touch their own shift; a supervisor may touch any,
     * and the audit log records which of the two it was.
     *
     * @param array<string,mixed> $shift
     */
    private static function assertOwnership(CurrentUser $actor, array $shift, string $verb): void
    {
        if ($actor->isSupervisor()) {
            return;
        }
        $assigned = $shift['assigned_user_id'] !== null ? (int) $shift['assigned_user_id'] : null;
        if ($assigned !== $actor->id()) {
            throw ApiException::forbidden(sprintf('This is not your shift, so you cannot %s it.', $verb));
        }
    }

    /** @param array<string,mixed> $shift */
    private static function assertVersion(array $shift, ?int $expectedVersion): void
    {
        if ($expectedVersion === null) {
            return;
        }
        if ((int) $shift['version'] !== $expectedVersion) {
            throw ApiException::conflict(
                'VERSION_CONFLICT',
                'This shift changed since your app last loaded it. Pull to refresh and try again.',
                [
                    'your_version'    => $expectedVersion,
                    'current_version' => (int) $shift['version'],
                    'current_shift'   => ShiftRepository::find((int) $shift['id']),
                ]
            );
        }
    }
}
