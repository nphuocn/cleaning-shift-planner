<?php

declare(strict_types=1);

namespace CleanShift\Auth;

use CleanShift\Config;
use CleanShift\Http\ApiException;

/**
 * Stateless signed tokens: base64url(payload) . '.' . HMAC-SHA256(payload).
 *
 * A JWT library would be the production answer, but this demo has to run
 * without Composer, and the same security properties that matter here
 * (tamper-proof, expiring, constant-time comparison) are easy to get right
 * in a few lines.
 */
final class TokenService
{
    public static function issue(int $userId, string $role): array
    {
        $expiresAt = time() + Config::tokenTtlSeconds();
        $payload = [
            'uid' => $userId,
            'rol' => $role,
            'exp' => $expiresAt,
            // Nonce so two tokens issued in the same second differ.
            'jti' => bin2hex(random_bytes(8)),
        ];

        $encoded = self::b64UrlEncode((string) json_encode($payload));
        $signature = self::b64UrlEncode(self::sign($encoded));

        return [
            'token'      => $encoded . '.' . $signature,
            'expires_at' => date('c', $expiresAt),
        ];
    }

    /**
     * @return array{uid:int,rol:string,exp:int}
     * @throws ApiException on a malformed, forged or expired token
     */
    public static function verify(string $token): array
    {
        $parts = explode('.', $token);
        if (count($parts) !== 2) {
            throw ApiException::unauthorized('Malformed access token.');
        }
        [$encoded, $signature] = $parts;

        $expected = self::b64UrlEncode(self::sign($encoded));
        if (!hash_equals($expected, $signature)) {
            throw ApiException::unauthorized('Access token signature is not valid.');
        }

        $decoded = json_decode(self::b64UrlDecode($encoded), true);
        if (!is_array($decoded) || !isset($decoded['uid'], $decoded['exp'])) {
            throw ApiException::unauthorized('Access token payload is not valid.');
        }
        if ((int) $decoded['exp'] < time()) {
            throw new ApiException(401, 'TOKEN_EXPIRED', 'Your session has expired. Please sign in again.');
        }

        return [
            'uid' => (int) $decoded['uid'],
            'rol' => (string) ($decoded['rol'] ?? 'cleaner'),
            'exp' => (int) $decoded['exp'],
        ];
    }

    private static function sign(string $data): string
    {
        return hash_hmac('sha256', $data, Config::appSecret(), true);
    }

    private static function b64UrlEncode(string $raw): string
    {
        return rtrim(strtr(base64_encode($raw), '+/', '-_'), '=');
    }

    private static function b64UrlDecode(string $encoded): string
    {
        $padded = str_pad(strtr($encoded, '-_', '+/'), (int) (ceil(strlen($encoded) / 4) * 4), '=');
        return base64_decode($padded, true) ?: '';
    }
}
