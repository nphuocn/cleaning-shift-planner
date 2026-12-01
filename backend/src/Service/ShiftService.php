<?php

declare(strict_types=1);

namespace CleanShift\Service;

use CleanShift\Auth\CurrentUser;
use CleanShift\Database;
use CleanShift\Http\ApiException;
use CleanShift\Repository\ShiftRepository;
use DateTimeImmutable;

/**
 * Planning operations on a shift: create, reschedule, assign, unassign, cancel.
 *
 * Every write runs in a transaction that starts by locking the shift row
 * (SELECT ... FOR UPDATE) and ends by bumping `version`. That gives two
 * guarantees worth stating plainly:
 *
 *  1. The conflict checks and the write see the same world, so two
 *     supervisors assigning the last free cleaner cannot both succeed.
 *  2. A browser holding a stale copy of the shift gets a 409 instead of
 *     silently overwriting someone else's decision.
 */
final class ShiftService
{
    private const EDITABLE_STATUSES = ['unassigned', 'assigned', 'in_progress'];
    private const MIN_SHIFT_MINUTES = 15;
    private const MAX_SHIFT_MINUTES = 720;

    /**
     * Put a cleaner on a shift (or swap the one who is on it).
     *
     * @return array{shift:array<string,mixed>,warnings:list<array<string,mixed>>}
     */
    public static function assign(
        CurrentUser $actor,
        int $shiftId,
        int $userId,
        ?int $expectedVersion,
        bool $overrideSkill = false,
        bool $overrideHours = false,
        bool $force = false
    ): array {
        return Database::transaction(function () use (
            $actor,
            $shiftId,
            $userId,
            $expectedVersion,
            $overrideSkill,
            $overrideHours,
            $force
        ): array {
            $shift = ShiftRepository::lockOrFail($shiftId);
            self::assertVersion($shift, $expectedVersion);

            $status = (string) $shift['status'];
            if (!in_array($status, self::EDITABLE_STATUSES, true)) {
                throw ApiException::conflict(
                    'SHIFT_NOT_EDITABLE',
                    sprintf('This shift is %s and can no longer be re-staffed.', self::statusLabel($status)),
                    ['status' => $status, 'shift_id' => $shiftId]
                );
            }

            if ($status === 'in_progress' && !$force) {
                throw ApiException::conflict(
                    'SHIFT_IN_PROGRESS',
                    'The current cleaner has already checked in. Reassigning now will discard their check-in.',
                    ['status' => $status, 'shift_id' => $shiftId, 'confirm_with' => 'force']
                );
            }

            $previousUserId = $shift['assigned_user_id'] !== null ? (int) $shift['assigned_user_id'] : null;
            if ($previousUserId === $userId) {
                throw ApiException::conflict(
                    'ALREADY_ASSIGNED',
                    'That person is already on this shift.',
                    ['shift_id' => $shiftId, 'user_id' => $userId]
                );
            }

            $startsAt = new DateTimeImmutable((string) $shift['starts_at']);
            $endsAt = new DateTimeImmutable((string) $shift['ends_at']);

            $findings = ConflictChecker::evaluate($userId, $startsAt, $endsAt, (int) $shift['site_id'], $shiftId);
            self::assertAssignable($findings, $overrideSkill, $overrideHours, $userId, $shiftId);

            $candidate = Database::one('SELECT full_name, phone FROM users WHERE id = ?', [$userId]);
            if ($candidate === null) {
                throw ApiException::notFound("User #$userId does not exist.");
            }

            $softCodes = array_map(
                static fn(array $f): string => (string) $f['code'],
                ConflictChecker::withSeverity($findings, Rules::SEVERITY_SOFT)
            );

            $updated = Database::run(
                "UPDATE shifts
                    SET assigned_user_id = ?, status = 'assigned', needs_attention = 0,
                        skill_override = ?, hours_override = ?,
                        checked_in_at = NULL, checked_out_at = NULL,
                        version = version + 1
                  WHERE id = ? AND version = ?",
                [
                    $userId,
                    in_array('SKILL_MISMATCH', $softCodes, true) ? 1 : 0,
                    in_array('MAX_HOURS_EXCEEDED', $softCodes, true) ? 1 : 0,
                    $shiftId,
                    (int) $shift['version'],
                ]
            );

            if ($updated->rowCount() === 0) {
                // Should be unreachable thanks to the row lock; kept as a
                // last line of defence so a lost update can never pass silently.
                throw ApiException::conflict(
                    'VERSION_CONFLICT',
                    'Someone else changed this shift a moment ago. Reload and try again.',
                    ['shift_id' => $shiftId]
                );
            }

            $site = Database::one('SELECT name FROM sites WHERE id = ?', [$shift['site_id']]);
            $siteName = (string) ($site['name'] ?? 'site');
            $window = self::windowLabel($startsAt, $endsAt);

            AuditLog::write(
                'shift',
                $shiftId,
                $previousUserId === null ? 'shift.assigned' : 'shift.reassigned',
                sprintf(
                    '%s assigned to %s at %s (%s)%s',
                    (string) $candidate['full_name'],
                    $previousUserId === null ? 'an open shift' : 'a reassigned shift',
                    $siteName,
                    $window,
                    $softCodes === [] ? '' : ' with override: ' . implode(', ', $softCodes)
                ),
                $actor,
                [
                    'user_id'          => $userId,
                    'previous_user_id' => $previousUserId,
                    'overrides'        => $softCodes,
                    'warnings'         => array_map(
                        static fn(array $f): string => (string) $f['message'],
                        ConflictChecker::withSeverity($findings, Rules::SEVERITY_INFO)
                    ),
                ]
            );

            Notifier::queue(
                $userId,
                (string) $candidate['full_name'],
                'sms',
                'New shift assigned',
                sprintf('You have been assigned to %s, %s. Please confirm in the app.', $siteName, $window),
                $shiftId
            );

            if ($previousUserId !== null) {
                $previous = Database::one('SELECT full_name FROM users WHERE id = ?', [$previousUserId]);
                Notifier::queue(
                    $previousUserId,
                    (string) ($previous['full_name'] ?? "user #$previousUserId"),
                    'sms',
                    'Shift removed from your plan',
                    sprintf('%s on %s is now covered by %s.', $siteName, $window, (string) $candidate['full_name']),
                    $shiftId
                );
            }

            return [
                'shift'    => ShiftRepository::findOrFail($shiftId),
                'warnings' => ConflictChecker::withSeverity($findings, Rules::SEVERITY_INFO),
            ];
        });
    }

