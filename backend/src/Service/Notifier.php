<?php

declare(strict_types=1);

namespace CleanShift\Service;

use CleanShift\Database;

/**
 * Simulated outbound messaging.
 *
 * In a real deployment this would hand off to an SMS gateway or push service.
 * In this demo it deliberately does NOT: messages are written to the
 * `notifications` table and displayed in the UI's Outbox so the workflow can
 * be inspected end to end without any external system, phone number or
 * e-mail address ever being touched.
 */
final class Notifier
{
    public static function queue(
        ?int $recipientUserId,
        string $recipientLabel,
        string $channel,
        string $subject,
        string $body,
        ?int $shiftId = null
    ): void {
        $channel = in_array($channel, ['sms', 'email', 'push'], true) ? $channel : 'sms';

        Database::run(
            'INSERT INTO notifications (recipient_user_id, recipient_label, channel, subject, body, shift_id)
             VALUES (?, ?, ?, ?, ?, ?)',
            [
                $recipientUserId,
                mb_substr($recipientLabel, 0, 160),
                $channel,
                mb_substr($subject, 0, 160),
                mb_substr($body, 0, 1000),
                $shiftId,
            ]
        );
    }

    /** @return list<array<string,mixed>> */
    public static function recent(int $limit = 50): array
    {
        $limit = max(1, min(200, $limit));
        return Database::all(
            'SELECT n.id, n.recipient_user_id, n.recipient_label, n.channel, n.subject, n.body,
                    n.shift_id, n.created_at
               FROM notifications n
              ORDER BY n.id DESC
              LIMIT ' . $limit
        );
    }
}
