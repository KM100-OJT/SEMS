<?php

namespace Tests\Feature;

use App\Models\Student;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Str;
use Tests\TestCase;

class RemoteStudentImportTest extends TestCase
{
    use RefreshDatabase;

    public function test_preview_reads_the_other_system_and_marks_existing_students(): void
    {
        Student::create([
            'id' => (string) Str::uuid(),
            'school_id' => '2026-00001',
            'rfid_uid' => 'RFID-2026-00001',
            'first_name' => 'Existing',
            'last_name' => 'Student',
            'status' => 'ENROLLED',
        ]);

        Http::fake([
            'partner.example.com/*' => Http::response([
                'data' => [
                    ['school_id' => '2026-00001', 'first_name' => 'Existing', 'last_name' => 'Student', 'status' => 'ENROLLED'],
                    ['school_id' => '2026-00002', 'first_name' => 'Remote', 'last_name' => 'Student', 'status' => 'NOT_ENROLLED'],
                ],
                'current_page' => 1,
                'last_page' => 1,
                'per_page' => 100,
                'total' => 2,
            ]),
        ]);

        $response = $this->postJson('/api/students/remote/preview', [
            'base_url' => 'https://partner.example.com',
            'api_key' => 'remote-secret',
            'search' => 'student',
        ]);

        $response->assertOk()
            ->assertJsonPath('meta.total', 2)
            ->assertJsonCount(2, 'students')
            ->assertJsonPath('existing_school_ids', ['2026-00001']);

        Http::assertSent(function (Request $request) {
            return str_starts_with($request->url(), 'https://partner.example.com/api/v1/integration/students')
                && $request->hasHeader('X-API-Key', 'remote-secret');
        });
    }

    public function test_preview_finds_the_api_address_behind_a_web_page(): void
    {
        Http::fake([
            'portal.example.com/js/runtime-config.js' => Http::response(
                'window.__APP_CONFIG__ = { API_BASE_URL: "https://backend.example.com" };',
                200
            ),
            'portal.example.com/*' => Http::response('<html>Not found</html>', 404),
            'backend.example.com/*' => Http::response([
                'data' => [
                    ['school_id' => '2026-00003', 'first_name' => 'Pulled', 'last_name' => 'Student', 'status' => 'ENROLLED'],
                ],
                'current_page' => 1,
                'last_page' => 1,
                'total' => 1,
            ]),
        ]);

        // The admin pasted the other system's login page address.
        $response = $this->postJson('/api/students/remote/preview', [
            'base_url' => 'https://portal.example.com/auth',
            'api_key' => 'remote-secret',
        ]);

        $response->assertOk()
            ->assertJsonPath('meta.total', 1)
            ->assertJsonPath('endpoint', 'https://backend.example.com/api/v1/integration/students');

        Http::assertSent(function (Request $request) {
            return $request->url() === 'https://backend.example.com/api/v1/integration/students?page=1&per_page=100'
                && $request->hasHeader('X-API-Key', 'remote-secret');
        });
    }

    public function test_preview_reads_students_from_a_km100_portal(): void
    {
        Http::fake([
            'portal.example.com/js/runtime-config.js' => Http::response(
                'window.__APP_CONFIG__ = { API_BASE_URL: "https://portal.example.com" };',
                200
            ),
            'portal.example.com/api/interns*' => Http::response([
                [
                    'full_name' => 'JAMES SIYECK',
                    'student_id' => '2025',
                    'section' => 'A',
                    'email' => 'yecksi123@gmail.com',
                    'program_name' => 'Diploma in Computer Engineering Technology',
                    'year_level' => '1st Year',
                    'overall_status' => 'incomplete',
                    'lacking_count' => 5,
                    'pending_count' => 0,
                ],
            ]),
            'portal.example.com/*' => Http::response(['error' => 'API endpoint not found.'], 404),
        ]);

        $response = $this->postJson('/api/students/remote/preview', [
            'base_url' => 'https://portal.example.com/auth',
            'api_key' => 'remote-secret',
        ]);

        $response->assertOk()
            ->assertJsonPath('source', 'portal')
            ->assertJsonPath('endpoint', 'https://portal.example.com/api/interns')
            ->assertJsonPath('meta.total', 1)
            ->assertJsonPath('students.0.first_name', 'JAMES')
            ->assertJsonPath('students.0.last_name', 'SIYECK')
            ->assertJsonPath('students.0.school_id', '2025')
            ->assertJsonPath('students.0.status', 'PENDING');
    }

    public function test_preview_rejects_an_invalid_api_key(): void
    {
        Http::fake([
            'partner.example.com/*' => Http::response(['message' => 'Unauthorized.'], 401),
        ]);

        $this->postJson('/api/students/remote/preview', [
            'base_url' => 'https://partner.example.com',
            'api_key' => 'wrong-key',
        ])->assertStatus(422);
    }

    public function test_import_creates_new_students_and_updates_existing_ones(): void
    {
        Student::create([
            'id' => (string) Str::uuid(),
            'school_id' => '2026-00001',
            'rfid_uid' => 'RFID-2026-00001',
            'first_name' => 'Old',
            'last_name' => 'Name',
            'status' => 'PENDING',
        ]);

        $response = $this->postJson('/api/students/remote/import', [
            'base_url' => 'https://partner.example.com/api/v1',
            'api_key' => 'remote-secret',
            'students' => [
                [
                    'school_id' => '2026-00001',
                    'first_name' => 'New',
                    'last_name' => 'Name',
                    'status' => 'ENROLLED',
                ],
                [
                    'school_id' => '2026-00002',
                    'rfid_uid' => '04:a1:b2:c3',
                    'first_name' => 'Remote',
                    'last_name' => 'Student',
                    'course_strand' => 'Computer System Servicing (NC II)',
                    'status' => 'NOT_ENROLLED',
                ],
            ],
        ]);

        $response->assertOk()
            ->assertJsonPath('created', 1)
            ->assertJsonPath('updated', 1);

        $this->assertDatabaseHas('students', [
            'school_id' => '2026-00001',
            'first_name' => 'New',
            'status' => 'ENROLLED',
        ]);

        $this->assertDatabaseHas('students', [
            'school_id' => '2026-00002',
            'rfid_uid' => '04A1B2C3',
            'status' => 'PENDING',
            'application_source' => 'remote_import',
        ]);
    }

    public function test_import_keeps_a_busy_card_uid_free(): void
    {
        Student::create([
            'id' => (string) Str::uuid(),
            'school_id' => '2026-00001',
            'rfid_uid' => 'RFID-2026-00001',
            'first_name' => 'Owner',
            'last_name' => 'OfCard',
            'status' => 'ENROLLED',
        ]);

        $this->postJson('/api/students/remote/import', [
            'base_url' => 'https://partner.example.com',
            'api_key' => 'remote-secret',
            'students' => [
                [
                    'school_id' => '2026-00002',
                    'rfid_uid' => 'RFID-2026-00001',
                    'first_name' => 'Remote',
                    'last_name' => 'Student',
                ],
            ],
        ])->assertOk();

        $this->assertDatabaseHas('students', [
            'school_id' => '2026-00002',
            'rfid_uid' => 'RFID-2026-00002',
        ]);
    }
}