    /** Take the cleaner off a shift and leave it flagged for the planner. */
    public static function unassign(CurrentUser $actor, int $shiftId, ?int $expectedVersion, ?string $reason): array
    {
        return Database::transaction(function () use ($actor, $shiftId, $expectedVersion, $reason): array {
            $shift = ShiftRepository::lockOrFail($shiftId);
            self::assertVersion($shift, $expectedVersion);

            if ($shift['assigned_user_id'] === null) {
                throw ApiException::conflict(
                    'ALREADY_UNASSIGNED',
                    'This shift has nobody on it already.',
                    ['shift_id' => $shiftId]
                );
            }
            $status = (string) $shift['status'];
            if (!in_array($status, self::EDITABLE_STATUSES, true)) {
                throw ApiException::conflict(
                    'SHIFT_NOT_EDITABLE',
                    sprintf('This shift is %s and can no longer be changed.', self::statusLabel($status)),
                    ['status' => $status]
                );
            }

            $previousUserId = (int) $shift['assigned_user_id'];
            $previous = Database::one('SELECT full_name FROM users WHERE id = ?', [$previousUserId]);

            Database::run(
                "UPDATE shifts
                    SET assigned_user_id = NULL, status = 'unassigned', needs_attention = 1,
                        skill_override = 0, hours_override = 0, checked_in_at = NULL,
                        version = version + 1
                  WHERE id = ? AND version = ?",
                [$shiftId, (int) $shift['version']]
            );

            AuditLog::write(
                'shift',
                $shiftId,
                'shift.unassigned',
                sprintf(
                    '%s removed from shift%s',
                    (string) ($previous['full_name'] ?? "user #$previousUserId"),
                    $reason !== null ? ': ' . $reason : ''
                ),
                $actor,
                ['previous_user_id' => $previousUserId, 'reason' => $reason]
            );

            return ['shift' => ShiftRepository::findOrFail($shiftId), 'warnings' => []];
        });
    }

