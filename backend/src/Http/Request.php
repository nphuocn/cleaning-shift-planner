<?php

declare(strict_types=1);

namespace CleanShift\Http;

/**
 * Immutable view of the incoming request: method, path, query, decoded JSON
 * body and the bearer token. Malformed JSON is rejected here rather than
 * surfacing later as a confusing type error.
 */
final class Request
{
    /** @param array<string,mixed> $query @param array<string,mixed> $body */
    private function __construct(
        public readonly string $method,
        public readonly string $path,
        public readonly array $query,
        public readonly array $body,
        public readonly ?string $bearerToken,
        /** @var array<string,string> */
        public array $params = []
    ) {
    }

    public static function fromGlobals(): self
    {
        $method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
        $uri = $_SERVER['REQUEST_URI'] ?? '/';
        $path = parse_url($uri, PHP_URL_PATH) ?: '/';

        // Works both behind a rewrite (path = /api/shifts) and under the
        // PHP built-in server with a router script.
        $path = '/' . trim($path, '/');

        $raw = file_get_contents('php://input') ?: '';
        $body = [];
        if ($raw !== '') {
            $decoded = json_decode($raw, true);
            if (json_last_error() !== JSON_ERROR_NONE) {
                throw ApiException::badRequest(
                    'Request body is not valid JSON.',
                    ['json_error' => json_last_error_msg()]
                );
            }
            if (!is_array($decoded)) {
                throw ApiException::badRequest('Request body must be a JSON object.');
            }
            $body = $decoded;
        }

        return new self($method, $path, $_GET, $body, self::readBearerToken());
    }

    private static function readBearerToken(): ?string
    {
        $header = $_SERVER['HTTP_AUTHORIZATION'] ?? null;
        if ($header === null && function_exists('apache_request_headers')) {
            $headers = array_change_key_case(apache_request_headers(), CASE_LOWER);
            $header = $headers['authorization'] ?? null;
        }
        if (!is_string($header)) {
            return null;
        }
        if (preg_match('/^Bearer\s+(.+)$/i', trim($header), $m) === 1) {
            return trim($m[1]);
        }
        return null;
    }

    public function queryString(string $key, ?string $default = null): ?string
    {
        $value = $this->query[$key] ?? null;
        if ($value === null || $value === '' || !is_scalar($value)) {
            return $default;
        }
        return (string) $value;
    }

    public function queryInt(string $key, ?int $default = null): ?int
    {
        $value = $this->queryString($key);
        return $value === null ? $default : (int) $value;
    }

    public function param(string $key): string
    {
        return $this->params[$key] ?? '';
    }

    public function paramInt(string $key): int
    {
        return (int) $this->param($key);
    }
}
