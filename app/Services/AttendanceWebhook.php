<?php

namespace App\Services;

use App\Models\AttendanceLog;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;

/**
 * Builds and delivers attendance webhook events to the partner system.
 *
 * Every request is a JSON POST signed with HMAC-SHA256 so the receiver can
 * verify it really came from KM100:
 *
 *   X-KM100-Event:      attendance.tap
 *   X-KM100-Delivery:   <unique id, retries reuse it so the receiver can dedupe>
 *   X-KM100-Signature:  sha256=<hex hmac of the raw body with the webhook secret>
 */
class AttendanceWebhook
{
    public function enabled(): bool
    {
        return (bool) config('integration.webhooks.enabled')
            && (string) config('integration.webhooks.url') !== '';
    }

    /**
     * Deliver the webhook for one attendance tap.
     *
     * @return array{sent: bool, status: int|null, error: string|null}
     */
    public function sendForLog(AttendanceLog $log): array
    {
        $payload = $this->envelope('attendance.tap', $this->dataFor($log));

        return $this->deliver($payload);
    }

    /**
     * A sample event used by the test endpoint, so the partner can verify setup.
     */
    public function testPayload(?AttendanceLog $log = null): array
    {
        return $this->envelope(
            'attendance.tap.test',
            $log ? $this->dataFor($log) : null
        );
    }

    /**
     * POST a payload to the partner endpoint.
     *
     * @return array{sent: bool, status: int|null, error: string|null}
     */
    public function deliver(array $payload): array
    {
        $url = (string) config('integration.webhooks.url');

        if ($url === '') {
            return ['sent' => false, 'status' => null, 'error' => 'INTEGRATION_WEBHOOK_URL is not set.'];
        }

        $body = json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        $secret = (string) config('integration.webhooks.secret');

        try {
            $response = Http::withHeaders([
                'Content-Type' => 'application/json',
                'Accept' => 'application/json',
                'User-Agent' => 'KM100-Webhook/1.0',
                'X-KM100-Event' => $payload['event'] ?? 'attendance.tap',
                'X-KM100-Delivery' => $payload['delivery_id'] ?? (string) Str::uuid(),
                'X-KM100-Signature' => 'sha256=' . hash_hmac('sha256', $body, $secret),
            ])
                ->withBody($body, 'application/json')
                ->timeout((int) config('integration.webhooks.timeout', 5))
                ->post($url);

            if (!$response->successful()) {
                Log::warning('Attendance webhook rejected by partner', [
                    'url' => $url,
                    'status' => $response->status(),
                    'body' => Str::limit($response->body(), 500),
                ]);

                return ['sent' => false, 'status' => $response->status(), 'error' => "Partner responded {$response->status()}."];
            }

            return ['sent' => true, 'status' => $response->status(), 'error' => null];
        } catch (\Throwable $e) {
            Log::warning('Attendance webhook delivery failed', [
                'url' => $url,
                'error' => $e->getMessage(),
            ]);

            return ['sent' => false, 'status' => null, 'error' => $e->getMessage()];
        }
    }

    /**
     * @return array{event: string, delivery_id: string, delivered_at: string, data: array|null}
     */
    private function envelope(string $event, ?array $data): array
    {
        return [
            'event' => $event,
            'delivery_id' => (string) Str::uuid(),
            'delivered_at' => now()->toIso8601String(),
            'data' => $data,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function dataFor(AttendanceLog $log): array
    {
        $student = $log->student;
        $employee = $log->employee;

        return [
            'log_id' => $log->id,
            'person_type' => $log->person_type,
            'school_id' => $log->school_id,
            'log_type' => $log->log_type,
            'log_date' => $log->log_date?->format('Y-m-d') ?? $log->log_date,
            'timestamp' => $log->timestamp?->toIso8601String(),
            'gate_station' => $log->gate_station,
            'remarks' => $log->remarks,
            'name' => $student
                ? trim("{$student->first_name} {$student->last_name}")
                : ($employee ? trim("{$employee->first_name} {$employee->last_name}") : null),
            'course_strand' => $student?->course_strand,
            'department' => $employee?->department,
        ];
    }
}
