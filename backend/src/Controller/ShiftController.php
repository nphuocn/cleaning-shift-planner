<?php

declare(strict_types=1);

namespace CleanShift\Controller;

use CleanShift\Auth\CurrentUser;
use CleanShift\Http\ApiException;
use CleanShift\Http\Request;
use CleanShift\Http\Validator;
use CleanShift\Repository\ShiftRepository;
use CleanShift\Service\ShiftService;
use CleanShift\Service\SubstituteFinder;
use DateTimeImmutable;

final class ShiftController
{
    /** Default week window when the caller does not pass a range. */
    private const DEFAULT_DAYS = 7;

    /** @return array<string,mixed> */
    public static function index(Request $request): array
    {
        $user = CurrentUser::require($request);

        $fromRaw = $request->queryString('from');
        $toRaw = $request->queryString('to');

        $from = $fromRaw !== null ? Validator::parseDate($fromRaw) : null;
        $to = $toRaw !== null ? Validator::parseDate($toRaw) : null;

        $errors = [];
        if ($fromRaw !== null && $from === null) {
            $errors['from'] = 'Must be a date in YYYY-MM-DD form.';
        }
        if ($toRaw !== null && $to === null) {
            $errors['to'] = 'Must be a date in YYYY-MM-DD form.';
        }
        if ($errors !== []) {
            throw ApiException::validation($errors);
        }

        $from ??= new DateTimeImmutable('monday this week 00:00');
        $to ??= $from->modify('+' . self::DEFAULT_DAYS . ' days');

        if ($to <= $from) {
            throw ApiException::validation(['to' => 'The end of the range must be after the start.']);
        }
        if ($to->getTimestamp() - $from->getTimestamp() > 86400 * 92) {
            throw ApiException::validation(['to' => 'Please request at most 92 days at a time.']);
        }

        // Idempotent housekeeping: anything that ended without being started
        // is recorded as missed before we report the week, so the board never
        // shows a stale "staffed" badge for a job nobody turned up to.
        $swept = ShiftRepository::sweepMissed();

        $filters = [
            'from' => $from->format('Y-m-d H:i:s'),
            'to'   => $to->format('Y-m-d H:i:s'),
        ];

        $siteId = $request->queryInt('site_id');
        if ($siteId !== null && $siteId > 0) {
            $filters['site_id'] = $siteId;
        }
        $status = $request->queryString('status');
        if ($status !== null) {
            $filters['status'] = $status;
        }
        if ($request->queryString('needs_attention') === '1') {
            $filters['needs_attention'] = true;
        }

        // A cleaner only ever sees their own plan.
        if ($user->isSupervisor()) {
            $userId = $request->queryInt('user_id');
            if ($userId !== null && $userId > 0) {
                $filters['user_id'] = $userId;
            }
        } else {
            $filters['user_id'] = $user->id();
        }

        return [
            'range'  => ['from' => $from->format('Y-m-d'), 'to' => $to->format('Y-m-d')],
            'shifts' => ShiftRepository::search($filters),
            'meta'   => ['swept_missed' => $swept],
        ];
    }

    /** @return array<string,mixed> */
    public static function show(Request $request): array
    {
        $user = CurrentUser::require($request);
        $shift = ShiftRepository::findOrFail($request->paramInt('id'));

        if (!$user->isSupervisor() && ($shift['assignee']['id'] ?? null) !== $user->id()) {
            throw ApiException::forbidden('You can only open your own shifts.');
        }

        return ['shift' => $shift];
    }

    /** Ranked substitute suggestions for one shift. */
    public static function candidates(Request $request): array
    {
        CurrentUser::requireSupervisor($request);
        $raw = ShiftRepository::rawOrFail($request->paramInt('id'));

        return [
            'shift'      => ShiftRepository::findOrFail((int) $raw['id']),
            'candidates' => SubstituteFinder::forShift($raw),
        ];
    }

    /** @return array<string,mixed> */
    public static function create(Request $request): array
    {
        $actor = CurrentUser::requireSupervisor($request);

        $v = new Validator($request->body);
        $siteId = $v->requiredInt('site_id');
        $startsAt = $v->requiredDateTime('starts_at');
        $endsAt = $v->requiredDateTime('ends_at');
        $userId = $v->optionalInt('user_id');
        $instructions = $v->optionalString('instructions', 255);
        $v->check();

        $tasks = [];
        if (isset($request->body['tasks']) && is_array($request->body['tasks'])) {
            foreach ($request->body['tasks'] as $label) {
                if (is_string($label) && trim($label) !== '') {
                    $tasks[] = trim($label);
                }
            }
        }

        $result = ShiftService::create(
            $actor,
            $siteId,
            $startsAt,
            $endsAt,
            $userId,
            $instructions,
            $tasks,
            $v->bool('override_skill'),
            $v->bool('override_hours')
        );

        return $result;
    }

    /** @return array<string,mixed> */
    public static function reschedule(Request $request): array
    {
        $actor = CurrentUser::requireSupervisor($request);

        $v = new Validator($request->body);
        $startsAt = $v->requiredDateTime('starts_at');
        $endsAt = $v->requiredDateTime('ends_at');
        $instructions = $v->optionalString('instructions', 255);
        $version = $v->optionalInt('version');
        $v->check();

        return ShiftService::reschedule(
            $actor,
            $request->paramInt('id'),
            $version,
            $startsAt,
            $endsAt,
            $instructions,
            $v->bool('override_skill'),
            $v->bool('override_hours')
        );
    }

    /** @return array<string,mixed> */
    public static function assign(Request $request): array
    {
        $actor = CurrentUser::requireSupervisor($request);

        $v = new Validator($request->body);
        $userId = $v->requiredInt('user_id');
        $version = $v->optionalInt('version');
        $v->check();

        return ShiftService::assign(
            $actor,
            $request->paramInt('id'),
            $userId,
            $version,
            $v->bool('override_skill'),
            $v->bool('override_hours'),
            $v->bool('force')
        );
    }

    /** @return array<string,mixed> */
    public static function unassign(Request $request): array
    {
        $actor = CurrentUser::requireSupervisor($request);

        $v = new Validator($request->body);
        $version = $v->optionalInt('version');
        $reason = $v->optionalString('reason', 255);
        $v->check();

        return ShiftService::unassign($actor, $request->paramInt('id'), $version, $reason);
    }

    /** @return array<string,mixed> */
    public static function cancel(Request $request): array
    {
        $actor = CurrentUser::requireSupervisor($request);

        $v = new Validator($request->body);
        $reason = $v->requiredString('reason', 255, 3);
        $version = $v->optionalInt('version');
        $v->check();

        return ShiftService::cancel($actor, $request->paramInt('id'), $version, $reason);
    }
}
