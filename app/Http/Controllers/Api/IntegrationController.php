<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\AttendanceLog;
use App\Models\Employee;
use App\Models\Student;
use App\Services\AttendanceWebhook;
use App\Support\CardUid;
use Carbon\Carbon;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

/**
 * External-facing API used by partner systems (e.g. another school system).
 *
 * Only exposes the data a partner needs to identify people and sync
 * attendance. Every request must pass the VerifyIntegrationKey middleware.
 */
class IntegrationController extends Controller
{
    private const ENROLLED_STATUSES = ['ENROLLED', 'ACTIVE', 'APPROVED'];

    /**
     * Connection check. Partners call this first to confirm the key works.
     */
    public function ping(): JsonResponse
    {
        return response()->json([
            'service' => 'KM100 Attendance Integration API',
            'version' => 'v1',
            'status' => 'ok',
            'time' => now()->toIso8601String(),
        ]);
    }

    /**
     * Paginated student directory.
     */
    public function students(Request $request): JsonResponse
    {
        $query = Student::query();

        if ($request->filled('search')) {
            $term = '%'.trim((string) $request->string('search')).'%';
            $query->where(function ($q) use ($term) {
                $q->where('school_id', 'LIKE', $term)
                    ->orWhere('rfid_uid', 'LIKE', $term)
                    ->orWhere('first_name', 'LIKE', $term)
                    ->orWhere('last_name', 'LIKE', $term);
            });
        }

        if ($request->filled('course_strand')) {
            $query->where('course_strand', (string) $request->string('course_strand'));
        }

        if ($request->filled('status')) {
            $status = strtoupper((string) $request->string('status'));
            if ($status === 'ENROLLED') {
                $query->whereIn('status', self::ENROLLED_STATUSES);
            } else {
                $query->where('status', $status);
            }
        }

        $students = $query
            ->orderBy('last_name')
            ->orderBy('first_name')
            ->paginate($this->perPage($request))
            ->appends($request->query());

        $students->getCollection()->transform(fn (Student $student) => $this->studentPayload($student));

        return response()->json($students);
    }

    /**
     * A single student, looked up by school ID or RFID UID.
     */
    public function showStudent(string $identifier): JsonResponse
    {
        $student = $this->findStudent($identifier);

        if (! $student) {
            return response()->json(['message' => 'Student not found.'], 404);
        }

        return response()->json($this->studentPayload($student));
    }

