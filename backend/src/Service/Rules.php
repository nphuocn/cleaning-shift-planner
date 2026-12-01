<?php

declare(strict_types=1);

namespace CleanShift\Service;

/**
 * Tunables for the planning rules, in one place so the numbers are not
 * scattered through the query layer.
 */
final class Rules
{
    /** Minutes of slack needed between two shifts in the same travel zone. */
    public const TRAVEL_BUFFER_SAME_ZONE = 20;

    /** Minutes of slack needed when the cleaner has to cross zones. */
    public const TRAVEL_BUFFER_CROSS_ZONE = 45;

    /** More shifts than this in one day is flagged as a heavy day. */
    public const BUSY_DAY_SHIFT_COUNT = 3;

    /** A cleaner may check in at most this many minutes before the start. */
    public const CHECKIN_EARLY_GRACE_MINUTES = 30;

    /** Minutes after the planned start before a check-in counts as late. */
    public const CHECKIN_LATE_THRESHOLD_MINUTES = 10;

    /** An absence longer than this is almost certainly a typo. */
    public const MAX_ABSENCE_DAYS = 60;

    /** Severity levels used by the conflict findings. */
    public const SEVERITY_HARD = 'hard';   // never assignable
    public const SEVERITY_SOFT = 'soft';   // assignable only with an explicit override
    public const SEVERITY_INFO = 'info';   // shown to the planner, never blocks

    /** Which override flag clears which soft rule. */
    public const OVERRIDE_FOR_CODE = [
        'SKILL_MISMATCH'      => 'override_skill',
        'MAX_HOURS_EXCEEDED'  => 'override_hours',
    ];
}
