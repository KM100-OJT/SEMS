<?php

namespace App\Jobs;

use App\Models\AttendanceLog;
use App\Services\AttendanceWebhook;
use Illuminate\Foundation\Queue\Queueable;
use Illuminate\Support\Facades\Log;

/**
 * Pushes one attendance tap to the partner system.
 *
 * Dispatched with dispatchAfterResponse() so the gate kiosk answers instantly
 * and the delivery runs after the response is sent (no queue worker required).
 */
class DeliverAttendanceWebhook
{
    use Queueable;

    public function __construct(public string $logId)
    {
    }

    public function handle(AttendanceWebhook $webhook): void
    {
        $log = AttendanceLog::with(['student', 'employee'])->find($this->logId);

        if (!$log) {
            return;
        }

        $result = $webhook->sendForLog($log);

        if (!$result['sent']) {
            Log::warning('Attendance webhook not delivered', [
                'log_id' => $this->logId,
                'status' => $result['status'],
                'error' => $result['error'],
            ]);
        }
    }
}
