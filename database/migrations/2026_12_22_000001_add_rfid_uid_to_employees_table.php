<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Add the NFC/RFID card UID column for employees, instructors and staff.
     */
    public function up(): void
    {
        if (! Schema::hasColumn('employees', 'rfid_uid')) {
            Schema::table('employees', function (Blueprint $table) {
                $table->string('rfid_uid', 100)->nullable()->unique()->after('employee_id');
            });
        }
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        if (Schema::hasColumn('employees', 'rfid_uid')) {
            Schema::table('employees', function (Blueprint $table) {
                $table->dropUnique(['rfid_uid']);
                $table->dropColumn('rfid_uid');
            });
        }
    }
};
