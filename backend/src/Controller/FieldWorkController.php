<?php

declare(strict_types=1);

namespace CleanShift\Controller;

use CleanShift\Auth\CurrentUser;
use CleanShift\Http\Request;
use CleanShift\Http\Validator;
use CleanShift\Service\FieldWorkService;

final class FieldWorkController
{
    /** @return array<string,mixed> */
    public static function checkIn(Request $request): array
    {
        $actor = CurrentUser::require($request);
        $v = new Validator($request->body);
        $version = $v->optionalInt('version');
        $v->check();

        return FieldWorkService::checkIn($actor, $request->paramInt('id'), $version);
    }

    /** @return array<string,mixed> */
    public static function checkOut(Request $request): array
    {
        $actor = CurrentUser::require($request);
        $v = new Validator($request->body);
        $version = $v->optionalInt('version');
        $note = $v->optionalString('note', 500);
        $v->check();

        return FieldWorkService::checkOut($actor, $request->paramInt('id'), $version, $note);
    }

    /** @return array<string,mixed> */
    public static function setTask(Request $request): array
    {
        $actor = CurrentUser::require($request);
        $v = new Validator($request->body);
        $isDone = $v->bool('is_done');
        $v->check();

        return [
            'shift' => FieldWorkService::setTaskDone(
                $actor,
                $request->paramInt('id'),
                $request->paramInt('taskId'),
                $isDone
            ),
            'warnings' => [],
        ];
    }
}
