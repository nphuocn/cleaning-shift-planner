<?php

declare(strict_types=1);

/**
 * Bootstrap for the CleanShift demo API.
 *
 * Deliberately Composer-free: the demo must start with nothing but PHP 8.1+
 * and a MySQL/MariaDB server, so we register a tiny PSR-4 style autoloader
 * for the `CleanShift\` namespace instead of pulling in a dependency tree.
 */

const CLEANSHIFT_SRC = __DIR__;
const CLEANSHIFT_ROOT = __DIR__ . '/../..';

spl_autoload_register(static function (string $class): void {
    $prefix = 'CleanShift\\';
    if (!str_starts_with($class, $prefix)) {
        return;
    }
    $relative = substr($class, strlen($prefix));
    $path = CLEANSHIFT_SRC . '/' . str_replace('\\', '/', $relative) . '.php';
    if (is_file($path)) {
        require $path;
    }
});

/**
 * Minimal .env reader. Values already present in the real environment win,
 * so a container can override the file without editing it.
 */
function cleanshift_load_env(string $file): void
{
    if (!is_file($file)) {
        return;
    }
    foreach (file($file, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) ?: [] as $line) {
        $line = trim($line);
        if ($line === '' || str_starts_with($line, '#')) {
            continue;
        }
        $parts = explode('=', $line, 2);
        if (count($parts) !== 2) {
            continue;
        }
        $key = trim($parts[0]);
        $value = trim($parts[1]);
        // Strip one layer of matching quotes.
        if (strlen($value) >= 2) {
            $first = $value[0];
            if (($first === '"' || $first === "'") && str_ends_with($value, $first)) {
                $value = substr($value, 1, -1);
            }
        }
        if (getenv($key) === false && !isset($_ENV[$key])) {
            putenv("$key=$value");
            $_ENV[$key] = $value;
        }
    }
}

cleanshift_load_env(CLEANSHIFT_ROOT . '/.env');

date_default_timezone_set(\CleanShift\Config::get('APP_TIMEZONE', 'Europe/Helsinki'));
