/**
 * Smart School ID and RFID UID Generators for KM100 Skills & Training Center, Inc.
 * Generates unique, official IDs that strictly conform to PostgreSQL VARCHAR limits and turnstile scanner formats.
 */

/**
 * Validates whether a string is a clean, valid School ID (not a URL, path, or long text)
 */
export function isValidSchoolId(candidate) {
  if (!candidate || typeof candidate !== 'string') return false;
  const trimmed = candidate.trim();
  if (trimmed.length === 0 || trimmed.length > 30) return false;
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) return false;
  if (trimmed.includes('drive.google') || trimmed.includes('open?id=')) return false;
  if (trimmed.includes('/') || trimmed.includes('\\')) return false;
  return true;
}

/**
 * Automatically creates a unique KM100 School ID: e.g. 2026-00001
 */
export function generateSmartSchoolId(existingStudents = [], offset = 0) {
  const year = new Date().getFullYear();
  const existingIds = new Set(
    (existingStudents || [])
      .map(s => s && (typeof s === 'object' ? s.school_id : s))
      .filter(id => id && typeof id === 'string')
      .map(id => id.trim().toLowerCase())
  );

  let count = (existingStudents?.length || 0) + 1 + offset;
  let candidate = `${year}-${String(count).padStart(5, '0')}`;

  while (existingIds.has(candidate.toLowerCase())) {
    count++;
    candidate = `${year}-${String(count).padStart(5, '0')}`;
  }

  return candidate;
}

/**
 * Automatically creates a unique RFID UID: e.g. RFID-2026-00001
 */
export function generateSmartRfidUid(existingStudents = [], offset = 0) {
  const year = new Date().getFullYear();
  const existingRfids = new Set(
    (existingStudents || [])
      .map(s => s && (typeof s === 'object' ? s.rfid_uid : s))
      .filter(rfid => rfid && typeof rfid === 'string')
      .map(rfid => rfid.trim().toLowerCase())
  );

  let count = (existingStudents?.length || 0) + 1 + offset;
  let candidate = `RFID-${year}-${String(count).padStart(5, '0')}`;

  while (existingRfids.has(candidate.toLowerCase())) {
    count++;
    candidate = `RFID-${year}-${String(count).padStart(5, '0')}`;
  }

  return candidate;
}


/**
 * Normalize an NFC/RFID card UID typed by a physical reader.
 * Readers send UIDs as hex, with or without separators and in any case
 * (for example "04:a1:b2:c3", "04 A1 B2 C3" or "04a1b2c3"). These all
 * become "04A1B2C3". Generated badge codes such as "RFID-2026-00001" stay as-is.
 */
export function normalizeCardUid(value) {
  if (!value || typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  const compact = trimmed.replace(/[\s:-]+/g, '');
  if (/^[0-9a-fA-F]{4,32}$/.test(compact)) {
    return compact.toUpperCase();
  }
  return trimmed;
}

/**
 * Compare a scanned card value with a stored RFID/NFC UID.
 */
export function matchesCardUid(storedValue, scannedValue) {
  if (!storedValue || !scannedValue) return false;
  if (typeof storedValue !== 'string' || typeof scannedValue !== 'string') return false;
  if (storedValue.trim().toLowerCase() === scannedValue.trim().toLowerCase()) return true;
  return normalizeCardUid(storedValue).toLowerCase() === normalizeCardUid(scannedValue).toLowerCase();
}
