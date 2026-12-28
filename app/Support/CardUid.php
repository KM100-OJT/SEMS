<?php

namespace App\Support;

final class CardUid
{
    /**
     * Normalize an NFC/RFID card UID sent by a physical reader.
     *
     * Readers send UIDs as hex, with or without separators and in any case
     * (for example "04:a1:b2:c3", "04 A1 B2 C3" or "04a1b2c3"). These all
     * become "04A1B2C3". Generated badge codes such as "RFID-2026-00001" are
     * kept as-is.
     */
    public static function normalize(?string $value): ?string
    {
        if ($value === null) {
            return null;
        }

        $trimmed = trim($value);
        if ($trimmed === '') {
            return null;
        }

        $compact = preg_replace('/[\s:\-]+/', '', $trimmed);
        if ($compact !== null && preg_match('/^[0-9A-Fa-f]{4,32}$/', $compact) === 1) {
            return strtoupper($compact);
        }

        return $trimmed;
    }

    /**
     * Every stored form a scanned value can match: the raw input and its normalized form.
     *
     * @return array<int, string>
     */
    public static function variants(string $value): array
    {
        $variants = [];
        $trimmed = trim($value);
        if ($trimmed !== '') {
            $variants[] = $trimmed;
        }

        $normalized = self::normalize($value);
        if ($normalized !== null && ! in_array($normalized, $variants, true)) {
            $variants[] = $normalized;
        }

        return $variants;
    }

    /**
     * Uppercase variants for case-insensitive `rfid_uid` queries.
     *
     * @return array<int, string>
     */
    public static function uppercaseVariants(string $value): array
    {
        return array_values(array_unique(array_map('strtoupper', self::variants($value))));
    }
}
