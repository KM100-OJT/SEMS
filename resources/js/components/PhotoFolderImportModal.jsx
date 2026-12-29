import React, { useState, useRef } from 'react';
import {
  FolderOpen,
  Upload,
  X,
  CheckCircle2,
  AlertCircle,
  Image as ImageIcon,
  RefreshCw,
  Check,
  Users
} from 'lucide-react';
import { extractPhotoFromPdfFile, isPdfFile } from '../lib/pdfPhotoHelper';
import { dbService } from '../lib/supabaseClient';

const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'];
const NEW_STUDENT_PREFIX = '__new__';
const GENERIC_FILE_BASE = /^(img|image|photo|pic|picture|scan|scanned|doc|document|unnamed|untitled|file|screenshot|capture|whatsapp image)[\s_-]*\d*$/i;
const SCHOOL_ID_PATTERN = /^\d{4}[-_\s]?\d{4,6}$/;

function isImageFile(file) {
  if (!file) return false;
  if (file.type && file.type.startsWith('image/')) return true;
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  return IMAGE_EXTENSIONS.includes(ext);
}

// Recursively collect ALL files from a folder handle (File System Access API).
// Each entry keeps the names of its parent folders (nearest folder first) so
// photos named Image_00001.jpg can still match a student by their folder name.
async function collectAllFiles(dirHandle, out, parentNames = []) {
  const currentPath = [...parentNames, dirHandle.name];
  try {
    for await (const entry of dirHandle.values()) {
      if (entry.kind === 'directory') {
        await collectAllFiles(entry, out, currentPath);
      } else if (entry.kind === 'file') {
        try {
          const file = await entry.getFile();
          out.push({ file, folderNames: [...currentPath].reverse() });
        } catch (err) {
          // Skip unreadable files.
        }
      }
    }
  } catch (err) {
    // Skip folders we cannot read.
  }
}

function folderNamesFromRelativePath(relativePath) {
  if (!relativePath) return [];
  const parts = String(relativePath).split(/[\\/]/).filter(Boolean);
  parts.pop(); // remove file name
  return parts.reverse(); // nearest folder first
}

async function collectDroppedEntries(entries, out, parentNames = []) {
  for (const entry of entries) {
    if (!entry) continue;
    if (entry.isDirectory) {
      const reader = entry.createReader();
      const children = [];
      // readEntries returns at most 100 entries per call.
      for (;;) {
        const batch = await new Promise((resolve) => reader.readEntries(resolve, () => resolve([])));
        if (!batch || batch.length === 0) break;
        children.push(...batch);
      }
      const nextPath = [...parentNames, entry.name];
      for (const child of children) {
        if (child.isDirectory) {
          await collectDroppedEntries([child], out, nextPath);
        } else if (child.isFile) {
          try {
            const file = await new Promise((resolve, reject) => child.file(resolve, reject));
            out.push({ file, folderNames: [...nextPath].reverse() });
          } catch (err) {
            // Skip unreadable files.
          }
        }
      }
    } else if (entry.isFile) {
      try {
        const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
        out.push({ file, folderNames: [...parentNames].reverse() });
      } catch (err) {
        // Skip unreadable files.
      }
    }
  }
}

