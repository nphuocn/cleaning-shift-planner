<?php

declare(strict_types=1);

namespace CleanShift\Http;

/**
 * Pattern router. Patterns use `{name}` placeholders, e.g. /api/shifts/{id}.
 *
 * Keeps track of patterns that matched the path but not the method so that a
 * wrong verb gets a proper 405 with an Allow header instead of a vague 404.
 */
final class Router
{
    /** @var list<array{method:string,pattern:string,regex:string,names:list<string>,handler:callable}> */
    private array $routes = [];

    public function add(string $method, string $pattern, callable $handler): void
    {
        $names = [];
        $regex = preg_replace_callback(
            '/\{([a-zA-Z_][a-zA-Z0-9_]*)\}/',
            static function (array $m) use (&$names): string {
                $names[] = $m[1];
                return '([^/]+)';
            },
            $pattern
        );

        $this->routes[] = [
            'method'  => strtoupper($method),
            'pattern' => $pattern,
            'regex'   => '#^' . $regex . '$#',
            'names'   => $names,
            'handler' => $handler,
        ];
    }

    public function get(string $p, callable $h): void
    {
        $this->add('GET', $p, $h);
    }

    public function post(string $p, callable $h): void
    {
        $this->add('POST', $p, $h);
    }

    public function patch(string $p, callable $h): void
    {
        $this->add('PATCH', $p, $h);
    }

    public function delete(string $p, callable $h): void
    {
        $this->add('DELETE', $p, $h);
    }

    /**
     * Resolve and invoke. Returns whatever the handler returns, which the
     * front controller serialises as JSON.
     *
     * @return array<string,mixed>|list<mixed>|null
     */
    public function dispatch(Request $request): ?array
    {
        $allowedForPath = [];

        foreach ($this->routes as $route) {
            if (preg_match($route['regex'], $request->path, $matches) !== 1) {
                continue;
            }
            if ($route['method'] !== $request->method) {
                $allowedForPath[] = $route['method'];
                continue;
            }

            array_shift($matches);
            $params = [];
            foreach ($route['names'] as $i => $name) {
                $params[$name] = rawurldecode($matches[$i] ?? '');
            }
            $request->params = $params;

            return ($route['handler'])($request);
        }

        if ($allowedForPath !== []) {
            $allowed = implode(', ', array_values(array_unique($allowedForPath)));
            header('Allow: ' . $allowed);
            throw new ApiException(
                405,
                'METHOD_NOT_ALLOWED',
                sprintf('%s is not supported on %s.', $request->method, $request->path),
                ['allowed' => array_values(array_unique($allowedForPath))]
            );
        }

        throw ApiException::notFound(sprintf('No API route matches %s %s.', $request->method, $request->path));
    }
}
