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

const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'];

function isImageFile(file) {
  if (!file) return false;
  if (file.type && file.type.startsWith('image/')) return true;
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  return IMAGE_EXTENSIONS.includes(ext);
}

// Recursively collect ALL files from a folder handle (File System Access API).
// Every file is returned, including files with no image extension.
async function collectAllFiles(dirHandle, out) {
  try {
    for await (const entry of dirHandle.values()) {
      if (entry.kind === 'directory') {
        await collectAllFiles(entry, out);
      } else if (entry.kind === 'file') {
        try {
          const file = await entry.getFile();
          out.push(file);
        } catch (err) {
          // Skip unreadable files.
        }
      }
    }
  } catch (err) {
    // Skip folders we cannot read.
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
  onUpdateStudent
}) {
  const [rows, setRows] = useState([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [processStatus, setProcessStatus] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [markEnrolled, setMarkEnrolled] = useState(true);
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
    const files = Array.from(fileList || []);
    setErrorMessage('');
    setResultSummary(null);

    if (files.length === 0) {
      setErrorMessage('No files were found. Choose a folder with student photos.');
      return;
    }

    setIsProcessing(true);
    const usedStudentIds = new Set();
    const nextRows = [];

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      setProcessStatus(`Reading file ${i + 1} of ${files.length}: ${file.name}`);

      let photoUrl = '';
      const pdf = isPdfFile(file);
      try {
        photoUrl = pdf ? await extractPhotoFromPdfFile(file) : await compressImageFile(file);
      } catch (err) {
        nextRows.push({
          fileName: file.name,
          previewUrl: '',
          matchedBy: '',
          studentId: '',
          duplicate: false,
          skipped: true,
          note: pdf ? 'Skipped: could not read this PDF file.' : 'Skipped: not a readable image file.'
        });
        continue;
      }

      if (!photoUrl) {
        nextRows.push({
          fileName: file.name,
          previewUrl: '',
          matchedBy: '',
          studentId: '',
          duplicate: false,
          skipped: true,
          note: pdf ? 'Skipped: this PDF has no readable photo.' : 'Skipped: not a readable image file.'
        });
        continue;
      }

      const match = findStudentForFile(file.name, students);
      if (!match) {
        nextRows.push({
          fileName: file.name,
          previewUrl: photoUrl,
          matchedBy: '',
          studentId: '',
          duplicate: false,
          note: 'No matching student found. Pick a student below.'
        });
        continue;
      }

      if (usedStudentIds.has(match.student.id)) {
        nextRows.push({
          fileName: file.name,
          previewUrl: photoUrl,
          matchedBy: match.matchedBy,
          studentId: '',
          duplicate: true,
          note: `Already used by an earlier photo (${match.student.school_id}).`
        });
        continue;
      }

      usedStudentIds.add(match.student.id);
      nextRows.push({
        fileName: file.name,
        previewUrl: photoUrl,
        matchedBy: match.matchedBy,
        studentId: match.student.id,
        duplicate: false,
        note: ''
      });
    }

    setRows(nextRows);
    setProcessStatus('');
    setIsProcessing(false);
  };

  const handleAssignStudent = (rowIndex, studentId) => {
    setRows((prev) =>
      prev.map((row, idx) => (idx === rowIndex ? { ...row, studentId, duplicate: false } : row))
    );
  };

  const matchedRows = rows.filter((r) => r.studentId && r.previewUrl);
  const unmatchedRows = rows.filter((r) => !r.studentId && r.previewUrl);
  const skippedRows = rows.filter((r) => !r.previewUrl);

  const handleApply = async () => {
    if (isApplying) return;
    const targets = rows.filter((r) => r.studentId && r.previewUrl);
    if (targets.length === 0) return;

    setIsApplying(true);
    setApplyProgress({ done: 0, total: targets.length });
    let successCount = 0;
    const failures = [];

    for (let i = 0; i < targets.length; i++) {
      const row = targets[i];
      const student = students.find((s) => s.id === row.studentId);
      if (!student) {
        failures.push({ fileName: row.fileName, reason: 'Student record no longer exists.' });
      } else {
        try {
          const updateData = { ...student, photo_url: row.previewUrl };
          if (markEnrolled) {
            updateData.requirements_complete = true;
            updateData.status = 'ENROLLED';
          }
          const saved = await onUpdateStudent(student.id, updateData);
          if (saved === null) {
            failures.push({ fileName: row.fileName, reason: 'Server rejected the update.' });
          } else {
            successCount++;
          }
        } catch (err) {
          failures.push({ fileName: row.fileName, reason: err?.message || 'Save failed.' });
        }
      }
      setApplyProgress({ done: i + 1, total: targets.length });
    }

    setIsApplying(false);
    setResultSummary({ successCount, failures, total: targets.length, markEnrolled });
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
                Set student photos from file names, complete requirements, and enroll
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
                  Photos are saved and will show on each student's School ID card.
                  {resultSummary.markEnrolled && ' Matched students now have complete requirements and are enrolled.'}
                </p>
              </div>

              {resultSummary.failures.length > 0 && (
                <div className="text-left p-3 rounded-2xl bg-red-500/10 border border-red-500/25 text-red-600 dark:text-red-400 text-xs space-y-1">
                  <p className="font-bold flex items-center gap-1.5">
                    <AlertCircle className="w-4 h-4" />
                    <span>{resultSummary.failures.length} photo(s) failed to save</span>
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
                onDrop={(e) => {
                  e.preventDefault();
                  if (!isProcessing && e.dataTransfer.files?.length) {
                    handleFilesSelected(e.dataTransfer.files);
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
                  <span className="font-mono"> 2026-00006.jpg</span> or <span className="font-mono">Juan_Dela_Cruz.jpg</span>).
                  JPG, PNG, WEBP, or PDF are supported. For a PDF, the photo is taken from inside the file.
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

              <label className="flex items-start gap-2.5 p-3 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={markEnrolled}
                  onChange={(e) => setMarkEnrolled(e.target.checked)}
                  disabled={isApplying}
                  className="mt-0.5 w-4 h-4 rounded text-orange-600 cursor-pointer"
                />
                <span className="text-xs text-slate-700 dark:text-slate-300">
                  <span className="font-bold block">Mark requirements complete and enroll matched students</span>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    Sets Requirements Complete = Yes and Enrollment Status = Enrolled for every matched student.
                  </span>
                </span>
              </label>

              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/60">
                  {rows.map((row, index) => {
                    const assigned = row.studentId ? students.find((s) => s.id === row.studentId) : null;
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
                          {assigned ? (
                            <p className="text-[11px] text-emerald-600 dark:text-emerald-400 truncate flex items-center gap-1">
                              <Check className="w-3 h-3 flex-shrink-0" />
                              <span className="truncate">
                                {studentLabel(assigned)} • {assigned.school_id}
                                {row.matchedBy ? ` (${row.matchedBy})` : ''}
                              </span>
                            </p>
                          ) : (
                            <p className="text-[11px] text-amber-600 dark:text-amber-400 truncate">
                              {row.note || 'Not matched.'}
                            </p>
                          )}
                        </div>
                        <div className="w-44 sm:w-56 flex-shrink-0">
                          <select
                            value={row.studentId || ''}
                            onChange={(e) => handleAssignStudent(index, e.target.value)}
                            disabled={isApplying || !row.previewUrl}
                            className={`w-full bg-slate-50 dark:bg-slate-950 border rounded-xl px-2 py-1.5 text-[11px] font-semibold focus:outline-none focus:border-orange-500 disabled:opacity-50 ${
                              assigned
                                ? 'border-emerald-500/40 text-slate-800 dark:text-slate-200'
                                : 'border-amber-500/40 text-amber-700 dark:text-amber-300'
                            }`}
                          >
                            <option value="">— Not assigned —</option>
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
              {matchedRows.length} of {rows.length} photo(s) will be saved.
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
                <span>{markEnrolled ? 'Save Photos & Enroll' : 'Save Photos'}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
