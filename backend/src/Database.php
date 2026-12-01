<?php

declare(strict_types=1);

namespace CleanShift;

use CleanShift\Http\ApiException;
use PDO;
use PDOException;
use Throwable;

/**
 * Thin PDO wrapper: one shared connection, exceptions on error, and a
 * transaction helper that always rolls back on failure.
 */
final class Database
{
    private static ?PDO $pdo = null;

    public static function pdo(): PDO
    {
        if (self::$pdo instanceof PDO) {
            return self::$pdo;
        }

        try {
            self::$pdo = new PDO(
                Config::dsn(),
                Config::dbUser(),
                Config::dbPassword(),
                [
                    PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
                    PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                    PDO::ATTR_EMULATE_PREPARES   => false,
                    PDO::ATTR_STRINGIFY_FETCHES  => false,
                ]
            );
            // Keep PHP and MySQL on the same wall clock, otherwise "now"
            // comparisons in SQL and PHP disagree.
            self::$pdo->exec("SET time_zone = '" . date('P') . "'");
        } catch (PDOException $e) {
            throw new ApiException(
                503,
                'DATABASE_UNAVAILABLE',
                'Could not connect to the demo database. Is MySQL running and has database/setup.php been run?',
                ['database' => Config::dbName(), 'driver_message' => $e->getMessage()]
            );
        }

        return self::$pdo;
    }

    /** @param array<string,mixed>|list<mixed> $params */
    public static function run(string $sql, array $params = []): \PDOStatement
    {
        $stmt = self::pdo()->prepare($sql);
        $stmt->execute($params);
        return $stmt;
    }

    /**
     * @param array<string,mixed>|list<mixed> $params
     * @return array<string,mixed>|null
     */
    public static function one(string $sql, array $params = []): ?array
    {
        $row = self::run($sql, $params)->fetch();
        return $row === false ? null : $row;
    }

    /**
     * @param array<string,mixed>|list<mixed> $params
     * @return list<array<string,mixed>>
     */
    public static function all(string $sql, array $params = []): array
    {
        return self::run($sql, $params)->fetchAll();
    }

    /** @param array<string,mixed>|list<mixed> $params */
    public static function scalar(string $sql, array $params = []): mixed
    {
        $value = self::run($sql, $params)->fetchColumn();
        return $value === false ? null : $value;
    }

    public static function lastInsertId(): int
    {
        return (int) self::pdo()->lastInsertId();
    }

    /**
     * Run $fn inside a transaction. Any throwable rolls the whole thing back,
     * which is what keeps a half-applied re-staffing out of the database.
     *
     * @template T
     * @param callable():T $fn
     * @return T
     */
    public static function transaction(callable $fn): mixed
    {
        $pdo = self::pdo();
        $owned = !$pdo->inTransaction();
        if ($owned) {
            $pdo->beginTransaction();
        }
        try {
            $result = $fn();
            if ($owned) {
                $pdo->commit();
            }
            return $result;
        } catch (Throwable $e) {
            if ($owned && $pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }
    }
}