    /** Drop the visit entirely (customer cancelled, site closed, ...). */
    public static function cancel(CurrentUser $actor, int $shiftId, ?int $expectedVersion, string $reason): array
    {
        return Database::transaction(function () use ($actor, $shiftId, $expectedVersion, $reason): array {
            $shift = ShiftRepository::lockOrFail($shiftId);
            self::assertVersion($shift, $expectedVersion);

            $status = (string) $shift['status'];
            if ($status === 'cancelled') {
                throw ApiException::conflict('ALREADY_CANCELLED', 'This shift is already cancelled.', ['status' => $status]);
            }
            if ($status === 'completed') {
                throw ApiException::conflict(
                    'SHIFT_NOT_EDITABLE',
                    'A completed shift cannot be cancelled - it already happened.',
                    ['status' => $status]
                );
            }

            Database::run(
                "UPDATE shifts
                    SET status = 'cancelled', cancel_reason = ?, needs_attention = 0, version = version + 1
                  WHERE id = ? AND version = ?",
                [$reason, $shiftId, (int) $shift['version']]
            );

            $site = Database::one('SELECT name, contact_name FROM sites WHERE id = ?', [$shift['site_id']]);
            $window = self::windowLabel(
                new DateTimeImmutable((string) $shift['starts_at']),
                new DateTimeImmutable((string) $shift['ends_at'])
            );

            AuditLog::write(
                'shift',
                $shiftId,
                'shift.cancelled',
                sprintf('Visit to %s on %s cancelled: %s', (string) ($site['name'] ?? '?'), $window, $reason),
                $actor,
                ['reason' => $reason, 'previous_status' => $status]
            );

            Notifier::queue(
                null,
                sprintf('%s (site contact)', (string) ($site['contact_name'] ?? 'Customer')),
                'email',
                'Cleaning visit cancelled',
                sprintf(
                    'The cleaning visit to %s on %s has been cancelled. Reason given: %s.',
                    (string) ($site['name'] ?? '?'),
                    $window,
                    $reason
                ),
                $shiftId
            );

            if ($shift['assigned_user_id'] !== null) {
                $assignee = Database::one('SELECT full_name FROM users WHERE id = ?', [$shift['assigned_user_id']]);
                Notifier::queue(
                    (int) $shift['assigned_user_id'],
                    (string) ($assignee['full_name'] ?? 'cleaner'),
                    'sms',
                    'Shift cancelled',
                    sprintf('Your shift at %s on %s has been cancelled.', (string) ($site['name'] ?? '?'), $window),
                    $shiftId
                );
            }

            return ['shift' => ShiftRepository::findOrFail($shiftId), 'warnings' => []];
        });
    }