function normalizeKey(str) {
  return (str || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function buildNameKeys(student) {
  const first = normalizeKey(student.first_name);
  const middle = normalizeKey(student.middle_name);
  const last = normalizeKey(student.last_name);
  if (!first && !last) return [];
  const keys = new Set();
  if (first || last) {
    keys.add(first + last);
    keys.add(last + first);
  }
  if (middle) {
    keys.add(first + middle + last);
    keys.add(first + last + middle);
    keys.add(last + first + middle);
    keys.add(last + middle + first);
  }
  return [...keys].filter(Boolean);
}

function findStudentForFile(fileName, students) {
  const base = fileName.replace(/\.[^.]+$/, '');
  const norm = normalizeKey(base);
  if (!norm) return null;

  // 1. Exact School ID (e.g. "2026-00006.jpg")
  const byId = students.find((s) => s.school_id && normalizeKey(s.school_id) === norm);
  if (byId) return { student: byId, matchedBy: 'School ID' };

  // 2. Exact RFID UID
  const byRfid = students.find((s) => s.rfid_uid && normalizeKey(s.rfid_uid) === norm);
  if (byRfid) return { student: byRfid, matchedBy: 'RFID' };

  // 3. School ID inside the file name (e.g. "photo_2026-00006")
  const byIdInside = students.find((s) => {
    const key = normalizeKey(s.school_id);
    return key && key.length >= 4 && norm.includes(key);
  });
  if (byIdInside) return { student: byIdInside, matchedBy: 'School ID' };

  // 4. Exact full name (any order, spaces/commas/underscores ignored)
  const byName = students.find((s) => buildNameKeys(s).includes(norm));
  if (byName) return { student: byName, matchedBy: 'Name' };

  // 5. Full name inside the file name (e.g. "1_juan_dela_cruz_2x2")
  const byNameInside = students.find((s) =>
    buildNameKeys(s).some((key) => key.length >= 6 && norm.includes(key))
  );
  if (byNameInside) return { student: byNameInside, matchedBy: 'Name' };

  return null;
}

// Fallback: many folders are named after the student (e.g. "SINANGOTE JOMEL")
// while the images inside are generic (e.g. "Image_00001.jpg").
function findStudentForFolderNames(folderNames, students) {
  for (const folderName of folderNames || []) {
    const raw = String(folderName || '').trim();
    if (!raw) continue;

    // 1. Full folder name exactly matches a School ID or student name.
    const match = findStudentForFile(`${raw}.jpg`, students);
    if (match) return { student: match.student, matchedBy: 'Folder name' };

    // 2. Folder name contains the School ID or full student name.
    const norm = normalizeKey(raw);
    if (!norm) continue;
    const byIdInside = students.find((s) => {
      const key = normalizeKey(s.school_id);
      return key && key.length >= 4 && norm.includes(key);
    });
    if (byIdInside) return { student: byIdInside, matchedBy: 'Folder name' };

    const byNameInside = students.find((s) =>
      buildNameKeys(s).some((key) => key.length >= 6 && norm.includes(key))
    );
    if (byNameInside) return { student: byNameInside, matchedBy: 'Folder name' };
  }
  return null;
}

function titleCase(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

function parsePersonName(raw) {
  const cleaned = String(raw || '')
    .replace(/\.[^.]+$/, '')
    .replace(/[_\-.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;

  if (cleaned.includes(',')) {
    const [lastPart, ...rest] = cleaned.split(',');
    const last = lastPart.trim();
    const first = rest.join(' ').trim();
    if (!first && !last) return null;
    return {
      first_name: titleCase(first || last),
      last_name: titleCase(last)
    };
  }

  const tokens = cleaned.split(' ').filter(Boolean);
  if (tokens.length === 0) return null;
  return {
    first_name: titleCase(tokens[0]),
    last_name: titleCase(tokens.slice(1).join(' '))
  };
}

// Build a new student record from an unmatched file name or its parent folder name.
// Generic camera/scan names (Image_00001.jpg) use the folder name instead.
function deriveNewStudent(fileName, folderNames) {
  const base = String(fileName || '').replace(/\.[^.]+$/, '').trim();
  const baseIsSchoolId = SCHOOL_ID_PATTERN.test(base);
  const baseIsGeneric = !base || GENERIC_FILE_BASE.test(base) || baseIsSchoolId;

  let nameParts = null;
  let nameSource = '';
  if (!baseIsGeneric) {
    nameParts = parsePersonName(base);
    nameSource = 'File name';
  }
  if (!nameParts) {
    for (const folderName of folderNames || []) {
      const raw = String(folderName || '').trim();
      if (!raw) continue;
      if (GENERIC_FILE_BASE.test(raw) || SCHOOL_ID_PATTERN.test(raw)) continue;
      const parsed = parsePersonName(raw);
      if (parsed) {
        nameParts = parsed;
        nameSource = 'Folder name';
        break;
      }
    }
  }
  if (!nameParts && base) {
    nameParts = { first_name: titleCase(base), last_name: '' };
    nameSource = 'File name';
  }
  if (!nameParts) return null;

  const schoolId = baseIsSchoolId ? base.replace(/[_\s]/g, '-') : '';
  const firstName = nameParts.first_name || 'Student';
  let lastName = nameParts.last_name || '';
  if (!lastName && !schoolId) {
    lastName = '';
  }
  const key = normalizeKey(`${firstName}${lastName}${schoolId}`);
  if (!key) return null;

  return {
    key,
    first_name: firstName,
    last_name: lastName || (schoolId ? schoolId : ''),
    school_id: schoolId,
    source: nameSource
  };
}

function newStudentLabel(newStudent) {
  return `${newStudent.first_name || ''} ${newStudent.last_name || ''}`.trim();
}

function detectRequirementType(fileName, folderNames = []) {
  const text = [fileName, ...(folderNames || [])].join(' ').toLowerCase();
  const rules = [
    [/birth|psa|nso/, 'Birth Certificate'],
    [/form[\s_-]?137|transcript|tor\b/, 'Form 137 / Transcript'],
    [/form[\s_-]?138|report[\s_-]?card/, 'Form 138 / Report Card'],
    [/good[\s_-]?moral/, 'Good Moral Certificate'],
    [/valid[\s_-]?id|id[\s_-]?card/, 'Valid ID'],
    [/barangay/, 'Barangay Clearance'],
    [/medical|health/, 'Medical Certificate'],
    [/diploma/, 'Diploma'],
    [/certificate/, 'Certificate'],
    [/2x2|1x1/, 'ID Photo'],
    [/registration|enrollment|application/, 'Registration Form']
  ];
  for (const [pattern, label] of rules) {
    if (pattern.test(text)) return label;
  }
  return 'Photo / Requirement';
}

// Read the batch number from the folder/file name. Most requirement folders are
// named with a batch code such as "RQM49-TWSP-0722-0212", "BATCH 2", etc.
function detectBatchNumber(fileName, folderNames = []) {
  const patterns = [
    /\bRQM[\s._-]*\d[\w.-]*(?:-[\w.]+)*/i,
    /\bTWSP[\s._-]*[A-Z0-9]+(?:-[A-Z0-9]+)*/i,
    /\bBATCH[\s._-]*[A-Z0-9]+/i,
    /\bLOT[\s._-]*[A-Z0-9]+/i
  ];

  const candidates = [
    ...(folderNames || []).slice().reverse(),
    String(fileName || '').replace(/\.[^.]+$/, '')
  ];

  for (const raw of candidates) {
    const name = String(raw || '').trim();
    if (!name || GENERIC_FILE_BASE.test(name) || SCHOOL_ID_PATTERN.test(name)) continue;

    for (const pattern of patterns) {
      const match = name.match(pattern);
      if (match) return match[0].replace(/[\s._-]+$/, '').toUpperCase();
    }

    // Generic batch-like code such as "2026-ABC-01" (must have letters + digits
    // and separators, and must not contain spaces like a person's name).
    if (
      !/\s/.test(name) &&
      /^[A-Z0-9]+(?:[-_][A-Z0-9]+)+$/i.test(name) &&
      /[A-Z]/i.test(name) &&
      /\d/.test(name)
    ) {
      return name.toUpperCase();
    }
  }
  return '';
}

function getDataUrlMime(dataUrl) {
  const match = /^data:([^;,]+)/i.exec(String(dataUrl || ''));
  return match ? match[1] : null;
}

// Grab dropped entries synchronously during the drop event (the browser may
// clear dataTransfer afterward), then read folders recursively asynchronously.
function snapshotDroppedItems(dataTransfer) {
  const entries = [];
  const items = Array.from(dataTransfer?.items || []);
  for (const item of items) {
    try {
      const entry = item.webkitGetAsEntry?.();
      if (entry) entries.push(entry);
    } catch (err) {
      // Ignore items that are not file system entries.
    }
  }
  const plainFiles = Array.from(dataTransfer?.files || []).map((file) => ({
    file,
    folderNames: folderNamesFromRelativePath(file.webkitRelativePath || '')
  }));
  return { entries, plainFiles };
}

function normalizeSelectedItems(fileList) {
  const items = Array.from(fileList || []);
  return items.map((item) => {
    if (item && item.file && Array.isArray(item.folderNames)) return item;
    const file = item;
    return {
      file,
      folderNames: folderNamesFromRelativePath(file?.webkitRelativePath || '')
    };
  });
}

function compressImageFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read file.'));
    reader.onload = (event) => {
      const rawResult = event.target.result;
      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          const MAX_SIZE = 480;
          let width = img.width;
          let height = img.height;

          if (width > height) {
            if (width > MAX_SIZE) {
              height = Math.round((height * MAX_SIZE) / width);
              width = MAX_SIZE;
            }
          } else if (height > MAX_SIZE) {
            width = Math.round((width * MAX_SIZE) / height);
            height = MAX_SIZE;
          }

          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL('image/jpeg', 0.85));
        } catch (err) {
          resolve(rawResult);
        }
      };
      img.onerror = () => reject(new Error('Not a readable image.'));
      img.src = rawResult;
    };
    reader.readAsDataURL(file);
  });
}

