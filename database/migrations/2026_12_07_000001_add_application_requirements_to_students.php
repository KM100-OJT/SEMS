<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('students', function (Blueprint $table) {
            $table->boolean('requirements_complete')->default(false)->after('status');
            $table->text('requirements_notes')->nullable()->after('requirements_complete');
            $table->string('application_source', 100)->nullable()->after('requirements_notes');
            $table->timestamp('application_submitted_at')->nullable()->after('application_source');
            $table->index('requirements_complete');
        });
    }

    public function down(): void
    {
        Schema::table('students', function (Blueprint $table) {
            $table->dropIndex(['requirements_complete']);
            $table->dropColumn(['requirements_complete', 'requirements_notes', 'application_source', 'application_submitted_at']);
        });
    }
};