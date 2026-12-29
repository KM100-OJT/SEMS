<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Student;
use App\Models\StudentRequirement;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class StudentRequirementController extends Controller
{
    public function index(Request $request, string $studentId): JsonResponse
    {
        $student = Student::find($studentId);

        if (! $student) {
            return response()->json(['message' => 'Student not found.'], 404);
        }

        $requirements = $student->requirements()
            ->orderByDesc('submitted_at')
            ->orderByDesc('created_at')
            ->get();

        return response()->json($requirements);
    }

    public function store(Request $request, string $studentId): JsonResponse
    {
        $student = Student::find($studentId);

        if (! $student) {
            return response()->json(['message' => 'Student not found.'], 404);
        }

        $validated = $request->validate([
            'file_name' => 'required|string|max:255',
            'requirement_type' => 'nullable|string|max:100',
            'batch_number' => 'nullable|string|max:100',
            'folder_path' => 'nullable|string|max:500',
            'file_data' => 'nullable|string',
            'mime_type' => 'nullable|string|max:100',
            'source' => 'nullable|string|max:100',
            'notes' => 'nullable|string',
            'submitted_at' => 'nullable|date',
        ]);

        $batchNumber = $validated['batch_number'] ?? null;
        $existing = StudentRequirement::where('student_id', $student->id)
            ->where('file_name', $validated['file_name'])
            ->first();

        $payload = [
            'requirement_type' => $validated['requirement_type'] ?? ($existing->requirement_type ?? 'Requirement'),
            'batch_number' => $batchNumber ?? ($existing->batch_number ?? null),
            'folder_path' => $validated['folder_path'] ?? ($existing->folder_path ?? null),
            'file_data' => $validated['file_data'] ?? ($existing->file_data ?? null),
            'mime_type' => $validated['mime_type'] ?? ($existing->mime_type ?? null),
            'source' => $validated['source'] ?? 'photo_folder',
            'notes' => $validated['notes'] ?? ($existing->notes ?? null),
            'submitted_at' => $validated['submitted_at'] ?? now(),
        ];

        if (! empty($payload['batch_number']) && $student->batch_number !== $payload['batch_number']) {
            $student->update(['batch_number' => $payload['batch_number']]);
        }

        // Re-uploading the same file for the same student updates the existing
        // requirement record instead of creating a duplicate.
        if ($existing) {
            $existing->update($payload);

            return response()->json($existing->fresh(), 200);
        }

        $requirement = $student->requirements()->create([
            'file_name' => $validated['file_name'],
            ...$payload,
        ]);

        return response()->json($requirement, 201);
    }

    public function update(Request $request, string $studentId, string $requirementId): JsonResponse
    {
        $requirement = StudentRequirement::where('student_id', $studentId)->find($requirementId);

        if (! $requirement) {
            return response()->json(['message' => 'Requirement record not found.'], 404);
        }

        $validated = $request->validate([
            'file_name' => 'sometimes|required|string|max:255',
            'requirement_type' => 'nullable|string|max:100',
            'batch_number' => 'nullable|string|max:100',
            'folder_path' => 'nullable|string|max:500',
            'notes' => 'nullable|string',
            'submitted_at' => 'nullable|date',
        ]);

        if (array_key_exists('batch_number', $validated) && $validated['batch_number'] === '') {
            $validated['batch_number'] = null;
        }

        $requirement->update($validated);

        if (! empty($validated['batch_number'])) {
            Student::where('id', $studentId)->update(['batch_number' => $validated['batch_number']]);
        }

        return response()->json($requirement->fresh());
    }

    public function destroy(string $studentId, string $requirementId): JsonResponse
    {
        $requirement = StudentRequirement::where('student_id', $studentId)->find($requirementId);

        if (! $requirement) {
            return response()->json(['message' => 'Requirement record not found.'], 404);
        }

        $requirement->delete();

        return response()->json(['message' => 'Requirement record deleted successfully.']);
    }
}
