<?php

namespace App\Models;

use App\Jobs\DeliverAttendanceWebhook;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class AttendanceLog extends Model
{
    use HasFactory, HasUuids;

    protected $table = 'attendance_logs';

    protected $keyType = 'string';
    public $incrementing = false;

    protected $fillable = [
        'id',
        'person_type', // STUDENT, EMPLOYEE
        'student_id',
        'employee_id',
        'school_id',
        'log_type',
        'log_date',
        'timestamp',
        'gate_station',
        'remarks',
    ];

    protected $casts = [
        'log_date' => 'date:Y-m-d',
        'timestamp' => 'datetime',
    ];

    protected static function booted(): void
    {
        // Every gate tap is pushed to the partner system's webhook. Skipped in
        // console runs (seeders/imports) and when no webhook URL is configured.
        static::created(function (AttendanceLog $log) {
            if (app()->runningInConsole()) {
                return;
            }

            if (!config('integration.webhooks.enabled') || !config('integration.webhooks.url')) {
                return;
            }

            DeliverAttendanceWebhook::dispatchAfterResponse($log->id);
        });
    }

    public function student(): BelongsTo
    {
        return $this->belongsTo(Student::class, 'student_id', 'id');
    }

    public function employee(): BelongsTo
    {
        return $this->belongsTo(Employee::class, 'employee_id', 'id');
    }
}
