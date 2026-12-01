<?php

declare(strict_types=1);

namespace CleanShift\Controller;

use CleanShift\Auth\CurrentUser;
use CleanShift\Http\ApiException;
use CleanShift\Http\Request;
use CleanShift\Http\Validator;
use CleanShift\Service\AuditLog;
use CleanShift\Service\CoverageService;
use CleanShift\Service\Notifier;
use DateTimeImmutable;

final class ActivityController
{
    /** Audit trail plus the simulated outbox, for the Activity page. */
    public static function index(Request $request): array
    {
        CurrentUser::requireSupervisor($request);

        $limit = $request->queryInt('limit', 60) ?? 60;

        return [
            'audit'         => AuditLog::recent($limit),
            'notifications' => Notifier::recent($limit),
        ];
    }

    /** Everything recorded against one shift, for the detail drawer. */
    public static function forShift(Request $request): array
    {
        CurrentUser::requireSupervisor($request);

        return ['audit' => AuditLog::recent(40, 'shift', $request->paramInt('id'))];
    }

    public static function coverage(Request $request): array
    {
        CurrentUser::requireSupervisor($request);

        $fromRaw = $request->queryString('from');
        $from = $fromRaw !== null ? Validator::parseDate($fromRaw) : new DateTimeImmutable('monday this week 00:00');
        if ($from === null) {
            throw ApiException::validation(['from' => 'Must be a date in YYYY-MM-DD form.']);
        }

        $toRaw = $request->queryString('to');
        $to = $toRaw !== null ? Validator::parseDate($toRaw) : $from->modify('+7 days');
        if ($to === null) {
            throw ApiException::validation(['to' => 'Must be a date in YYYY-MM-DD form.']);
        }
        if ($to <= $from) {
            throw ApiException::validation(['to' => 'The end of the range must be after the start.']);
        }

        return CoverageService::forRange($from, $to);
    }
}
