<?php

declare(strict_types=1);

namespace CleanShift\Controller;

use CleanShift\Auth\CurrentUser;
use CleanShift\Http\Request;
use CleanShift\Http\Validator;
use CleanShift\Service\AbsenceService;

final class AbsenceController
{
    /** @return array<string,mixed> */
    public static function index(Request $request): array
    {
        $user = CurrentUser::require($request);

        $status = $request->queryString('status', 'active');
        $userId = $user->isSupervisor() ? $request->queryInt('user_id') : $user->id();

        return ['absences' => AbsenceService::list($userId, $status)];
    }

    /**
     * The main workflow entry point: report an absence and get back the
     * impact report (what was released, what could not be, who can cover).
     *
     * @return array<string,mixed>
     */
    public static function store(Request $request): array
    {
        $actor = CurrentUser::require($request);

        $v = new Validator($request->body);
        // A cleaner reporting their own absence may omit user_id.
        $userId = $v->optionalInt('user_id', $actor->id()) ?? $actor->id();
        $reason = $v->enum('reason', ['sick', 'vacation', 'training', 'other'], 'sick');
        $startsAt = $v->requiredDateTime('starts_at');
        $endsAt = $v->requiredDateTime('ends_at');
        $note = $v->optionalString('note', 255);
        $v->check();

        return AbsenceService::report($actor, $userId, $reason, $startsAt, $endsAt, $note);
    }

    /** @return array<string,mixed> */
    public static function cancel(Request $request): array
    {
        $actor = CurrentUser::require($request);
        return AbsenceService::cancel($actor, $request->paramInt('id'));
    }
}
