<?php

declare(strict_types=1);

/**
 * CleanShift demo API - front controller.
 *
 * Every request enters here. Routes are declared in one block so the whole
 * API surface is readable at a glance, and every throwable is funnelled into
 * a single JSON error envelope:
 *
 *     { "error": { "code": "DOUBLE_BOOKED", "message": "...", "details": {...} } }
 *
 * Expected failures carry a meaningful code and HTTP status (see ApiException).
 * Anything unexpected becomes a 500 with a generic message, and the real
 * detail is only included when APP_DEBUG is on.
 */

require __DIR__ . '/../src/bootstrap.php';

use CleanShift\Config;
use CleanShift\Controller\AbsenceController;
use CleanShift\Controller\ActivityController;
use CleanShift\Controller\AuthController;
use CleanShift\Controller\DemoController;
use CleanShift\Controller\FieldWorkController;
use CleanShift\Controller\MetaController;
use CleanShift\Controller\ShiftController;
use CleanShift\Http\ApiException;
use CleanShift\Http\Request;
use CleanShift\Http\Response;
use CleanShift\Http\Router;

Response::cors();

// Browsers send a preflight for the JSON + Authorization combination.
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'OPTIONS') {
    http_response_code(204);
    exit;
}

$router = new Router();

// --- public ---------------------------------------------------------
$router->get('/api/health', [MetaController::class, 'health']);
$router->get('/api/demo/accounts', [DemoController::class, 'accounts']);
$router->post('/api/auth/login', [AuthController::class, 'login']);

// --- authenticated --------------------------------------------------
$router->get('/api/auth/me', [AuthController::class, 'me']);
$router->get('/api/meta', [MetaController::class, 'bootstrap']);

$router->get('/api/shifts', [ShiftController::class, 'index']);
$router->post('/api/shifts', [ShiftController::class, 'create']);
$router->get('/api/shifts/{id}', [ShiftController::class, 'show']);
$router->patch('/api/shifts/{id}', [ShiftController::class, 'reschedule']);
$router->get('/api/shifts/{id}/candidates', [ShiftController::class, 'candidates']);
$router->get('/api/shifts/{id}/activity', [ActivityController::class, 'forShift']);
$router->post('/api/shifts/{id}/assign', [ShiftController::class, 'assign']);
$router->post('/api/shifts/{id}/unassign', [ShiftController::class, 'unassign']);
$router->post('/api/shifts/{id}/cancel', [ShiftController::class, 'cancel']);
$router->post('/api/shifts/{id}/check-in', [FieldWorkController::class, 'checkIn']);
$router->post('/api/shifts/{id}/check-out', [FieldWorkController::class, 'checkOut']);
$router->patch('/api/shifts/{id}/tasks/{taskId}', [FieldWorkController::class, 'setTask']);

$router->get('/api/absences', [AbsenceController::class, 'index']);
$router->post('/api/absences', [AbsenceController::class, 'store']);
$router->delete('/api/absences/{id}', [AbsenceController::class, 'cancel']);

$router->get('/api/activity', [ActivityController::class, 'index']);
$router->get('/api/coverage', [ActivityController::class, 'coverage']);

$router->post('/api/demo/reset', [DemoController::class, 'reset']);

try {
    $request = Request::fromGlobals();
    $payload = $router->dispatch($request);

    // Creating a shift is the only route that returns 201.
    $created = $request->method === 'POST' && $request->path === '/api/shifts';
    Response::json($payload ?? [], $created ? 201 : 200);
} catch (ApiException $e) {
    Response::error($e->status(), $e->errorCode(), $e->getMessage(), $e->details());
} catch (Throwable $e) {
    // Never leak internals by default; the demo can be run with APP_DEBUG=true.
    error_log(sprintf('[cleanshift] %s: %s in %s:%d', $e::class, $e->getMessage(), $e->getFile(), $e->getLine()));

    $details = [];
    if (Config::bool('APP_DEBUG', false)) {
        $details = [
            'exception' => $e::class,
            'detail'    => $e->getMessage(),
            'at'        => $e->getFile() . ':' . $e->getLine(),
        ];
    }

    Response::error(500, 'INTERNAL_ERROR', 'Something went wrong on the server.', $details);
}
