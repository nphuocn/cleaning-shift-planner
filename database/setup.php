<?php

declare(strict_types=1);

/**
 * One-command database setup for the CleanShift demo.
 *
 *   php database/setup.php            create database + schema + demo data
 *   php database/setup.php --seed     re-seed only (keeps the schema)
 *   php database/setup.php --check    connection + row-count report
 *
 * Reads connection settings from .env (see .env.example) or the environment.
 */

require __DIR__ . '/../backend/src/bootstrap.php';

use CleanShift\Config;
use CleanShift\Database;
use CleanShift\Demo\Seeder;

$args = array_slice($argv, 1);
$mode = 'install';
foreach ($args as $arg) {
    if ($arg === '--seed') {
        $mode = 'seed';
    } elseif ($arg === '--check') {
        $mode = 'check';
    } elseif ($arg === '--help' || $arg === '-h') {
        echo "Usage: php database/setup.php [--seed|--check]\n";
        exit(0);
    } else {
        fwrite(STDERR, "Unknown option: $arg\n");
        exit(2);
    }
}

function say(string $message): void
{
    echo $message . PHP_EOL;
}

function fail(string $message, ?Throwable $e = null): never
{
    fwrite(STDERR, 'ERROR: ' . $message . PHP_EOL);
    if ($e !== null) {
        fwrite(STDERR, '       ' . $e->getMessage() . PHP_EOL);
    }
    exit(1);
}

$dbName = Config::dbName();

say('CleanShift demo setup');
say(str_repeat('-', 48));
say(sprintf('Host      : %s:%s', Config::get('DB_HOST', '127.0.0.1'), Config::get('DB_PORT', '3306')));
say(sprintf('Database  : %s', $dbName));
say(sprintf('User      : %s', Config::dbUser()));
say('');

if ($mode === 'install') {
    // Connect without a database first so we can create it.
    try {
        $server = new PDO(
            Config::serverDsn(),
            Config::dbUser(),
            Config::dbPassword(),
            [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]
        );
    } catch (PDOException $e) {
        fail(
            'Could not connect to the MySQL/MariaDB server. Start it (XAMPP: start MySQL; '
            . 'Docker: docker compose up -d db) and check DB_HOST/DB_USER/DB_PASS.',
            $e
        );
    }

    // Identifier, not a value - so validate instead of binding.
    if (preg_match('/^[A-Za-z0-9_]+$/', $dbName) !== 1) {
        fail("Refusing to use database name '$dbName': letters, numbers and underscores only.");
    }

    try {
        $server->exec(
            "CREATE DATABASE IF NOT EXISTS `$dbName` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
        );
        say("[1/3] Database `$dbName` ready.");
    } catch (PDOException $e) {
        fail("Could not create database `$dbName`.", $e);
    }

    $schemaFile = __DIR__ . '/schema.sql';
    $sql = file_get_contents($schemaFile);
    if ($sql === false) {
        fail("Could not read $schemaFile");
    }

    try {
        $pdo = Database::pdo();
        // The schema file is a trusted, statement-per-semicolon DDL script.
        $pdo->exec($sql);
        say('[2/3] Schema applied (10 tables).');
    } catch (Throwable $e) {
        fail('Applying the schema failed.', $e);
    }
}

if ($mode === 'install' || $mode === 'seed') {
    try {
        $summary = Seeder::run();
    } catch (Throwable $e) {
        fail('Seeding the demo data failed.', $e);
    }

    say(sprintf(
        '[3/3] Demo data seeded: %d staff, %d sites, %d shifts, %d checklist items.',
        $summary['users'],
        $summary['sites'],
        $summary['shifts'],
        $summary['tasks']
    ));
    say('');
    say('Demo sign-in (all accounts share the same password):');
    foreach (Seeder::demoAccounts() as $account) {
        say(sprintf('  %-28s %-10s  password: %s', $account['email'], $account['role'], $summary['password']));
    }
    say('');
    say(sprintf('Suggested test day (the engineered sick-leave scenario): %s', $summary['showcase_date']));
    say('');
    say('All data is fictitious. No real people, customers or external systems are involved.');
}

if ($mode === 'check') {
    try {
        $tables = ['skills', 'users', 'sites', 'shifts', 'shift_tasks', 'absences', 'notifications', 'audit_log'];
        foreach ($tables as $table) {
            $count = Database::scalar("SELECT COUNT(*) FROM $table");
            say(sprintf('  %-16s %6d rows', $table, (int) $count));
        }
        say('');
        say('Connection OK.');
    } catch (Throwable $e) {
        fail('Check failed. Has setup been run?', $e);
    }
}

exit(0);
