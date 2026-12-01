<?php

declare(strict_types=1);

/**
 * Router script for PHP's built-in server:
 *
 *     php -S 127.0.0.1:8080 -t backend/public backend/public/router.php
 *
 * Real files (if any are ever placed here) are served as-is; everything else
 * goes to the front controller, which is what Apache's .htaccess does too.
 */

$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$candidate = __DIR__ . $path;

if ($path !== '/' && !str_contains($path, '..') && is_file($candidate)) {
    return false;
}

require __DIR__ . '/index.php';
