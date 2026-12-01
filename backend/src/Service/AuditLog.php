<?php

declare(strict_types=1);

namespace CleanShift\Service;

use CleanShift\Auth\CurrentUser;
use CleanShift\Database;

/**
 * Append-only record of who changed what. Written inside the same transaction
 * as the change itself, so the log can never claim something that was rolled
 * back - which is the whole point of having it.
 */
final class AuditLog
{
    /** @param array<string,mixed> $payload */
    public static function write(
        string $entityType,
        ?int $entityId,
        string $action,
        string $summary,
        ?CurrentUser $actor = null,
        array $payload = []
    ): void {
        Database::run(
            'INSERT INTO audit_log (entity_type, entity_id, action, actor_user_id, actor_label, summary, payload)
             VALUES (?, ?, ?, ?, ?, ?, ?)',
            [
                $entityType,
                $entityId,
                $action,
                $actor?->id(),
                $actor !== null ? $actor->name() : 'system',
                mb_substr($summary, 0, 400),
                $payload === [] ? null : json_encode($payload, JSON_UNESCAPED_UNICODE),
            ]
        );
    }

    /** @return list<array<string,mixed>> */
    public static function recent(int $limit = 60, ?string $entityType = null, ?int $entityId = null): array
    {
        $limit = max(1, min(300, $limit));
        $sql = 'SELECT id, entity_type, entity_id, action, actor_user_id, actor_label, summary, payload, created_at
                  FROM audit_log';
        $params = [];
        if ($entityType !== null) {
            $sql .= ' WHERE entity_type = ?';
            $params[] = $entityType;
            if ($entityId !== null) {
                $sql .= ' AND entity_id = ?';
                $params[] = $entityId;
            }
        }
        $sql .= ' ORDER BY id DESC LIMIT ' . $limit;

        return array_map(
            static function (array $row): array {
                $row['payload'] = $row['payload'] !== null
                    ? json_decode((string) $row['payload'], true)
                    : null;
                return $row;
            },
            Database::all($sql, $params)
        );
    }
}
