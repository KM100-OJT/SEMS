import React, { useEffect, useState } from 'react';
import {
  X,
  Search,
  Globe,
  KeyRound,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Link2,
  Users,
  ChevronLeft,
  ChevronRight,
  Download
} from 'lucide-react';
import { dbService } from '../lib/supabaseClient';

const URL_STORAGE_KEY = 'km100_remote_system_url';
const KEY_STORAGE_KEY = 'km100_remote_system_key';

const IMPORT_FIELDS = [
  'school_id',
  'rfid_uid',
  'first_name',
  'middle_name',
  'last_name',
  'gender',
  'grade_level',
  'section',
  'course_strand',
  'email',
  'contact_number',
  'photo_url',
  'blood_type',
  'status',
  'requirements_complete',
  'requirements_notes',
  'application_submitted_at'
];

function studentKey(student) {
  return student.school_id || student.id || `${student.first_name}-${student.last_name}`;
}

function statusBadge(status) {
  const value = String(status || '').toUpperCase();
  if (value === 'ENROLLED') {
    return 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30';
  }
  if (value === 'DECLINED') {
    return 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/30';
  }
  return 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30';
}

export default function ConnectSystemModal({ isOpen, onClose, onImported }) {
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [search, setSearch] = useState('');
  const [isConnecting, setIsConnecting] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState(null);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState({});
  const [importResult, setImportResult] = useState(null);
  const [resolvedUrl, setResolvedUrl] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    try {
      setBaseUrl(localStorage.getItem(URL_STORAGE_KEY) || '');
      setApiKey(sessionStorage.getItem(KEY_STORAGE_KEY) || '');
    } catch {}
  }, [isOpen]);

  if (!isOpen) return null;

  const existingIds = new Set(preview?.existing_school_ids || []);
  const remoteStudents = preview?.students || [];
  const meta = preview?.meta || { current_page: 1, last_page: 1, total: remoteStudents.length };

  const selectedStudents = remoteStudents.filter((student) => selected[studentKey(student)]);

  const resetPreview = () => {
    setPreview(null);
    setSelected({});
    setImportResult(null);
    setError('');
    setPage(1);
    setResolvedUrl('');
  };

  const handleClose = () => {
    if (isConnecting || isImporting) return;
    resetPreview();
    onClose();
  };

  const fetchRemote = async (targetPage) => {
    if (!baseUrl.trim() || !apiKey.trim()) {
      setError('Enter the other system URL and its API key.');
      return;
    }

    setIsConnecting(true);
    setError('');

    try {
      const target = resolvedUrl || baseUrl.trim();

      const data = await dbService.previewRemoteStudents({
        baseUrl: target,
        apiKey: apiKey.trim(),
        search: search.trim(),
        page: targetPage
      });

      const existing = new Set(data.existing_school_ids || []);
      const nextSelected = {};
      (data.students || []).forEach((student) => {
        const key = studentKey(student);
        if (!existing.has(student.school_id)) {
          nextSelected[key] = true;
        }
      });

      setPreview(data);
      setSelected(nextSelected);
      setPage(data.meta?.current_page || targetPage);
      // Keep the address that answered, so paging skips the search step.
      setResolvedUrl(data.endpoint || target);

      try {
        localStorage.setItem(URL_STORAGE_KEY, baseUrl.trim());
        sessionStorage.setItem(KEY_STORAGE_KEY, apiKey.trim());
      } catch {}
    } catch (err) {
      setPreview(null);
      setError(err?.message || 'Could not connect to the other system.');
    } finally {
      setIsConnecting(false);
    }
  };

  const handleToggle = (key) => {
    setSelected((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const allSelected = remoteStudents.length > 0 && selectedStudents.length === remoteStudents.length;

  const handleToggleAll = () => {
    if (allSelected) {
      setSelected({});
      return;
    }
    const next = {};
    remoteStudents.forEach((student) => {
      next[studentKey(student)] = true;
    });
    setSelected(next);
  };

  const handleImport = async () => {
    if (isImporting || selectedStudents.length === 0) return;

    setIsImporting(true);
    setError('');
    setImportResult(null);

    try {
      const payload = selectedStudents.map((student) => {
        const record = {};
        IMPORT_FIELDS.forEach((field) => {
          if (student[field] !== undefined) {
            record[field] = student[field];
          }
        });
        return record;
      });

      const result = await dbService.importRemoteStudents({
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim(),
        students: payload
      });

      setImportResult(result);
      if (typeof onImported === 'function') {
        await onImported();
      }
      await fetchRemote(page);
    } catch (err) {
      setError(err?.message || 'Import failed.');
    } finally {
      setIsImporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-3 sm:p-4">
      <div className="w-full max-w-4xl max-h-[92vh] flex flex-col bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 sm:px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h3 className="text-base sm:text-lg font-black text-slate-900 dark:text-white flex items-center gap-2">
              <Link2 className="w-5 h-5 text-[#f97316]" />
              <span>Connect to Another System</span>
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Pull students from a partner KM100 system that exposes the Integration API.
            </p>
          </div>
          <button
            onClick={handleClose}
            disabled={isConnecting || isImporting}
            className="p-2 rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
            title="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-4 space-y-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setImportResult(null);
              fetchRemote(1);
            }}
            className="space-y-3"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                  Other system URL
                </label>
                <div className="relative">
                  <Globe className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={baseUrl}
                    onChange={(e) => {
                      setBaseUrl(e.target.value);
                      setResolvedUrl('');
                    }}
                    placeholder="https://other-system.example.com"
                    title="Paste the other system's web address or its API address"
                    className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl pl-9 pr-3 py-2.5 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-[#f97316] focus:ring-1 focus:ring-[#f97316]/30"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                  API key
                </label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="password"
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder="INTEGRATION_API_KEY of the other system"
                    autoComplete="off"
                    className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl pl-9 pr-3 py-2.5 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-[#f97316] focus:ring-1 focus:ring-[#f97316]/30"
                  />
                </div>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <div className="relative flex-1">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Optional: search by name or school ID in the other system"
                  className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl pl-9 pr-3 py-2.5 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-[#f97316] focus:ring-1 focus:ring-[#f97316]/30"
                />
              </div>
              <button
                type="submit"
                disabled={isConnecting}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-[#f97316] hover:bg-[#ea580c] text-white rounded-xl text-xs font-bold transition shadow-md shadow-orange-500/25 active:scale-95 disabled:opacity-60"
              >
                {isConnecting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Globe className="w-4 h-4" />}
                <span>{isConnecting ? 'Connecting...' : 'Connect'}</span>
              </button>
            </div>
          </form>

          {error && (
            <div className="flex items-start gap-2 px-3 py-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-400 text-xs">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {importResult && (
            <div className="flex items-start gap-2 px-3 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-400 text-xs">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <div className="font-bold">
                  {importResult.message || `Created: ${importResult.created}, Updated: ${importResult.updated}.`}
                </div>
                {(importResult.errors || []).length > 0 && (
                  <ul className="mt-1 list-disc pl-4 space-y-0.5">
                    {importResult.errors.map((msg, idx) => (
                      <li key={idx}>{msg}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}

          {preview && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                  <Users className="w-4 h-4 text-[#f97316]" />
                  <span>
                    Found <strong className="text-slate-900 dark:text-white">{meta.total}</strong> student
                    {meta.total === 1 ? '' : 's'} on the other system
                    {meta.last_page > 1 ? ` • page ${meta.current_page} of ${meta.last_page}` : ''}
                    {resolvedUrl && resolvedUrl !== baseUrl.trim() ? ` • API: ${resolvedUrl}` : ''}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => fetchRemote(page - 1)}
                    disabled={isConnecting || page <= 1}
                    className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 disabled:opacity-40 hover:bg-slate-100 dark:hover:bg-slate-800"
                    title="Previous page"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => fetchRemote(page + 1)}
                    disabled={isConnecting || page >= meta.last_page}
                    className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 disabled:opacity-40 hover:bg-slate-100 dark:hover:bg-slate-800"
                    title="Next page"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {remoteStudents.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
                  No students returned by the other system.
                </div>
              ) : (
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  <div className="max-h-64 overflow-y-auto">
                    <table className="w-full text-left">
                      <thead className="bg-slate-100 dark:bg-slate-950/70 sticky top-0 text-[10px] uppercase tracking-wider text-slate-600 dark:text-slate-400">
                        <tr>
                          <th className="py-2 px-3 w-9">
                            <input
                              type="checkbox"
                              checked={allSelected}
                              onChange={handleToggleAll}
                              className="accent-[#f97316]"
                            />
                          </th>
                          <th className="py-2 px-3">Student</th>
                          <th className="py-2 px-3">School ID</th>
                          <th className="py-2 px-3">Course</th>
                          <th className="py-2 px-3">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60 text-xs">
                        {remoteStudents.map((student) => {
                          const key = studentKey(student);
                          const inDirectory = existingIds.has(student.school_id);
                          return (
                            <tr key={key} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                              <td className="py-2 px-3">
                                <input
                                  type="checkbox"
                                  checked={!!selected[key]}
                                  onChange={() => handleToggle(key)}
                                  className="accent-[#f97316]"
                                />
                              </td>
                              <td className="py-2 px-3">
                                <div className="font-bold text-slate-900 dark:text-white">
                                  {student.full_name || `${student.first_name || ''} ${student.last_name || ''}`.trim()}
                                </div>
                                {inDirectory && (
                                  <span className="text-[10px] font-bold text-blue-600 dark:text-blue-400">
                                    Already in directory (will update)
                                  </span>
                                )}
                              </td>
                              <td className="py-2 px-3 font-mono text-slate-700 dark:text-slate-300">
                                {student.school_id || '-'}
                              </td>
                              <td className="py-2 px-3 text-slate-600 dark:text-slate-400">
                                {student.course_strand || '-'}
                              </td>
                              <td className="py-2 px-3">
                                <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold border ${statusBadge(student.status)}`}>
                                  {student.status || 'NOT_ENROLLED'}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 px-5 sm:px-6 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40">
          <span className="text-xs text-slate-500 dark:text-slate-400">
            {preview ? `${selectedStudents.length} selected` : 'Not connected'}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleClose}
              disabled={isConnecting || isImporting}
              className="px-4 py-2 rounded-full text-xs font-bold border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              Close
            </button>
            <button
              type="button"
              onClick={handleImport}
              disabled={isImporting || !preview || selectedStudents.length === 0}
              className="inline-flex items-center gap-2 px-5 py-2 rounded-full text-xs font-bold bg-[#f97316] hover:bg-[#ea580c] text-white shadow-md shadow-orange-500/25 active:scale-95 disabled:opacity-50"
            >
              {isImporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
              <span>{isImporting ? 'Importing...' : 'Import Selected'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
