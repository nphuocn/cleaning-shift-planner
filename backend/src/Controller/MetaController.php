<?php

declare(strict_types=1);

namespace CleanShift\Controller;

use CleanShift\Auth\CurrentUser;
use CleanShift\Config;
use CleanShift\Database;
use CleanShift\Http\Request;
use CleanShift\Service\Rules;

final class MetaController
{
    /**
     * One call the SPA makes after sign-in: sites, staff, competences and the
     * rule constants, so the client can render and pre-validate without
     * hard-coding any of them.
     *
     * @return array<string,mixed>
     */
    public static function bootstrap(Request $request): array
    {
        CurrentUser::require($request);

        $sites = Database::all(
            "SELECT id, name, address, city, travel_zone, access_info, contact_name, contact_phone, is_active
               FROM sites WHERE is_active = 1 ORDER BY name"
        );

        $siteSkills = [];
        foreach (
            Database::all(
                'SELECT ss.site_id, sk.code, sk.name
                   FROM site_skills ss JOIN skills sk ON sk.id = ss.skill_id
                  ORDER BY sk.name'
            ) as $row
        ) {
            $siteSkills[(int) $row['site_id']][] = ['code' => $row['code'], 'name' => $row['name']];
        }

        $staff = Database::all(
            "SELECT id, full_name, email, role, phone, weekly_max_hours, home_city
               FROM users WHERE is_active = 1 ORDER BY role DESC, full_name"
        );

        $userSkills = [];
        foreach (
            Database::all(
                'SELECT us.user_id, sk.code, sk.name
                   FROM user_skills us JOIN skills sk ON sk.id = us.skill_id
                  ORDER BY sk.name'
            ) as $row
        ) {
            $userSkills[(int) $row['user_id']][] = ['code' => $row['code'], 'name' => $row['name']];
        }

        return [
            'sites' => array_map(
                static function (array $site) use ($siteSkills): array {
                    $site['id'] = (int) $site['id'];
                    $site['required_skills'] = $siteSkills[$site['id']] ?? [];
                    return $site;
                },
                $sites
            ),
            'staff' => array_map(
                static function (array $user) use ($userSkills): array {
                    $user['id'] = (int) $user['id'];
                    $user['weekly_max_hours'] = (float) $user['weekly_max_hours'];
                    $user['skills'] = $userSkills[$user['id']] ?? [];
                    return $user;
                },
                $staff
            ),
            'skills' => array_map(
                static function (array $row): array {
                    $row['id'] = (int) $row['id'];
                    return $row;
                },
                Database::all('SELECT id, code, name FROM skills ORDER BY name')
            ),
            'rules' => [
                'travel_buffer_same_zone'   => Rules::TRAVEL_BUFFER_SAME_ZONE,
                'travel_buffer_cross_zone'  => Rules::TRAVEL_BUFFER_CROSS_ZONE,
                'busy_day_shift_count'      => Rules::BUSY_DAY_SHIFT_COUNT,
                'checkin_early_grace_min'   => Rules::CHECKIN_EARLY_GRACE_MINUTES,
                'checkin_late_threshold_min' => Rules::CHECKIN_LATE_THRESHOLD_MINUTES,
                'max_absence_days'          => Rules::MAX_ABSENCE_DAYS,
            ],
            'server_time' => date('Y-m-d H:i:s'),
            'demo'        => ['reset_enabled' => Config::demoResetEnabled()],
        ];
    }

    /** Unauthenticated liveness probe, also used by the setup script. */
    public static function health(Request $request): array
    {
        $dbOk = true;
        $detail = 'connected';
        try {
            Database::scalar('SELECT 1');
        } catch (\Throwable $e) {
            $dbOk = false;
            $detail = $e->getMessage();
        }

        return [
            'status'   => $dbOk ? 'ok' : 'degraded',
            'database' => ['ok' => $dbOk, 'name' => Config::dbName(), 'detail' => $detail],
            'time'     => date('c'),
            'environment' => 'demo',
        ];
    }
}
