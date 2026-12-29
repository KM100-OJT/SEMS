<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Student;
use App\Support\CardUid;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Str;

/**
 * Pulls students from another KM100 / partner system that exposes the
 * Integration API (/integration/students) into this student directory.
 *
 * The admin sends the other system's base URL and its INTEGRATION_API_KEY.
 * The call runs on the server, so the browser is not blocked by CORS.
 */
class RemoteStudentImportController extends Controller
{
    private const REMOTE_TIMEOUT = 10;

    private const DISCOVERY_TIMEOUT = 6;

    private const ENROLLED_STATUSES = ['ENROLLED', 'ACTIVE', 'APPROVED'];

    private const DECLINED_STATUSES = ['DECLINED', 'REJECTED'];

    /**
     * Read one page of the other system's student directory and mark the
     * records that this directory already has.
     */
    public function preview(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'base_url' => 'required|url:http,https|max:2048',
            'api_key' => 'required|string|max:255',
            'search' => 'nullable|string|max:150',
            'course_strand' => 'nullable|string|max:150',
            'status' => 'nullable|string|max:30',
            'page' => 'nullable|integer|min:1',
            'per_page' => 'nullable|integer|min:1|max:500',
        ]);

        $query = array_filter([
            'search' => $validated['search'] ?? null,
            'course_strand' => $validated['course_strand'] ?? null,
            'status' => $validated['status'] ?? null,
            'page' => $validated['page'] ?? 1,
            'per_page' => $validated['per_page'] ?? 100,
        ], fn ($value) => $value !== null && $value !== '');

        $endpoint = $this->studentsEndpoint($validated['base_url']);
        $attempt = $this->attemptStudents($validated['api_key'], $endpoint, $query);

        // The admin may paste the other system's web page address (for example
        // https://host/auth). That page is a front end, not the API. When it does
        // not answer as the Integration API, read the API address it was built with.
        $discoveredBase = null;

        if ($attempt['response'] === null || $this->isNotTheIntegrationApi($attempt['response'])) {
            $discovered = $this->discoverApiBase($validated['base_url']);
            $candidate = $discovered === null ? null : $this->studentsEndpoint($discovered);

            if ($candidate !== null && $candidate !== $endpoint) {
                $endpoint = $candidate;
                $attempt = $this->attemptStudents($validated['api_key'], $candidate, $query);
                $discoveredBase = $discovered;
            }
        }

        $response = $attempt['response'];

        if ($response !== null && in_array($response->status(), [401, 403], true)) {
            return response()->json([
                'message' => 'The other system rejected the API key.',
                'endpoint' => $endpoint,
            ], 422);
        }

        if ($response !== null && $response->successful() && is_array($response->json())) {
            $body = $response->json();
            $remoteStudents = is_array($body['data'] ?? null) ? $body['data'] : [];

            return $this->studentsResponse($remoteStudents, [
                'current_page' => $body['current_page'] ?? 1,
                'last_page' => $body['last_page'] ?? 1,
                'per_page' => $body['per_page'] ?? count($remoteStudents),
                'total' => $body['total'] ?? count($remoteStudents),
            ], $endpoint, 'integration');
        }

        // The other system can also be a KM100 requirements portal. That app
        // lists its students at /api/interns instead of the Integration API.
        $portalBase = $discoveredBase ?? $this->originOf($validated['base_url']);
        $portal = $portalBase === null ? null : $this->fetchPortalStudents($portalBase, $query);

        if ($portal !== null) {
            return $this->studentsResponse(
                $portal['students'],
                $portal['meta'],
                rtrim($portalBase, '/').'/api/interns',
                'portal'
            );
        }

        if ($response === null) {
            $message = $discoveredBase === null
                ? $attempt['error'].' Check the URL and that the other system is online.'
                : $attempt['error'].' The web page at '.$this->originOf($validated['base_url'])
                    .' names this as its API address, but that system is offline or its tunnel has stopped.';

            return response()->json([
                'message' => $message,
                'endpoint' => $endpoint,
            ], 502);
        }

        $message = 'The other system answered with status '.$response->status().' at '.$endpoint.'.';

        if ($response->status() === 404) {
            $message .= ' No Integration API is at that address. Enter the API address of the other system, for example https://its-host/api/v1.';
        } elseif (! $response->json()) {
            $message .= ' That URL gives a web page, not the Integration API.';
        }

        return response()->json([
            'message' => $message,
            'endpoint' => $endpoint,
        ], 502);
    }

    /**
     * Build the preview answer and mark the students this directory already has.
     */
    private function studentsResponse(array $students, array $meta, string $endpoint, string $source): JsonResponse
    {
        $schoolIds = array_values(array_filter(array_map(
            fn (array $student) => (string) ($student['school_id'] ?? ''),
            $students
        )));

        return response()->json([
            'endpoint' => $endpoint,
            'source' => $source,
            'students' => $students,
            'meta' => $meta,
            'existing_school_ids' => $schoolIds === []
                ? []
                : Student::whereIn('school_id', $schoolIds)->pluck('school_id')->all(),
        ]);
    }

    /**
     * Read the other system's students from a KM100 requirements portal.
     * Returns null when that API is not there, so the caller can report the
     * Integration API error instead.
     *
     * @return array{students: array, meta: array}|null
     */
    private function fetchPortalStudents(string $apiBase, array $query): ?array
    {
        try {
            $response = Http::withHeaders([
                'Accept' => 'application/json',
                'ngrok-skip-browser-warning' => 'true',
            ])->timeout(self::REMOTE_TIMEOUT)->get(rtrim($apiBase, '/').'/api/interns');
        } catch (ConnectionException $e) {
            return null;
        }

        if (! $response->successful()) {
            return null;
        }

        $interns = $response->json();

        if (! is_array($interns) || ! array_is_list($interns)) {
            return null;
        }

        if ($interns !== [] && ! array_key_exists('full_name', (array) $interns[0])) {
            return null;
        }

        $search = mb_strtolower(trim((string) ($query['search'] ?? '')));
        $students = [];

        foreach ($interns as $intern) {
            if (! is_array($intern)) {
                continue;
            }

            $student = $this->portalStudent($intern);

            if ($search !== '' && ! str_contains(
                mb_strtolower($student['full_name'].' '.$student['school_id']),
                $search
            )) {
                continue;
            }

            $students[] = $student;
        }

        $total = count($students);
        $perPage = max(1, (int) ($query['per_page'] ?? 100));
        $lastPage = max(1, (int) ceil($total / $perPage));
        $page = min(max(1, (int) ($query['page'] ?? 1)), $lastPage);

        return [
            'students' => array_slice($students, ($page - 1) * $perPage, $perPage),
            'meta' => [
                'current_page' => $page,
                'last_page' => $lastPage,
                'per_page' => $perPage,
                'total' => $total,
            ],
        ];
    }

    /**
     * Turn one portal intern record into a student record of this directory.
     */
    private function portalStudent(array $intern): array
    {
        $fullName = trim((string) ($intern['full_name'] ?? ''));
        $parts = $fullName === '' ? [] : (preg_split('/\s+/', $fullName) ?: []);

        $firstName = $parts[0] ?? '';
        $lastName = count($parts) > 1 ? $parts[count($parts) - 1] : '';
        $middleName = count($parts) > 2
            ? implode(' ', array_slice($parts, 1, -1))
            : '';

        $requirementsDone = strtolower((string) ($intern['overall_status'] ?? '')) === 'complete';

        $lacking = (int) ($intern['lacking_count'] ?? 0);
        $pending = (int) ($intern['pending_count'] ?? 0);

        return [
            'school_id' => trim((string) ($intern['student_id'] ?? '')),
            'full_name' => $fullName,
            'first_name' => $firstName,
            'middle_name' => $middleName === '' ? null : $middleName,
            'last_name' => $lastName,
            'section' => $this->cleanString($intern['section'] ?? null),
            'course_strand' => $this->cleanString($intern['program_name'] ?? null),
            'grade_level' => $this->cleanString($intern['year_level'] ?? null),
            'email' => $this->cleanString($intern['email'] ?? null),
            'status' => $requirementsDone ? 'ENROLLED' : 'PENDING',
            'requirements_complete' => $requirementsDone,
            'requirements_notes' => $lacking + $pending > 0
                ? "Lacking: {$lacking}, Pending: {$pending}"
                : null,
        ];
    }

    /**
     * Create or update the selected students in this directory.
     */
    public function import(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'base_url' => 'required|url:http,https|max:2048',
            'api_key' => 'required|string|max:255',
            'students' => 'required|array|min:1|max:500',
            'students.*.school_id' => 'nullable|string|max:50',
            'students.*.rfid_uid' => 'nullable|string|max:100',
            'students.*.first_name' => 'required|string|max:100',
            'students.*.middle_name' => 'nullable|string|max:100',
            'students.*.last_name' => 'nullable|string|max:100',
            'students.*.gender' => 'nullable|string|max:20',
            'students.*.grade_level' => 'nullable|string|max:50',
            'students.*.section' => 'nullable|string|max:50',
            'students.*.course_strand' => 'nullable|string|max:150',
            'students.*.email' => 'nullable|email|max:150',
            'students.*.contact_number' => 'nullable|string|max:30',
            'students.*.photo_url' => 'nullable|string',
            'students.*.blood_type' => 'nullable|string|max:10',
            'students.*.status' => 'nullable|string|max:30',
            'students.*.requirements_complete' => 'nullable|boolean',
            'students.*.requirements_notes' => 'nullable|string',
            'students.*.application_submitted_at' => 'nullable|date',
        ]);

        $created = 0;
        $updated = 0;
        $skipped = 0;
        $errors = [];

        foreach ($validated['students'] as $index => $row) {
            try {
                $schoolId = trim((string) ($row['school_id'] ?? ''));
                $firstName = trim((string) ($row['first_name'] ?? ''));

                if ($firstName === '') {
                    $skipped++;

                    continue;
                }

                if ($schoolId === '') {
                    $schoolId = $this->nextSchoolId();
                }

                $record = Student::where('school_id', $schoolId)->first();

                $payload = [
                    'school_id' => $schoolId,
                    'rfid_uid' => $this->availableCardUid(
                        $row['rfid_uid'] ?? null,
                        $schoolId,
                        $record?->id
                    ),
                    'first_name' => $firstName,
                    'middle_name' => $this->cleanString($row['middle_name'] ?? null),
                    'last_name' => trim((string) ($row['last_name'] ?? '')),
                    'gender' => $row['gender'] ?? 'Unspecified',
                    'grade_level' => $row['grade_level'] ?? 'N/A',
                    'section' => $row['section'] ?? 'N/A',
                    'course_strand' => $row['course_strand'] ?? 'N/A',
                    'email' => $this->cleanString($row['email'] ?? null),
                    'contact_number' => $this->cleanString($row['contact_number'] ?? null),
                    'photo_url' => $this->cleanString($row['photo_url'] ?? null),
                    'blood_type' => $row['blood_type'] ?? 'Unknown',
                    'status' => $this->localStatus($row['status'] ?? null),
                    'requirements_complete' => filter_var($row['requirements_complete'] ?? false, FILTER_VALIDATE_BOOL),
                    'requirements_notes' => $this->cleanString($row['requirements_notes'] ?? null),
                    'application_source' => 'remote_import',
                    'application_submitted_at' => $row['application_submitted_at'] ?? null,
                ];

                if ($record) {
                    $record->update($payload);
                    $updated++;
                } else {
                    $payload['id'] = (string) Str::uuid();
                    Student::create($payload);
                    $created++;
                }
            } catch (\Throwable $e) {
                $errors[] = 'Student #'.($index + 1).': '.$e->getMessage();
            }
        }

        return response()->json([
            'message' => "Import complete. Created: {$created}, Updated: {$updated}.",
            'created' => $created,
            'updated' => $updated,
            'skipped' => $skipped,
            'errors' => $errors,
        ]);
    }

    /**
     * Build the other system's /integration/students URL from a base URL.
     * Accepts "https://host", "https://host/api/v1", or the full students URL.
     * A pasted web page address such as "https://host/auth" loses that last part.
     */
    private function studentsEndpoint(string $baseUrl): string
    {
        $base = rtrim(trim($baseUrl), '/');
        $base = (string) preg_replace('#/(students|auth|login|dashboard|home)$#i', '', $base);

        if (! str_ends_with(strtolower($base), '/integration')) {
            if (preg_match('#/api(?:/v\d+)?$#i', $base) !== 1) {
                $base .= '/api/v1';
            }
            $base .= '/integration';
        }

        return $base.'/students';
    }

    /**
     * Call the other system's students URL once.
     *
     * @return array{response: \Illuminate\Http\Client\Response|null, error: string}
     */
    private function attemptStudents(string $apiKey, string $endpoint, array $query): array
    {
        try {
            $response = Http::withHeaders([
                'X-API-Key' => $apiKey,
                'Accept' => 'application/json',
                // Skips the ngrok warning page when the other system runs in a tunnel.
                'ngrok-skip-browser-warning' => 'true',
            ])->timeout(self::REMOTE_TIMEOUT)->get($endpoint, $query);
        } catch (ConnectionException $e) {
            return [
                'response' => null,
                'error' => 'Could not reach '.$endpoint.'.',
            ];
        }

        return ['response' => $response, 'error' => ''];
    }

    /**
     * True when the answer comes from a web page or a wrong route, not from the
     * Integration API. A rejected key is not counted: the address was right.
     */
    private function isNotTheIntegrationApi(\Illuminate\Http\Client\Response $response): bool
    {
        if (in_array($response->status(), [401, 403], true)) {
            return false;
        }

        return $response->status() >= 400 || ! is_array($response->json());
    }

    /**
     * Read the API address that the other system's web page was built with.
     * KM100 portals keep it in /js/runtime-config.js as API_BASE_URL.
     */
    private function discoverApiBase(string $baseUrl): ?string
    {
        $origin = $this->originOf($baseUrl);

        if ($origin === null) {
            return null;
        }

        try {
            $response = Http::withHeaders([
                'Accept' => '*/*',
                'ngrok-skip-browser-warning' => 'true',
            ])->timeout(self::DISCOVERY_TIMEOUT)->get($origin.'/js/runtime-config.js');
        } catch (ConnectionException $e) {
            return null;
        }

        if (! $response->successful()) {
            return null;
        }

        if (preg_match('/API_BASE_URL\s*:\s*[\'"]([^\'"]+)[\'"]/', $response->body(), $match) !== 1) {
            return null;
        }

        $discovered = trim($match[1]);

        if (preg_match('#^https?://#i', $discovered) !== 1) {
            return null;
        }

        return $discovered;
    }

    private function originOf(string $url): ?string
    {
        $parts = parse_url(trim($url));

        if (! is_array($parts) || empty($parts['host'])) {
            return null;
        }

        return ($parts['scheme'] ?? 'https').'://'.$parts['host']
            .(isset($parts['port']) ? ':'.$parts['port'] : '');
    }

    private function localStatus(?string $remoteStatus): string
    {
        $status = strtoupper((string) $remoteStatus);

        if (in_array($status, self::ENROLLED_STATUSES, true)) {
            return 'ENROLLED';
        }

        if (in_array($status, self::DECLINED_STATUSES, true)) {
            return 'DECLINED';
        }

        return 'PENDING';
    }

    private function availableCardUid(?string $rfidUid, string $schoolId, ?string $currentId): string
    {
        $cardUid = CardUid::normalize($rfidUid);
        $fallback = 'RFID-'.$schoolId;

        if ($cardUid === null || $cardUid === '') {
            $cardUid = $fallback;
        }

        $taken = Student::whereRaw('UPPER(rfid_uid) = ?', [strtoupper($cardUid)])
            ->when($currentId !== null, fn ($query) => $query->where('id', '!=', $currentId))
            ->exists();

        return $taken ? $fallback : $cardUid;
    }

    private function nextSchoolId(): string
    {
        $year = date('Y');
        $nextNum = Student::where('school_id', 'LIKE', "{$year}-%")->count() + 1;

        do {
            $candidateId = sprintf('%s-%05d', $year, $nextNum);
            $nextNum++;
        } while (Student::where('school_id', $candidateId)->exists());

        return $candidateId;
    }

    private function cleanString(?string $value): ?string
    {
        $trimmed = trim((string) $value);

        return $trimmed === '' ? null : $trimmed;
    }
}
