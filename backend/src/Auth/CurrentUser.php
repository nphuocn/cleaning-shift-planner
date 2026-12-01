<?php

declare(strict_types=1);

namespace CleanShift\Auth;

use CleanShift\Database;
use CleanShift\Http\ApiException;
use CleanShift\Http\Request;

/**
 * Resolves the authenticated user for a request and answers the two
 * authorisation questions the API needs: "are you a supervisor?" and
 * "is this your own shift?".
 */
final class CurrentUser
{
    /** @param array<string,mixed> $row */
    private function __construct(public readonly array $row)
    {
    }

    public function id(): int
    {
        return (int) $this->row['id'];
    }

    public function role(): string
    {
        return (string) $this->row['role'];
    }

    public function name(): string
    {
        return (string) $this->row['full_name'];
    }

    public function isSupervisor(): bool
    {
        return $this->role() === 'supervisor';
    }

    /** @throws ApiException 401 when there is no valid token */
    public static function require(Request $request): self
    {
        if ($request->bearerToken === null) {
            throw ApiException::unauthorized('Missing Authorization header.');
        }

        $claims = TokenService::verify($request->bearerToken);

        $row = Database::one(
            'SELECT id, full_name, email, role, phone, weekly_max_hours, home_city, is_active
               FROM users WHERE id = ?',
            [$claims['uid']]
        );

        if ($row === null) {
            throw ApiException::unauthorized('The account on this token no longer exists.');
        }
        if ((int) $row['is_active'] !== 1) {
            throw ApiException::forbidden('This account has been deactivated.');
        }

        return new self($row);
    }

    /** @throws ApiException 403 when the caller is not a supervisor */
    public static function requireSupervisor(Request $request): self
    {
        $user = self::require($request);
        if (!$user->isSupervisor()) {
            throw ApiException::forbidden('Only supervisors can plan or reassign shifts.');
        }
        return $user;
    }

    /** @return array<string,mixed> */
    public function toPublicArray(): array
    {
        return [
            'id'               => $this->id(),
            'full_name'        => $this->name(),
            'email'            => (string) $this->row['email'],
            'role'             => $this->role(),
            'phone'            => $this->row['phone'],
            'weekly_max_hours' => (float) $this->row['weekly_max_hours'],
            'home_city'        => $this->row['home_city'],
        ];
    }
}
