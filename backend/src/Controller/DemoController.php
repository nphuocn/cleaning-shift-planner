<?php

declare(strict_types=1);

namespace CleanShift\Controller;

use CleanShift\Auth\CurrentUser;
use CleanShift\Config;
use CleanShift\Demo\Seeder;
use CleanShift\Http\ApiException;
use CleanShift\Http\Request;

final class DemoController
{
    /**
     * Rebuild the fictitious dataset.
     *
     * Exists because a demo that can be broken by the person testing it is
     * not much of a demo. Supervisor-only, and switchable off with
     * DEMO_ALLOW_RESET=false so the same code could be deployed somewhere
     * this must not be reachable.
     *
     * @return array<string,mixed>
     */
    public static function reset(Request $request): array
    {
        if (!Config::demoResetEnabled()) {
            throw ApiException::forbidden('Demo reset is disabled in this environment.');
        }

        CurrentUser::requireSupervisor($request);

        return [
            'reset'    => true,
            'summary'  => Seeder::run(),
            'accounts' => Seeder::demoAccounts(),
        ];
    }

    /** Public: lets the sign-in screen show the demo logins. */
    public static function accounts(Request $request): array
    {
        return [
            'accounts' => Seeder::demoAccounts(),
            'password' => Seeder::DEMO_PASSWORD,
            'notice'   => 'Demo environment. All data is fictitious; no real customers, staff or systems are involved.',
        ];
    }
}
