<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * Protects the external integration API with a shared secret.
 *
 * The key may be sent either as "X-API-Key: <key>" or as
 * "Authorization: Bearer <key>".
 */
class VerifyIntegrationKey
{
    public function handle(Request $request, Closure $next): Response
    {
        $expected = (string) config('integration.key');

        if ($expected === '') {
            return response()->json([
                'message' => 'Integration API is not configured. Set INTEGRATION_API_KEY on the server.',
            ], 503);
        }

        $provided = (string) $request->header('X-API-Key', '');

        if ($provided === '') {
            $auth = (string) $request->header('Authorization', '');
            if (stripos($auth, 'Bearer ') === 0) {
                $provided = trim(substr($auth, 7));
            }
        }

        if ($provided === '' || !hash_equals($expected, $provided)) {
            return response()->json([
                'message' => 'Unauthorized. Send a valid API key via the X-API-Key header.',
            ], 401);
        }

        return $next($request);
    }
}