    /**
     * Receive a student application (registration + requirements status) from a partner system.
     * Creates the student if new, or updates the existing record, and stores the
     * requirements completeness reported by the partner system. New applications
     * start as PENDING until an admin confirms the enrollment.
     */
    public function submitApplication(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'school_id' => 'nullable|string|max:50',
            'rfid_uid' => 'nullable|string|max:100',
            'first_name' => 'required|string|max:100',
            'middle_name' => 'nullable|string|max:100',
            'last_name' => 'required|string|max:100',
            'gender' => 'nullable|string|max:20',
            'grade_level' => 'nullable|string|max:50',
            'section' => 'nullable|string|max:50',
            'course_strand' => 'nullable|string|max:150',
            'email' => 'nullable|email|max:150',
            'contact_number' => 'nullable|string|max:30',
            'photo_url' => 'nullable|string',
            'emergency_contact_name' => 'nullable|string|max:150',
            'emergency_contact_phone' => 'nullable|string|max:50',
            'blood_type' => 'nullable|string|max:10',
            'requirements_complete' => 'nullable|boolean',
            'requirements_notes' => 'nullable|string',
            'application_source' => 'nullable|string|max:100',
        ]);

        $schoolId = trim((string) ($validated['school_id'] ?? ''));
        $student = $schoolId !== '' ? Student::where('school_id', $schoolId)->first() : null;
        if (! $student && ! empty($validated['rfid_uid'])) {
            $student = Student::where('rfid_uid', $validated['rfid_uid'])->first();
        }

        $payload = [
            'first_name' => $validated['first_name'],
            'middle_name' => $validated['middle_name'] ?? null,
            'last_name' => $validated['last_name'],
            'gender' => $validated['gender'] ?? 'Unspecified',
            'grade_level' => $validated['grade_level'] ?? 'N/A',
            'section' => $validated['section'] ?? 'N/A',
            'course_strand' => $validated['course_strand'] ?? 'Computer Engineering Technology (3 Year Diploma)',
            'email' => $validated['email'] ?? null,
            'contact_number' => $validated['contact_number'] ?? null,
            'photo_url' => $validated['photo_url'] ?? null,
            'emergency_contact_name' => $validated['emergency_contact_name'] ?? null,
            'emergency_contact_phone' => $validated['emergency_contact_phone'] ?? null,
            'blood_type' => $validated['blood_type'] ?? 'Unknown',
            'requirements_complete' => (bool) ($validated['requirements_complete'] ?? false),
            'requirements_notes' => $validated['requirements_notes'] ?? null,
            'application_source' => $validated['application_source'] ?? 'external',
            'application_submitted_at' => now(),
        ];

        if ($student) {
            // Keep an already-approved enrollment; otherwise stay PENDING until admin confirms.
            if (! in_array(strtoupper((string) $student->status), self::ENROLLED_STATUSES, true)) {
                $payload['status'] = 'PENDING';
            }
            $student->update($payload);
        } else {
            $payload['id'] = (string) Str::uuid();
            $payload['status'] = 'PENDING';
            if ($schoolId !== '') {
                $payload['school_id'] = $schoolId;
            } else {
                $year = date('Y');
                $nextNum = Student::where('school_id', 'LIKE', "{$year}-%")->count() + 1;
                do {
                    $candidateId = sprintf('%s-%05d', $year, $nextNum);
                    $nextNum++;
                } while (Student::where('school_id', $candidateId)->exists());
                $payload['school_id'] = $candidateId;
            }
            $payload['rfid_uid'] = ! empty($validated['rfid_uid'])
                ? CardUid::normalize($validated['rfid_uid'])
                : 'RFID-'.$payload['school_id'];
            $student = Student::create($payload);
        }

        return response()->json($this->studentPayload($student->fresh()), 201);
    }

    /**
     * List pending applications (students not yet enrolled), optionally filtered.
     */
    public function applications(Request $request): JsonResponse
    {
        $query = Student::query()->whereNotIn('status', self::ENROLLED_STATUSES);

        if ($request->filled('requirements_complete')) {
            $query->where('requirements_complete', filter_var($request->requirements_complete, FILTER_VALIDATE_BOOL));
        }
        if ($request->filled('course_strand')) {
            $query->where('course_strand', (string) $request->string('course_strand'));
        }

        $students = $query->orderBy('application_submitted_at', 'desc')
            ->orderBy('created_at', 'desc')
            ->paginate($this->perPage($request))
            ->appends($request->query());

        $students->getCollection()->transform(fn (Student $student) => $this->studentPayload($student));

        return response()->json($students);
    }

    /**
     * Paginated attendance log history.
     */
    public function attendance(Request $request): JsonResponse
    {
        $query = AttendanceLog::query();

        if ($request->filled('school_id')) {
            $query->where('school_id', (string) $request->string('school_id'));
        }

        if ($request->filled('log_type')) {
            $query->where('log_type', strtoupper((string) $request->string('log_type')));
        }

        if ($request->filled('person_type')) {
            $query->where('person_type', strtoupper((string) $request->string('person_type')));
        }

        if ($request->filled('date_from')) {
            $from = Carbon::parse($request->date_from)->startOfDay();
            $query->where('timestamp', '>=', $from);
        }

        if ($request->filled('date_to')) {
            $to = Carbon::parse($request->date_to)->endOfDay();
            $query->where('timestamp', '<=', $to);
        }

        if ($request->filled('date')) {
            $date = Carbon::parse($request->date)->toDateString();
            $query->where(function ($q) use ($date) {
                $q->where('log_date', $date)->orWhereDate('timestamp', $date);
            });
        }

        $logs = $query->orderBy('timestamp', 'desc')
            ->paginate($this->perPage($request))
            ->appends($request->query());

        $logs->getCollection()->transform(fn (AttendanceLog $log) => $this->logPayload($log));

        return response()->json($logs);
    }

    /**
     * Record one IN/OUT tap sent by the partner system's own scanner.
     */
    public function recordAttendance(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'school_id' => 'required|string|max:50',
            'log_type' => 'required|in:IN,OUT,in,out',
            'timestamp' => 'nullable|date',
            'gate_station' => 'nullable|string|max:100',
            'remarks' => 'nullable|string',
        ]);

        $timestamp = ! empty($validated['timestamp'])
            ? Carbon::parse($validated['timestamp'])->timezone(config('app.timezone', 'Asia/Manila'))
            : Carbon::now();

        $personType = 'STUDENT';
        $studentId = null;
        $employeeId = null;
        $identifier = trim($validated['school_id']);

        $student = $this->findStudent($identifier);
        if ($student) {
            $studentId = $student->id;
            $identifier = $student->school_id;
        } else {
            $cardUids = CardUid::uppercaseVariants($identifier);
            $employee = Employee::where('employee_id', $identifier)
                ->orWhereIn(DB::raw('UPPER(rfid_uid)'), $cardUids)
                ->first();
            if (! $employee) {
                return response()->json([
                    'message' => 'No student or employee matches the supplied school_id.',
                ], 404);
            }
            $personType = 'EMPLOYEE';
            $employeeId = $employee->id;
            $identifier = $employee->employee_id;
        }

        // Partner taps are not echoed back to the partner, so no model events.
        $log = AttendanceLog::withoutEvents(fn () => AttendanceLog::create([
            'id' => (string) Str::uuid(),
            'person_type' => $personType,
            'student_id' => $studentId,
            'employee_id' => $employeeId,
            'school_id' => $identifier,
            'log_type' => strtoupper($validated['log_type']),
            'log_date' => $timestamp->toDateString(),
            'timestamp' => $timestamp,
            'gate_station' => $validated['gate_station'] ?? 'External System',
            'remarks' => $validated['remarks'] ?? 'Synced from partner system',
        ]));

        $log->load(['student', 'employee']);

        return response()->json($this->logPayload($log), 201);
    }

    /**
     * Send a signed sample event to the partner webhook to verify the setup.
     */
    public function testWebhook(AttendanceWebhook $webhook): JsonResponse
    {
        $log = AttendanceLog::with(['student', 'employee'])
            ->orderBy('timestamp', 'desc')
            ->first();

        $result = $webhook->deliver($webhook->testPayload($log));

        return response()->json([
            'url' => config('integration.webhooks.url'),
            'sent' => $result['sent'],
            'status' => $result['status'],
            'error' => $result['error'],
        ], $result['sent'] ? 200 : 502);
    }

    /**
     * Today's attendance summary, optionally for one date.
     */
    public function stats(Request $request): JsonResponse
    {
        $date = $request->filled('date')
            ? Carbon::parse($request->date)->toDateString()
            : Carbon::now()->toDateString();

        $logsToday = AttendanceLog::query()
            ->where(function ($q) use ($date) {
                $q->where('log_date', $date)->orWhereDate('timestamp', $date);
            })
            ->get(['school_id', 'log_type', 'person_type']);

        $presentToday = $logsToday->where('log_type', 'IN')->pluck('school_id')->unique();
        $insideNow = $presentToday->diff(
            $logsToday->where('log_type', 'OUT')->pluck('school_id')->unique()
        )->count();

        $students = Student::query()->get(['school_id', 'course_strand', 'status']);

        $byCourse = $students
            ->groupBy(fn (Student $s) => $s->course_strand ?: 'Unassigned')
            ->map(function ($group, $course) use ($presentToday) {
                $enrolled = $group->filter(
                    fn (Student $s) => in_array(strtoupper((string) $s->status), self::ENROLLED_STATUSES, true)
                );

                return [
                    'course_strand' => $course,
                    'enrolled' => $enrolled->count(),
                    'total_records' => $group->count(),
                    'present_today' => $group->filter(
                        fn (Student $s) => $presentToday->contains($s->school_id)
                    )->count(),
                ];
            })
            ->sortByDesc('enrolled')
            ->values();

        return response()->json([
            'date' => $date,
            'students' => [
                'total' => $students->count(),
                'enrolled' => $students->filter(
                    fn (Student $s) => in_array(strtoupper((string) $s->status), self::ENROLLED_STATUSES, true)
                )->count(),
                'present_today' => $presentToday->count(),
                'inside_campus' => $insideNow,
            ],
            'logs_today' => [
                'in' => $logsToday->where('log_type', 'IN')->count(),
                'out' => $logsToday->where('log_type', 'OUT')->count(),
            ],
            'by_course' => $byCourse,
        ]);
    }

    private function findStudent(string $identifier): ?Student
    {
        $identifier = trim($identifier);

        if ($identifier === '') {
            return null;
        }

        return Student::where('school_id', $identifier)
            ->orWhereIn(DB::raw('UPPER(rfid_uid)'), CardUid::uppercaseVariants($identifier))
            ->first();
    }

    private function perPage(Request $request): int
    {
        $perPage = (int) $request->get('per_page', config('integration.per_page', 100));

        return max(1, min($perPage, (int) config('integration.max_per_page', 500)));
    }

    private function studentPayload(Student $student): array
    {
        return [
            'id' => $student->id,
            'school_id' => $student->school_id,
            'rfid_uid' => $student->rfid_uid,
            'full_name' => trim(preg_replace('/\s+/', ' ', "{$student->first_name} {$student->middle_name} {$student->last_name}")),
            'first_name' => $student->first_name,
            'middle_name' => $student->middle_name,
            'last_name' => $student->last_name,
            'course_strand' => $student->course_strand,
            'grade_level' => $student->grade_level,
            'section' => $student->section,
            'gender' => $student->gender,
            'email' => $student->email,
            'contact_number' => $student->contact_number,
            'photo_url' => $student->photo_url,
            'blood_type' => $student->blood_type,
            'status' => in_array(strtoupper((string) $student->status), self::ENROLLED_STATUSES, true)
                ? 'ENROLLED'
                : (strtoupper((string) $student->status) === 'DECLINED' || strtoupper((string) $student->status) === 'REJECTED'
                    ? 'DECLINED'
                    : 'NOT_ENROLLED'),
            'requirements_complete' => (bool) $student->requirements_complete,
            'requirements_notes' => $student->requirements_notes,
            'application_source' => $student->application_source,
            'application_submitted_at' => $student->application_submitted_at?->toIso8601String(),
            'updated_at' => $student->updated_at?->toIso8601String(),
        ];
    }

    private function logPayload(AttendanceLog $log): array
    {
        return [
            'id' => $log->id,
            'person_type' => $log->person_type,
            'school_id' => $log->school_id,
            'log_type' => $log->log_type,
            'log_date' => $log->log_date?->format('Y-m-d') ?? $log->log_date,
            'timestamp' => $log->timestamp?->toIso8601String(),
            'gate_station' => $log->gate_station,
            'remarks' => $log->remarks,
            'student' => $log->student ? [
                'id' => $log->student->id,
                'school_id' => $log->student->school_id,
                'full_name' => trim("{$log->student->first_name} {$log->student->last_name}"),
                'course_strand' => $log->student->course_strand,
            ] : null,
        ];
    }
}
