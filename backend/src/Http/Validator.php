<?php

declare(strict_types=1);

namespace CleanShift\Http;

use DateTimeImmutable;

/**
 * Collects field errors instead of throwing on the first one, so the client
 * can highlight every bad input in a form in a single round trip.
 *
 * Usage:
 *     $v = new Validator($request->body);
 *     $userId = $v->requiredInt('user_id');
 *     $from   = $v->requiredDateTime('starts_at');
 *     $v->check();   // throws a 422 VALIDATION_FAILED if anything failed
 */
final class Validator
{
    /** @var array<string,string> */
    private array $errors = [];

    /** @param array<string,mixed> $data */
    public function __construct(private readonly array $data)
    {
    }

    public function has(string $field): bool
    {
        return array_key_exists($field, $this->data)
            && $this->data[$field] !== null
            && $this->data[$field] !== '';
    }

    public function fail(string $field, string $message): void
    {
        $this->errors[$field] ??= $message;
    }

    public function requiredInt(string $field, int $min = 1): int
    {
        if (!$this->has($field)) {
            $this->fail($field, 'This field is required.');
            return 0;
        }
        $raw = $this->data[$field];
        if (!is_numeric($raw)) {
            $this->fail($field, 'Must be a number.');
            return 0;
        }
        $value = (int) $raw;
        if ($value < $min) {
            $this->fail($field, "Must be at least $min.");
            return 0;
        }
        return $value;
    }

    public function optionalInt(string $field, ?int $default = null): ?int
    {
        if (!$this->has($field)) {
            return $default;
        }
        return $this->requiredInt($field);
    }

    public function requiredString(string $field, int $max = 255, int $min = 1): string
    {
        if (!$this->has($field)) {
            $this->fail($field, 'This field is required.');
            return '';
        }
        $raw = $this->data[$field];
        if (!is_string($raw)) {
            $this->fail($field, 'Must be text.');
            return '';
        }
        $value = trim($raw);
        if (mb_strlen($value) < $min) {
            $this->fail($field, "Must be at least $min characters.");
            return '';
        }
        if (mb_strlen($value) > $max) {
            $this->fail($field, "Must be at most $max characters.");
            return mb_substr($value, 0, $max);
        }
        return $value;
    }

    public function optionalString(string $field, int $max = 255): ?string
    {
        if (!$this->has($field)) {
            return null;
        }
        return $this->requiredString($field, $max);
    }

    /** @param list<string> $allowed */
    public function enum(string $field, array $allowed, ?string $default = null): string
    {
        if (!$this->has($field)) {
            if ($default !== null) {
                return $default;
            }
            $this->fail($field, 'This field is required.');
            return '';
        }
        $value = (string) $this->data[$field];
        if (!in_array($value, $allowed, true)) {
            $this->fail($field, 'Must be one of: ' . implode(', ', $allowed) . '.');
            return $default ?? '';
        }
        return $value;
    }

    public function bool(string $field, bool $default = false): bool
    {
        if (!array_key_exists($field, $this->data)) {
            return $default;
        }
        $raw = $this->data[$field];
        if (is_bool($raw)) {
            return $raw;
        }
        return in_array(strtolower((string) $raw), ['1', 'true', 'yes', 'on'], true);
    }

    /**
     * Accepts 'YYYY-MM-DD HH:MM', 'YYYY-MM-DDTHH:MM' and the same with seconds,
     * which covers both hand-written API calls and HTML datetime-local inputs.
     */
    public function requiredDateTime(string $field): ?DateTimeImmutable
    {
        if (!$this->has($field)) {
            $this->fail($field, 'This field is required.');
            return null;
        }
        $parsed = self::parseDateTime((string) $this->data[$field]);
        if ($parsed === null) {
            $this->fail($field, 'Must be a date and time, e.g. 2026-12-01 08:00.');
        }
        return $parsed;
    }

    public function optionalDateTime(string $field): ?DateTimeImmutable
    {
        if (!$this->has($field)) {
            return null;
        }
        return $this->requiredDateTime($field);
    }

    public static function parseDateTime(string $value): ?DateTimeImmutable
    {
        $value = trim($value);
        foreach (['Y-m-d H:i:s', 'Y-m-d H:i', 'Y-m-d\TH:i:s', 'Y-m-d\TH:i'] as $format) {
            $dt = DateTimeImmutable::createFromFormat($format, $value);
            $errors = DateTimeImmutable::getLastErrors();
            $hasProblems = is_array($errors) && (($errors['warning_count'] ?? 0) + ($errors['error_count'] ?? 0)) > 0;
            if ($dt instanceof DateTimeImmutable && !$hasProblems) {
                return $dt->setTime((int) $dt->format('H'), (int) $dt->format('i'), (int) $dt->format('s'));
            }
        }
        return null;
    }

    public static function parseDate(string $value): ?DateTimeImmutable
    {
        $dt = DateTimeImmutable::createFromFormat('!Y-m-d', trim($value));
        $errors = DateTimeImmutable::getLastErrors();
        $hasProblems = is_array($errors) && (($errors['warning_count'] ?? 0) + ($errors['error_count'] ?? 0)) > 0;
        return ($dt instanceof DateTimeImmutable && !$hasProblems) ? $dt : null;
    }

    /** @return array<string,string> */
    public function errors(): array
    {
        return $this->errors;
    }

    /** Throws a single 422 carrying every field error found so far. */
    public function check(): void
    {
        if ($this->errors !== []) {
            throw ApiException::validation($this->errors);
        }
    }
}
