<?php

declare(strict_types=1);

namespace CleanShift;

/**
 * Configuration read from the environment (optionally seeded from .env).
 *
 * The defaults target a stock XAMPP / MAMP install so the demo runs with
 * zero configuration; anything sensitive is expected to come from the
 * environment in a real deployment.
 */
final class Config
{
    public static function get(string $key, ?string $default = null): ?string
    {
        $value = $_ENV[$key] ?? getenv($key);
        if ($value === false || $value === null || $value === '') {
            return $default;
        }
        return (string) $value;
    }

    public static function int(string $key, int $default): int
    {
        $value = self::get($key);
        return $value === null ? $default : (int) $value;
    }

    public static function bool(string $key, bool $default): bool
    {
        $value = self::get($key);
        if ($value === null) {
            return $default;
        }
        return in_array(strtolower($value), ['1', 'true', 'yes', 'on'], true);
    }

    public static function dsn(): string
    {
        return sprintf(
            'mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4',
            self::get('DB_HOST', '127.0.0.1'),
            self::int('DB_PORT', 3306),
            self::get('DB_NAME', 'cleaning_shift_demo')
        );
    }

    /** DSN without a database name - used by the setup script to CREATE DATABASE. */
    public static function serverDsn(): string
    {
        return sprintf(
            'mysql:host=%s;port=%d;charset=utf8mb4',
            self::get('DB_HOST', '127.0.0.1'),
            self::int('DB_PORT', 3306)
        );
    }

    public static function dbName(): string
    {
        return (string) self::get('DB_NAME', 'cleaning_shift_demo');
    }

    public static function dbUser(): string
    {
        return (string) self::get('DB_USER', 'root');
    }

    public static function dbPassword(): string
    {
        return (string) self::get('DB_PASS', '');
    }

    /**
     * Secret used to sign API tokens. A random per-boot fallback is used when
     * unset, which simply means tokens stop working after a restart - fine for
     * a demo, and better than shipping a fixed "secret".
     */
    public static function appSecret(): string
    {
        static $fallback = null;
        $configured = self::get('APP_SECRET');
        if ($configured !== null) {
            return $configured;
        }
        if ($fallback === null) {
            $fallback = bin2hex(random_bytes(16));
        }
        return $fallback;
    }

    public static function tokenTtlSeconds(): int
    {
        return self::int('APP_TOKEN_TTL', 60 * 60 * 12);
    }

    /** Allowing the demo reset endpoint is opt-out, since this build is a demo. */
    public static function demoResetEnabled(): bool
    {
        return self::bool('DEMO_ALLOW_RESET', true);
    }

    /** Comma separated list, or '*' for any origin (dev default). */
    public static function corsOrigins(): array
    {
        $raw = (string) self::get('CORS_ORIGINS', '*');
        return array_values(array_filter(array_map('trim', explode(',', $raw))));
    }
}