    /**
     * Create a new visit. If a cleaner is named up front they go through the
     * same conflict checks as a reassignment.
     *
     * @param list<string> $taskLabels
     */
    public static function create(
        CurrentUser $actor,
        int $siteId,
        DateTimeImmutable $startsAt,
        DateTimeImmutable $endsAt,
        ?int $userId,
        ?string $instructions,
        array $taskLabels = [],
        bool $overrideSkill = false,
        bool $overrideHours = false
    ): array {
        self::assertWindow($startsAt, $endsAt);

        return Database::transaction(function () use (
            $actor,
            $siteId,
            $startsAt,
            $endsAt,
            $userId,
            $instructions,
            $taskLabels,
            $overrideSkill,
            $overrideHours
        ): array {
            $site = Database::one('SELECT id, name, is_active FROM sites WHERE id = ?', [$siteId]);
            if ($site === null) {
                throw ApiException::unprocessable('UNKNOWN_SITE', "Site #$siteId does not exist.", ['site_id' => $siteId]);
            }
            if ((int) $site['is_active'] !== 1) {
                throw ApiException::unprocessable(
                    'SITE_INACTIVE',
                    sprintf('%s is not an active customer site.', (string) $site['name']),
                    ['site_id' => $siteId]
                );
            }

            // Don't let the planner stack two visits on the same site at the
            // same time by accident - that is nearly always a mistake.
            $overlappingAtSite = Database::one(
                "SELECT id FROM shifts
                  WHERE site_id = ? AND status NOT IN ('cancelled')
                    AND starts_at < ? AND ends_at > ? LIMIT 1",
                [$siteId, $endsAt->format('Y-m-d H:i:s'), $startsAt->format('Y-m-d H:i:s')]
            );
            if ($overlappingAtSite !== null) {
                throw ApiException::conflict(
                    'SITE_DOUBLE_BOOKED',
                    sprintf('%s already has a visit booked in that time window.', (string) $site['name']),
                    ['site_id' => $siteId, 'existing_shift_id' => (int) $overlappingAtSite['id']]
                );
            }

            $findings = [];
            $softCodes = [];
            if ($userId !== null) {
                $findings = ConflictChecker::evaluate($userId, $startsAt, $endsAt, $siteId, null);
                self::assertAssignable($findings, $overrideSkill, $overrideHours, $userId, null);
                $softCodes = array_map(
                    static fn(array $f): string => (string) $f['code'],
                    ConflictChecker::withSeverity($findings, Rules::SEVERITY_SOFT)
                );
            }

            Database::run(
                'INSERT INTO shifts (site_id, assigned_user_id, starts_at, ends_at, status, instructions,
                                     needs_attention, skill_override, hours_override)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [
                    $siteId,
                    $userId,
                    $startsAt->format('Y-m-d H:i:s'),
                    $endsAt->format('Y-m-d H:i:s'),
                    $userId === null ? 'unassigned' : 'assigned',
                    $instructions,
                    $userId === null ? 1 : 0,
                    in_array('SKILL_MISMATCH', $softCodes, true) ? 1 : 0,
                    in_array('MAX_HOURS_EXCEEDED', $softCodes, true) ? 1 : 0,
                ]
            );
            $shiftId = Database::lastInsertId();

            // Reuse the site's usual checklist when the caller did not supply one.
            if ($taskLabels === []) {
                $taskLabels = self::templateTasksForSite($siteId);
            }
            foreach (array_values($taskLabels) as $i => $label) {
                $label = trim($label);
                if ($label === '') {
                    continue;
                }
                Database::run(
                    'INSERT INTO shift_tasks (shift_id, label, sort_order) VALUES (?, ?, ?)',
                    [$shiftId, mb_substr($label, 0, 160), $i]
                );
            }

            AuditLog::write(
                'shift',
                $shiftId,
                'shift.created',
                sprintf(
                    'New visit at %s on %s%s',
                    (string) $site['name'],
                    self::windowLabel($startsAt, $endsAt),
                    $userId === null ? ' (left open)' : ''
                ),
                $actor,
                ['site_id' => $siteId, 'user_id' => $userId, 'overrides' => $softCodes]
            );

            if ($userId !== null) {
                $candidate = Database::one('SELECT full_name FROM users WHERE id = ?', [$userId]);
                Notifier::queue(
                    $userId,
                    (string) ($candidate['full_name'] ?? "user #$userId"),
                    'sms',
                    'New shift assigned',
                    sprintf(
                        'You have been assigned to %s, %s.',
                        (string) $site['name'],
                        self::windowLabel($startsAt, $endsAt)
                    ),
                    $shiftId
                );
            }

            return [
                'shift'    => ShiftRepository::findOrFail($shiftId),
                'warnings' => ConflictChecker::withSeverity($findings, Rules::SEVERITY_INFO),
            ];
        });
    }

    /** Move a shift in time, re-checking the sitting assignee against the new window. */
    public static function reschedule(
        CurrentUser $actor,
        int $shiftId,
        ?int $expectedVersion,
        DateTimeImmutable $startsAt,
        DateTimeImmutable $endsAt,
        ?string $instructions,
        bool $overrideSkill = false,
        bool $overrideHours = false
    ): array {
        self::assertWindow($startsAt, $endsAt);

        return Database::transaction(function () use (
            $actor,
            $shiftId,
            $expectedVersion,
            $startsAt,
            $endsAt,
            $instructions,
            $overrideSkill,
            $overrideHours
        ): array {
            $shift = ShiftRepository::lockOrFail($shiftId);
            self::assertVersion($shift, $expectedVersion);

            $status = (string) $shift['status'];
            if (!in_array($status, ['unassigned', 'assigned'], true)) {
                throw ApiException::conflict(
                    'SHIFT_NOT_EDITABLE',
                    sprintf('A shift that is %s cannot be moved.', self::statusLabel($status)),
                    ['status' => $status]
                );
            }

            $findings = [];
            if ($shift['assigned_user_id'] !== null) {
                $findings = ConflictChecker::evaluate(
                    (int) $shift['assigned_user_id'],
                    $startsAt,
                    $endsAt,
                    (int) $shift['site_id'],
                    $shiftId
                );
                self::assertAssignable(
                    $findings,
                    $overrideSkill,
                    $overrideHours,
                    (int) $shift['assigned_user_id'],
                    $shiftId,
                    'The cleaner already on this shift does not fit the new time.'
                );
            }

            Database::run(
                'UPDATE shifts SET starts_at = ?, ends_at = ?, instructions = ?, version = version + 1
                  WHERE id = ? AND version = ?',
                [
                    $startsAt->format('Y-m-d H:i:s'),
                    $endsAt->format('Y-m-d H:i:s'),
                    $instructions ?? $shift['instructions'],
                    $shiftId,
                    (int) $shift['version'],
                ]
            );

            AuditLog::write(
                'shift',
                $shiftId,
                'shift.rescheduled',
                sprintf(
                    'Moved from %s to %s',
                    self::windowLabel(
                        new DateTimeImmutable((string) $shift['starts_at']),
                        new DateTimeImmutable((string) $shift['ends_at'])
                    ),
                    self::windowLabel($startsAt, $endsAt)
                ),
                $actor,
                ['from' => $shift['starts_at'], 'to' => $startsAt->format('Y-m-d H:i:s')]
            );

            return [
                'shift'    => ShiftRepository::findOrFail($shiftId),
                'warnings' => ConflictChecker::withSeverity($findings, Rules::SEVERITY_INFO),
            ];
        });
    }

    // -----------------------------------------------------------------
    // shared guards
    // -----------------------------------------------------------------

    /**
     * Optimistic locking. A null expectation means "I know I might be stale",
     * which the UI only sends for operations it has already confirmed.
     *
     * @param array<string,mixed> $shift
     */
    private static function assertVersion(array $shift, ?int $expectedVersion): void
    {
        if ($expectedVersion === null) {
            return;
        }
        $current = (int) $shift['version'];
        if ($current !== $expectedVersion) {
            throw ApiException::conflict(
                'VERSION_CONFLICT',
                'Someone else changed this shift while you were looking at it. Review the current state and try again.',
                [
                    'shift_id'         => (int) $shift['id'],
                    'your_version'     => $expectedVersion,
                    'current_version'  => $current,
                    'current_shift'    => ShiftRepository::find((int) $shift['id']),
                ]
            );
        }
    }

    /**
     * Hard findings always block. Soft findings block unless the matching
     * override flag was sent, and the response tells the client exactly which
     * flag it would need - that is what powers the "assign anyway" dialog.
     *
     * @param list<array{code:string,severity:string,message:string,data:array<string,mixed>}> $findings
     */
    private static function assertAssignable(
        array $findings,
        bool $overrideSkill,
        bool $overrideHours,
        int $userId,
        ?int $shiftId,
        ?string $prefix = null
    ): void {
        $hard = ConflictChecker::withSeverity($findings, Rules::SEVERITY_HARD);
        if ($hard !== []) {
            $primary = $hard[0];
            throw ApiException::conflict(
                (string) $primary['code'],
                ($prefix !== null ? $prefix . ' ' : '') . (string) $primary['message'],
                [
                    'user_id'   => $userId,
                    'shift_id'  => $shiftId,
                    'conflicts' => $hard,
                ]
            );
        }

        $soft = ConflictChecker::withSeverity($findings, Rules::SEVERITY_SOFT);
        $unacknowledged = array_values(array_filter($soft, static function (array $f) use ($overrideSkill, $overrideHours): bool {
            return match ((string) $f['code']) {
                'SKILL_MISMATCH'     => !$overrideSkill,
                'MAX_HOURS_EXCEEDED' => !$overrideHours,
                default              => true,
            };
        }));

        if ($unacknowledged !== []) {
            throw ApiException::unprocessable(
                'OVERRIDE_REQUIRED',
                ($prefix !== null ? $prefix . ' ' : '')
                    . 'This assignment breaks a rule: '
                    . implode(' ', array_map(static fn(array $f): string => (string) $f['message'], $unacknowledged)),
                [
                    'user_id'   => $userId,
                    'shift_id'  => $shiftId,
                    'conflicts' => $unacknowledged,
                    'requires'  => array_values(array_unique(array_map(
                        static fn(array $f): string => Rules::OVERRIDE_FOR_CODE[(string) $f['code']] ?? 'override_other',
                        $unacknowledged
                    ))),
                ]
            );
        }
    }

    private static function assertWindow(DateTimeImmutable $startsAt, DateTimeImmutable $endsAt): void
    {
        $errors = [];
        if ($endsAt <= $startsAt) {
            $errors['ends_at'] = 'The end time must be after the start time.';
        } else {
            $minutes = (int) round(($endsAt->getTimestamp() - $startsAt->getTimestamp()) / 60);
            if ($minutes < self::MIN_SHIFT_MINUTES) {
                $errors['ends_at'] = sprintf('A visit must be at least %d minutes long.', self::MIN_SHIFT_MINUTES);
            } elseif ($minutes > self::MAX_SHIFT_MINUTES) {
                $errors['ends_at'] = sprintf('A single visit cannot be longer than %d hours.', (int) (self::MAX_SHIFT_MINUTES / 60));
            }
        }
        if ($errors !== []) {
            throw ApiException::validation($errors);
        }
    }

    /** @return list<string> */
    private static function templateTasksForSite(int $siteId): array
    {
        $recent = Database::one(
            'SELECT id FROM shifts WHERE site_id = ? ORDER BY starts_at DESC LIMIT 1',
            [$siteId]
        );
        if ($recent === null) {
            return ['Floors', 'Surfaces and desks', 'Washrooms', 'Waste out'];
        }
        $labels = Database::all(
            'SELECT label FROM shift_tasks WHERE shift_id = ? ORDER BY sort_order, id',
            [(int) $recent['id']]
        );
        if ($labels === []) {
            return ['Floors', 'Surfaces and desks', 'Washrooms', 'Waste out'];
        }
        return array_map(static fn(array $r): string => (string) $r['label'], $labels);
    }

    public static function windowLabel(DateTimeImmutable $startsAt, DateTimeImmutable $endsAt): string
    {
        return $startsAt->format('D j.n.') . ' ' . $startsAt->format('H:i') . '-' . $endsAt->format('H:i');
    }

    private static function statusLabel(string $status): string
    {
        return match ($status) {
            'unassigned'  => 'unstaffed',
            'assigned'    => 'staffed',
            'in_progress' => 'in progress',
            'completed'   => 'already completed',
            'missed'      => 'recorded as missed',
            'cancelled'   => 'cancelled',
            default       => $status,
        };
    }
}