function studentLabel(student) {
  if (!student) return '';
  return `${student.first_name || ''} ${student.middle_name ? student.middle_name + ' ' : ''}${student.last_name || ''}`.trim();
}

export default function PhotoFolderImportModal({
  isOpen,
  onClose,
  students = [],
  onUpdateStudent,
  onAddStudent
}) {
  const [rows, setRows] = useState([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [processStatus, setProcessStatus] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [markEnrolled, setMarkEnrolled] = useState(true);
  const [markRequirementsComplete, setMarkRequirementsComplete] = useState(true);
  const [isApplying, setIsApplying] = useState(false);
  const [applyProgress, setApplyProgress] = useState({ done: 0, total: 0 });
  const [resultSummary, setResultSummary] = useState(null);

  const folderInputRef = useRef(null);
  const filesInputRef = useRef(null);

  if (!isOpen) return null;

  const resetState = () => {
    setRows([]);
    setIsProcessing(false);
    setProcessStatus('');
    setErrorMessage('');
    setMarkEnrolled(true);
    setMarkRequirementsComplete(true);
    setIsApplying(false);
    setApplyProgress({ done: 0, total: 0 });
    setResultSummary(null);
    if (folderInputRef.current) folderInputRef.current.value = '';
    if (filesInputRef.current) filesInputRef.current.value = '';
  };

  const handleClose = () => {
    if (isApplying) return;
    resetState();
    onClose();
  };

  // Pick a folder with the browser folder picker (no "upload all files" prompt).
  // Falls back to the classic folder input on browsers without the new API.
  const handlePickFolder = async () => {
    if (isProcessing) return;
    if (typeof window === 'undefined' || typeof window.showDirectoryPicker !== 'function') {
      folderInputRef.current?.click();
      return;
    }
    let dirHandle;
    try {
      dirHandle = await window.showDirectoryPicker({ mode: 'read' });
    } catch (err) {
      // User closed the picker.
      if (err && err.name === 'AbortError') return;
      // API blocked (for example, not a secure page). Use the classic input.
      folderInputRef.current?.click();
      return;
    }

    setErrorMessage('');
    setResultSummary(null);
    setIsProcessing(true);
    setProcessStatus('Reading all files in the folder...');
    const files = [];
    await collectAllFiles(dirHandle, files);
    setIsProcessing(false);
    setProcessStatus('');
    if (files.length === 0) {
      setErrorMessage('That folder is empty.');
      return;
    }
    handleFilesSelected(files);
  };

  const handleFilesSelected = async (fileList) => {
    const items = normalizeSelectedItems(fileList);
    setErrorMessage('');
    setResultSummary(null);

    if (items.length === 0) {
      setErrorMessage('No files were found. Choose a folder with student photos.');
      return;
    }

    setIsProcessing(true);
    const nextRows = [];

    for (let i = 0; i < items.length; i++) {
      const { file, folderNames } = items[i];
      setProcessStatus(`Reading file ${i + 1} of ${items.length}: ${file.name}`);

      const pdf = isPdfFile(file);
      if (!pdf && !isImageFile(file)) {
        nextRows.push({
          fileName: file.name,
          folderNames,
          previewUrl: '',
          matchedBy: '',
          studentId: '',
          newStudent: null,
          skipped: true,
          note: 'Skipped: not an image or PDF file.'
        });
        continue;
      }

      let photoUrl = '';
      try {
        photoUrl = pdf ? await extractPhotoFromPdfFile(file) : await compressImageFile(file);
      } catch (err) {
        nextRows.push({
          fileName: file.name,
          folderNames,
          previewUrl: '',
          matchedBy: '',
          studentId: '',
          newStudent: null,
          skipped: true,
          note: pdf ? 'Skipped: could not read this PDF file.' : 'Skipped: not a readable image file.'
        });
        continue;
      }

      if (!photoUrl) {
        nextRows.push({
          fileName: file.name,
          folderNames,
          previewUrl: '',
          matchedBy: '',
          studentId: '',
          newStudent: null,
          skipped: true,
          note: pdf ? 'Skipped: this PDF has no readable photo.' : 'Skipped: not a readable image file.'
        });
        continue;
      }

      const batchNumber = detectBatchNumber(file.name, folderNames);
      const requirementType = detectRequirementType(file.name, folderNames);

      // Match by file name first (School ID / student name), then fall back to
      // the name of the folder the photo came from.
      let match = findStudentForFile(file.name, students);
      if (!match) {
        match = findStudentForFolderNames(folderNames, students);
      }

      if (match) {
        nextRows.push({
          fileName: file.name,
          folderNames,
          previewUrl: photoUrl,
          matchedBy: match.matchedBy,
          studentId: match.student.id,
          newStudent: null,
          batchNumber,
          requirementType,
          skipped: false,
          note: ''
        });
        continue;
      }

      // No existing student matches. Auto-create a new student from the file
      // name (or the folder name for generic names like Image_00001.jpg).
      // Multiple files in the same student folder share one new student.
      const newStudent = deriveNewStudent(file.name, folderNames);
      if (newStudent) {
        nextRows.push({
          fileName: file.name,
          folderNames,
          previewUrl: photoUrl,
          matchedBy: newStudent.source === 'Folder name' ? 'Folder name (new student)' : 'File name (new student)',
          studentId: '',
          newStudent,
          batchNumber,
          requirementType,
          skipped: false,
          note: `New student will be created: ${newStudentLabel(newStudent)}`
        });
        continue;
      }

      nextRows.push({
        fileName: file.name,
        folderNames,
        previewUrl: photoUrl,
        matchedBy: '',
        studentId: '',
        newStudent: null,
        batchNumber,
        requirementType,
        skipped: false,
        note: 'No matching student found. Pick a student below.'
      });
    }

    setRows(nextRows);
    setProcessStatus('');
    setIsProcessing(false);
  };

  const handleAssignStudent = (rowIndex, value) => {
    setRows((prev) =>
      prev.map((row, idx) => {
        if (idx !== rowIndex) return row;
        if (value && value.startsWith(NEW_STUDENT_PREFIX)) {
          return { ...row, studentId: '', newStudent: row.newStudent, note: '' };
        }
        if (!value) {
          return { ...row, studentId: '', newStudent: null, note: 'No matching student found. Pick a student below.' };
        }
        return { ...row, studentId: value, newStudent: null, note: '' };
      })
    );
  };

  const matchedRows = rows.filter((r) => (r.studentId || r.newStudent) && r.previewUrl);
  const unmatchedRows = rows.filter((r) => !(r.studentId || r.newStudent) && r.previewUrl);
  const skippedRows = rows.filter((r) => !r.previewUrl);

  const handleApply = async () => {
    if (isApplying) return;
    const targets = rows.filter((r) => (r.studentId || r.newStudent) && r.previewUrl);
    if (targets.length === 0) return;

    setIsApplying(true);
    setApplyProgress({ done: 0, total: targets.length });
    const updatedStudentIds = new Set();
    const createdNewStudents = new Map();
    const photoSetFor = new Set();
    const failures = [];
    let requirementCount = 0;
    let newStudentCount = 0;

    const expectedStudentKeys = new Set(
      targets.map((r) => (r.studentId ? r.studentId : `new:${r.newStudent.key}`))
    );

    for (let i = 0; i < targets.length; i++) {
      const row = targets[i];
      let student = row.studentId ? students.find((s) => s.id === row.studentId) : null;
      let skipStudentUpdate = false;

      // Create the new student once per unique file/folder name.
      if (!student && row.newStudent) {
        const newKey = row.newStudent.key;
        if (createdNewStudents.has(newKey)) {
          student = createdNewStudents.get(newKey);
          skipStudentUpdate = true;
        } else if (typeof onAddStudent !== 'function') {
          failures.push({ fileName: row.fileName, reason: 'Creating new students is not available.' });
          setApplyProgress({ done: i + 1, total: targets.length });
          continue;
        } else {
          try {
            const submittedFiles = targets
              .filter((t) => t.newStudent && t.newStudent.key === newKey)
              .map((t) => t.fileName);
            const batchNumber = row.batchNumber || detectBatchNumber(row.fileName, row.folderNames) || null;
            const created = await onAddStudent({
              first_name: row.newStudent.first_name,
              last_name: row.newStudent.last_name || '',
              school_id: row.newStudent.school_id || '',
              batch_number: batchNumber,
              photo_url: row.previewUrl,
              status: markEnrolled ? 'ENROLLED' : 'PENDING',
              requirements_complete: markRequirementsComplete,
              requirements_notes: `Requirements submitted: ${submittedFiles.join(', ')}`,
              application_source: 'photo_folder_upload',
              application_submitted_at: new Date().toISOString()
            });
            if (!created) {
              throw new Error('Server rejected the new student.');
            }
            createdNewStudents.set(newKey, created);
            student = created;
            skipStudentUpdate = true;
            newStudentCount++;
            updatedStudentIds.add(created.id);
            photoSetFor.add(created.id);
          } catch (err) {
            failures.push({ fileName: row.fileName, reason: err?.message || 'Could not create student.' });
            setApplyProgress({ done: i + 1, total: targets.length });
            continue;
          }
        }
      }

      if (!student) {
        failures.push({ fileName: row.fileName, reason: 'Student record no longer exists.' });
        setApplyProgress({ done: i + 1, total: targets.length });
        continue;
      }

      // The first uploaded file for a student becomes their ID photo and
      // updates requirements/enrollment. Extra files only add requirement records.
      if (!skipStudentUpdate && !photoSetFor.has(student.id)) {
        try {
          const rowBatch = row.batchNumber || detectBatchNumber(row.fileName, row.folderNames);
          const updateData = {
            ...student,
            photo_url: row.previewUrl,
            batch_number: rowBatch || student.batch_number || null
          };
          if (markRequirementsComplete) {
            updateData.requirements_complete = true;
          }
          if (markEnrolled) {
            updateData.status = 'ENROLLED';
          }
          const saved = await onUpdateStudent(student.id, updateData);
          if (saved === null) {
            failures.push({ fileName: row.fileName, reason: 'Server rejected the update.' });
          } else {
            photoSetFor.add(student.id);
            updatedStudentIds.add(student.id);
          }
        } catch (err) {
          failures.push({ fileName: row.fileName, reason: err?.message || 'Save failed.' });
        }
      }

      // Persist every submitted file as a requirement record for the student.
      try {
        await dbService.createStudentRequirement(student.id, {
          file_name: row.fileName,
          requirement_type: row.requirementType || detectRequirementType(row.fileName, row.folderNames),
          batch_number: row.batchNumber || detectBatchNumber(row.fileName, row.folderNames) || null,
          folder_path: (row.folderNames || []).slice().reverse().join(' / ') || null,
          file_data: row.previewUrl,
          mime_type: getDataUrlMime(row.previewUrl),
          source: 'photo_folder',
          submitted_at: new Date().toISOString(),
          notes: row.matchedBy ? `Matched by ${row.matchedBy}` : null
        });
        requirementCount++;
      } catch (err) {
        failures.push({
          fileName: row.fileName,
          reason: `Requirement record failed: ${err?.message || 'Save failed.'}`
        });
      }

      setApplyProgress({ done: i + 1, total: targets.length });
    }

    setIsApplying(false);
    const batches = [...new Set(
      targets
        .map((r) => r.batchNumber || detectBatchNumber(r.fileName, r.folderNames))
        .filter(Boolean)
    )];
    setResultSummary({
      successCount: updatedStudentIds.size,
      total: expectedStudentKeys.size,
      requirementCount,
      newStudentCount,
      failures,
      markEnrolled,
      markRequirementsComplete,
      batches
    });
  };

  const totalMatched = matchedRows.length + unmatchedRows.length;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/80 backdrop-blur-md animate-fade-in touch-scroll">
      <div className="w-full max-w-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl sm:rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh] animate-scale-in">
        {/* Header */}
        <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 flex items-center justify-between">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-2xl bg-gradient-to-br from-orange-500 to-amber-600 text-white flex items-center justify-center shadow-lg shadow-orange-500/25 flex-shrink-0">
              <FolderOpen className="w-5 h-5 sm:w-6 sm:h-6" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-white uppercase tracking-tight truncate">
                Upload Photo Folder
              </h3>
              <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                Set photos, create missing students, save each requirement, and enroll
              </p>
            </div>
          </div>
          <button
            onClick={handleClose}
            disabled={isApplying}
            className="w-8 h-8 rounded-xl bg-slate-200/70 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-white flex items-center justify-center transition flex-shrink-0 ml-2 disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-6 overflow-y-auto space-y-4 flex-1">
          {/* RESULT SUMMARY */}
          {resultSummary ? (
            <div className="p-6 text-center space-y-4 animate-scale-in">
              <div className="w-16 h-16 mx-auto rounded-3xl bg-emerald-500/10 border-2 border-emerald-500/30 text-emerald-500 flex items-center justify-center shadow-lg shadow-emerald-500/20">
                <CheckCircle2 className="w-9 h-9" />
              </div>
              <div>
                <h4 className="text-lg font-black text-slate-900 dark:text-white">
                  Updated {resultSummary.successCount} of {resultSummary.total} Students
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-md mx-auto">
                  {resultSummary.newStudentCount > 0 && `${resultSummary.newStudentCount} new student record(s) created. `}
                  {resultSummary.requirementCount} requirement file(s) saved to the database.
                  Photos are saved and will show on each student's School ID card.
                  {resultSummary.markRequirementsComplete && ' Requirements are marked complete.'}
                  {resultSummary.markEnrolled && ' Matched students are enrolled.'}
                  {resultSummary.batches?.length > 0 && ` Batch: ${resultSummary.batches.join(', ')}.`}
                </p>
              </div>

              {resultSummary.failures.length > 0 && (
                <div className="text-left p-3 rounded-2xl bg-red-500/10 border border-red-500/25 text-red-600 dark:text-red-400 text-xs space-y-1">
                  <p className="font-bold flex items-center gap-1.5">
                    <AlertCircle className="w-4 h-4" />
                    <span>{resultSummary.failures.length} item(s) failed to save</span>
                  </p>
                  {resultSummary.failures.map((f, i) => (
                    <p key={i} className="pl-5 text-[11px]">
                      {f.fileName} — {f.reason}
                    </p>
                  ))}
                </div>
              )}

              <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-3">
                <button
                  type="button"
                  onClick={handleClose}
                  className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-[#f97316] hover:bg-[#ea580c] text-white text-xs font-black shadow-lg shadow-orange-500/25 transition flex items-center justify-center gap-2"
                >
                  <Users className="w-4 h-4" />
                  <span>View Student Directory</span>
                </button>
                <button
                  type="button"
                  onClick={resetState}
                  className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold transition flex items-center justify-center gap-1.5"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Upload Another Folder</span>
                </button>
              </div>
            </div>
          ) : rows.length === 0 ? (
            /* STEP 1: PICK FOLDER OR PHOTOS */
            <div className="space-y-4">
              <input
                ref={folderInputRef}
                type="file"
                webkitdirectory=""
                directory=""
                multiple
                onChange={(e) => handleFilesSelected(e.target.files)}
                className="hidden"
              />
              <input
                ref={filesInputRef}
                type="file"
                accept="image/*"
                multiple
                onChange={(e) => handleFilesSelected(e.target.files)}
                className="hidden"
              />

              <div
                onClick={() => !isProcessing && handlePickFolder()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={async (e) => {
                  e.preventDefault();
                  if (isProcessing) return;
                  const { entries, plainFiles } = snapshotDroppedItems(e.dataTransfer);
                  if (entries.length > 0) {
                    setIsProcessing(true);
                    setProcessStatus('Reading dropped folder...');
                    const collected = [];
                    await collectDroppedEntries(entries, collected);
                    setIsProcessing(false);
                    setProcessStatus('');
                    if (collected.length > 0) {
                      handleFilesSelected(collected);
                      return;
                    }
                  }
                  if (plainFiles.length > 0) {
                    handleFilesSelected(plainFiles);
                  }
                }}
                className="flex flex-col items-center justify-center p-8 sm:p-10 rounded-3xl border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-orange-500 dark:hover:border-orange-500 bg-slate-50/70 hover:bg-orange-50/20 dark:bg-slate-950 dark:hover:bg-orange-950/10 cursor-pointer transition group text-center"
              >
                <div className="w-14 h-14 rounded-2xl bg-orange-500/10 dark:bg-orange-500/20 text-orange-600 dark:text-orange-400 flex items-center justify-center mb-3 group-hover:scale-110 transition-transform">
                  {isProcessing ? (
                    <div className="w-6 h-6 border-2 border-orange-500 border-t-transparent rounded-full animate-spin" />
                  ) : (
                    <FolderOpen className="w-7 h-7" />
                  )}
                </div>
                <p className="text-sm font-extrabold text-slate-800 dark:text-slate-100">
                  {isProcessing ? processStatus || 'Reading photos...' : 'Select or Drop a Photo Folder'}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-md">
                  Name each photo with the student's <span className="font-mono font-bold text-orange-600 dark:text-orange-400">School ID</span> or{' '}
                  <span className="font-bold text-orange-600 dark:text-orange-400">full name</span> (for example
                  <span className="font-mono"> 2026-00006.jpg</span> or <span className="font-mono">Juan_Dela_Cruz.jpg</span>),
                  or put the photos inside a folder named after the student.
                  If no student matches, a new student record is created from the file/folder name,
                  and every uploaded file is saved as a submitted requirement (RQM).
                  The batch number is read automatically from a folder/file code such as{' '}
                  <span className="font-mono">RQM49-TWSP-0722-0212</span> or <span className="font-mono">BATCH 2</span>.
                  JPG, PNG, WEBP, or PDF are supported. For a PDF, the photo is taken from inside the file.
                </p>
                <p className="mt-2 max-w-md text-[11px] text-slate-500 dark:text-slate-400 bg-slate-100/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2">
                  <span className="font-bold text-slate-700 dark:text-slate-200">Folder picker tip:</span>{' '}
                  Windows only lists sub-folders there, not files. Open the student's folder and click{' '}
                  <span className="font-bold">Select Folder</span> — the app then reads the photos inside it.
                  You can also drag the folder from File Explorer and drop it here.
                </p>
                {!isProcessing && (
                  <div className="mt-4 flex flex-col sm:flex-row items-center gap-2">
                    <span className="px-4 py-2 rounded-xl bg-[#f97316] hover:bg-[#ea580c] text-white text-xs font-bold transition shadow-sm flex items-center gap-2">
                      <FolderOpen className="w-4 h-4" />
                      <span>Browse Folder</span>
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        filesInputRef.current?.click();
                      }}
                      className="px-4 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-bold transition flex items-center gap-2"
                    >
                      <Upload className="w-4 h-4 text-orange-500" />
                      <span>Choose Photos</span>
                    </button>
                  </div>
                )}
              </div>

              {errorMessage && (
                <div className="p-3.5 rounded-2xl bg-red-500/10 border border-red-500/25 text-red-600 dark:text-red-400 text-xs flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 flex-shrink-0" />
                  <span>{errorMessage}</span>
                </div>
              )}
            </div>
          ) : (
            /* STEP 2: MATCH PREVIEW & APPLY */
            <div className="space-y-4">
              <div className="p-4 rounded-2xl bg-orange-500/10 border border-orange-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-orange-500/20 text-orange-600 dark:text-orange-400 flex items-center justify-center flex-shrink-0">
                    <ImageIcon className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-[10px] font-black">
                        {matchedRows.length} Matched
                      </span>
                      {unmatchedRows.length > 0 && (
                        <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-700 dark:text-amber-300 text-[10px] font-black">
                          {unmatchedRows.length} Unmatched
                        </span>
                      )}
                      {skippedRows.length > 0 && (
                        <span className="px-2 py-0.5 rounded-full bg-slate-500/20 text-slate-600 dark:text-slate-300 text-[10px] font-black">
                          {skippedRows.length} Skipped
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                      {rows.length} file(s) read from this folder • {skippedRows.length} not readable as image
                      {(() => {
                        const batches = [...new Set(rows.map((r) => r.batchNumber).filter(Boolean))];
                        return batches.length > 0 ? ` • Batch: ${batches.join(', ')}` : ' • No batch number detected';
                      })()}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={resetState}
                  disabled={isApplying}
                  className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-bold hover:bg-slate-50 dark:hover:bg-slate-700 transition flex items-center gap-1.5 active:scale-95 disabled:opacity-40"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Choose Again</span>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <label className="flex items-start gap-2.5 p-3 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={markRequirementsComplete}
                    onChange={(e) => setMarkRequirementsComplete(e.target.checked)}
                    disabled={isApplying}
                    className="mt-0.5 w-4 h-4 rounded text-orange-600 cursor-pointer"
                  />
                  <span className="text-xs text-slate-700 dark:text-slate-300">
                    <span className="font-bold block">Mark requirements complete (RQM)</span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      Sets Requirements Complete = Yes for every matched student.
                    </span>
                  </span>
                </label>
                <label className="flex items-start gap-2.5 p-3 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={markEnrolled}
                    onChange={(e) => setMarkEnrolled(e.target.checked)}
                    disabled={isApplying}
                    className="mt-0.5 w-4 h-4 rounded text-orange-600 cursor-pointer"
                  />
                  <span className="text-xs text-slate-700 dark:text-slate-300">
                    <span className="font-bold block">Enroll matched students</span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      Sets Enrollment Status = Enrolled for every matched student.
                    </span>
                  </span>
                </label>
              </div>

              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/60">
                  {rows.map((row, index) => {
                    const assignedExisting = row.studentId ? students.find((s) => s.id === row.studentId) : null;
                    const assignedNew = !assignedExisting && row.newStudent ? row.newStudent : null;
                    const assigned = assignedExisting || assignedNew;
                    const selectValue = assignedExisting
                      ? assignedExisting.id
                      : (assignedNew ? `${NEW_STUDENT_PREFIX}${assignedNew.key}` : '');
                    return (
                      <div key={`${row.fileName}-${index}`} className="flex items-center gap-3 p-2.5">
                        {row.previewUrl ? (
                          <img
                            src={row.previewUrl}
                            alt={row.fileName}
                            className="w-10 h-10 rounded-xl object-cover border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 flex-shrink-0"
                          />
                        ) : (
                          <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-400 flex items-center justify-center flex-shrink-0">
                            <AlertCircle className="w-4 h-4" />
                          </div>
                        )}
                        <div className="flex-1 min-w-0">
                          <p className="text-xs font-bold text-slate-900 dark:text-white truncate" title={row.fileName}>
                            {row.fileName}
                          </p>
                          {assignedExisting ? (
                            <p className="text-[11px] text-emerald-600 dark:text-emerald-400 truncate flex items-center gap-1">
                              <Check className="w-3 h-3 flex-shrink-0" />
                              <span className="truncate">
                                {studentLabel(assignedExisting)} • {assignedExisting.school_id}
                                {row.matchedBy ? ` (${row.matchedBy})` : ''}
                              </span>
                            </p>
                          ) : assignedNew ? (
                            <p className="text-[11px] text-emerald-600 dark:text-emerald-400 truncate flex items-center gap-1">
                              <Check className="w-3 h-3 flex-shrink-0" />
                              <span className="truncate">
                                New student: {newStudentLabel(assignedNew)}
                                {row.matchedBy ? ` (${row.matchedBy})` : ''}
                              </span>
                            </p>
                          ) : (
                            <p className="text-[11px] text-amber-600 dark:text-amber-400 truncate">
                              {row.note || 'Not matched.'}
                            </p>
                          )}
                          {(row.batchNumber || row.requirementType) && (
                            <div className="flex items-center gap-1 mt-1 flex-wrap">
                              {row.batchNumber && (
                                <span className="px-1.5 py-0.5 rounded bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border border-indigo-500/25 text-[9px] font-black uppercase tracking-wider">
                                  Batch: {row.batchNumber}
                                </span>
                              )}
                              {row.requirementType && (
                                <span className="px-1.5 py-0.5 rounded bg-orange-500/10 text-orange-700 dark:text-orange-300 border border-orange-500/25 text-[9px] font-bold">
                                  RQM: {row.requirementType}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                        <div className="w-44 sm:w-56 flex-shrink-0">
                          <select
                            value={selectValue}
                            onChange={(e) => handleAssignStudent(index, e.target.value)}
                            disabled={isApplying || !row.previewUrl}
                            className={`w-full bg-slate-50 dark:bg-slate-950 border rounded-xl px-2 py-1.5 text-[11px] font-semibold focus:outline-none focus:border-orange-500 disabled:opacity-50 ${
                              assigned
                                ? 'border-emerald-500/40 text-slate-800 dark:text-slate-200'
                                : 'border-amber-500/40 text-amber-700 dark:text-amber-300'
                            }`}
                          >
                            <option value="">— Not assigned —</option>
                            {row.newStudent && (
                              <option value={`${NEW_STUDENT_PREFIX}${row.newStudent.key}`}>
                                New student — {newStudentLabel(row.newStudent)}
                              </option>
                            )}
                            {students.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.school_id} — {studentLabel(s)}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {isApplying && (
                <div className="p-3 rounded-2xl bg-orange-500/10 border border-orange-500/30 text-xs font-bold text-orange-700 dark:text-orange-300 flex items-center gap-2">
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>Saving photos {applyProgress.done} of {applyProgress.total}...</span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        {!resultSummary && rows.length > 0 && (
          <div className="p-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 flex flex-col sm:flex-row items-center justify-between gap-3">
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {matchedRows.length} of {rows.length} file(s) will be saved
              {(() => {
                const newKeys = new Set(matchedRows.filter((r) => r.newStudent).map((r) => r.newStudent.key));
                return newKeys.size > 0 ? ` • ${newKeys.size} new student(s) will be created` : '';
              })()}
              .
            </p>
            <div className="flex items-center gap-2 w-full sm:w-auto">
              <button
                type="button"
                onClick={handleClose}
                disabled={isApplying}
                className="flex-1 sm:flex-none px-4 py-2 rounded-xl text-xs font-semibold text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white active:scale-95 transition disabled:opacity-40"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleApply}
                disabled={isApplying || matchedRows.length === 0}
                className="flex-1 sm:flex-none px-5 py-2.5 bg-[#f97316] hover:bg-[#ea580c] text-white rounded-xl text-xs font-bold transition shadow-md shadow-orange-500/25 active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2"
              >
                {isApplying ? (
                  <RefreshCw className="w-4 h-4 animate-spin" />
                ) : (
                  <Check className="w-4 h-4" />
                )}
                <span>{markEnrolled ? 'Save Photos, RQM & Enroll' : 'Save Photos & RQM'}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
