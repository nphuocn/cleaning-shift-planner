<?php

declare(strict_types=1);

namespace CleanShift\Controller;

use CleanShift\Auth\CurrentUser;
use CleanShift\Auth\TokenService;
use CleanShift\Database;
use CleanShift\Http\ApiException;
use CleanShift\Http\Request;
use CleanShift\Http\Validator;

final class AuthController
{
    /** @return array<string,mixed> */
    public static function login(Request $request): array
    {
        $v = new Validator($request->body);
        $email = strtolower($v->requiredString('email', 160));
        $password = $v->requiredString('password', 200);
        $v->check();

        $user = Database::one(
            'SELECT id, full_name, email, role, password_hash, is_active FROM users WHERE email = ?',
            [$email]
        );

        // Same message and timing cost whether the address or the password is
        // wrong, so the endpoint does not confirm which accounts exist.
        if ($user === null || !password_verify($password, (string) $user['password_hash'])) {
            usleep(250_000);
            throw new ApiException(401, 'INVALID_CREDENTIALS', 'E-mail or password is incorrect.');
        }
        if ((int) $user['is_active'] !== 1) {
            throw ApiException::forbidden('This demo account has been deactivated.');
        }

        $issued = TokenService::issue((int) $user['id'], (string) $user['role']);

        return [
            'token'      => $issued['token'],
            'expires_at' => $issued['expires_at'],
            'user'       => [
                'id'        => (int) $user['id'],
                'full_name' => (string) $user['full_name'],
                'email'     => (string) $user['email'],
                'role'      => (string) $user['role'],
            ],
        ];
    }

    /** @return array<string,mixed> */
    public static function me(Request $request): array
    {
        return ['user' => CurrentUser::require($request)->toPublicArray()];
    }
}
