<?php

declare(strict_types=1);

namespace CleanShift\Http;

use RuntimeException;

/**
 * Every expected failure in the API is one of these. The HTTP status says how
 * the client should react, the machine-readable `code` says which rule tripped,
 * and `details` carries whatever the UI needs to render a useful dialog
 * (for example the current shift version on a VERSION_CONFLICT, or the list of
 * rules that an override would have to accept).
 */
class ApiException extends RuntimeException
{
    /** @param array<string,mixed> $details */
    public function __construct(
        private readonly int $status,
        // Not named $code: Exception already owns that property.
        private readonly string $errorCode,
        string $message,
        private readonly array $details = []
    ) {
        parent::__construct($message);
    }

    public function status(): int
    {
        return $this->status;
    }

    public function errorCode(): string
    {
        return $this->errorCode;
    }

    /** @return array<string,mixed> */
    public function details(): array
    {
        return $this->details;
    }

    /** @param array<string,mixed> $details */
    public static function badRequest(string $message, array $details = []): self
    {
        return new self(400, 'BAD_REQUEST', $message, $details);
    }

    public static function unauthorized(string $message = 'Authentication required.'): self
    {
        return new self(401, 'UNAUTHENTICATED', $message);
    }

    public static function forbidden(string $message = 'You do not have permission to do that.'): self
    {
        return new self(403, 'FORBIDDEN', $message);
    }

    public static function notFound(string $message = 'Not found.'): self
    {
        return new self(404, 'NOT_FOUND', $message);
    }

    /** @param array<string,mixed> $details */
    public static function conflict(string $code, string $message, array $details = []): self
    {
        return new self(409, $code, $message, $details);
    }

    /** @param array<string,mixed> $details */
    public static function unprocessable(string $code, string $message, array $details = []): self
    {
        return new self(422, $code, $message, $details);
    }

    /** @param array<string,string> $fieldErrors */
    public static function validation(array $fieldErrors): self
    {
        return new self(
            422,
            'VALIDATION_FAILED',
            'Some fields need fixing: ' . implode(', ', array_keys($fieldErrors)) . '.',
            ['fields' => $fieldErrors]
        );
    }
}
