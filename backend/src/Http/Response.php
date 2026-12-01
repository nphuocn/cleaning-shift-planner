<?php

declare(strict_types=1);

namespace CleanShift\Http;

use CleanShift\Config;

final class Response
{
    /** @param array<string,mixed>|list<mixed> $data */
    public static function json(array $data, int $status = 200): void
    {
        http_response_code($status);
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: no-store');
        echo json_encode(
            $data,
            JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION
        );
    }

    /** @param array<string,mixed> $details */
    public static function error(int $status, string $code, string $message, array $details = []): void
    {
        $payload = ['error' => ['code' => $code, 'message' => $message]];
        if ($details !== []) {
            $payload['error']['details'] = $details;
        }
        self::json($payload, $status);
    }

    public static function cors(): void
    {
        $allowed = Config::corsOrigins();
        $origin = $_SERVER['HTTP_ORIGIN'] ?? null;

        if (in_array('*', $allowed, true)) {
            // Dev default. Echo the origin back when present so that
            // credentialed fetches from the Vite dev server also work.
            header('Access-Control-Allow-Origin: ' . ($origin ?? '*'));
            header('Vary: Origin');
        } elseif (is_string($origin) && in_array($origin, $allowed, true)) {
            header('Access-Control-Allow-Origin: ' . $origin);
            header('Vary: Origin');
        }

        header('Access-Control-Allow-Methods: GET, POST, PATCH, PUT, DELETE, OPTIONS');
        header('Access-Control-Allow-Headers: Content-Type, Authorization, X-Requested-With');
        header('Access-Control-Max-Age: 600');
    }
}
