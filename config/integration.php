<?php

return [

    /*
    |--------------------------------------------------------------------------
    | Integration API
    |--------------------------------------------------------------------------
    |
    | Shared secret an external system must send on every /api/integration
    | request. Send it as an "X-API-Key" header or as a Bearer token.
    |
    */

    'key' => env('INTEGRATION_API_KEY'),

    'per_page' => (int) env('INTEGRATION_PER_PAGE', 100),

    'max_per_page' => 500,

    /*
    |--------------------------------------------------------------------------
    | Outgoing webhooks
    |--------------------------------------------------------------------------
    |
    | Every attendance tap is POSTed to the partner URL, signed with HMAC-SHA256
    | using the webhook secret. Falls back to the API key as the secret.
    |
    */

    'webhooks' => [
        'enabled' => filter_var(env('INTEGRATION_WEBHOOK_ENABLED', true), FILTER_VALIDATE_BOOL),
        'url' => env('INTEGRATION_WEBHOOK_URL'),
        'secret' => env('INTEGRATION_WEBHOOK_SECRET', env('INTEGRATION_API_KEY')),
        'timeout' => (int) env('INTEGRATION_WEBHOOK_TIMEOUT', 5),
    ],

];
