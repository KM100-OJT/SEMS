import React, { useEffect, useState } from 'react';
import {
  X,
  FolderOpen,
  RefreshCw,
  AlertCircle,
  Download,
  Trash2,
  Calendar,
  FileText,
  Eye,
  Image as ImageIcon,
  CheckCircle2
} from 'lucide-react';
import { dbService } from '../lib/supabaseClient';

function studentFullName(student) {
  if (!student) return '';
  return `${student.first_name || ''} ${student.middle_name ? student.middle_name + ' ' : ''}${student.last_name || ''}`.trim();
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString();
}

function isPreviewableImage(requirement) {
  const data = String(requirement?.file_data || '');
  if (!data) return false;
  if (/^data:image\//i.test(data)) return true;
  if (/^https?:\/\//i.test(data) && !(requirement?.mime_type || '').toLowerCase().includes('pdf')) return true;
  return false;
}

export default function StudentRequirementsModal({ isOpen, onClose, student }) {
  const [requirements, setRequirements] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [deletingId, setDeletingId] = useState(null);
  const [previewRequirement, setPreviewRequirement] = useState(null);

  const loadRequirements = async () => {
    if (!student?.id) return;
    setIsLoading(true);
    setErrorMessage('');
    try {
      const data = await dbService.getStudentRequirements(student.id);
      setRequirements(Array.isArray(data) ? data : []);
    } catch (err) {
      setErrorMessage(err?.message || 'Failed to load requirements.');
      setRequirements([]);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen && student?.id) {
      setPreviewRequirement(null);
      loadRequirements();
    } else if (!isOpen) {
      setRequirements([]);
      setErrorMessage('');
      setPreviewRequirement(null);
    }
  }, [isOpen, student?.id]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (previewRequirement) setPreviewRequirement(null);
        else onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, previewRequirement, onClose]);

  if (!isOpen || !student) return null;

  const handleDelete = async (requirement) => {
    if (deletingId) return;
    const ok = window.confirm(`Delete requirement "${requirement.file_name}"? This cannot be undone.`);
    if (!ok) return;
    setDeletingId(requirement.id);
    try {
      await dbService.deleteStudentRequirement(student.id, requirement.id);
      setRequirements((prev) => prev.filter((r) => r.id !== requirement.id));
      if (previewRequirement?.id === requirement.id) setPreviewRequirement(null);
    } catch (err) {
      alert('Failed to delete requirement: ' + (err?.message || err));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/80 backdrop-blur-md animate-fade-in touch-scroll"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl sm:rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh] animate-scale-in"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-2xl bg-gradient-to-br from-orange-500 to-amber-600 text-white flex items-center justify-center shadow-lg shadow-orange-500/25 flex-shrink-0">
              <FolderOpen className="w-5 h-5 sm:w-6 sm:h-6" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-white uppercase tracking-tight truncate">
                Submitted Requirements
              </h3>
              <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                {studentFullName(student)} • <span className="font-mono font-bold">{student.school_id}</span>
                {student.batch_number ? (
                  <> • <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400">Batch: {student.batch_number}</span></>
                ) : null}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            <button
              type="button"
              onClick={loadRequirements}
              disabled={isLoading}
              title="Refresh requirements"
              className="w-8 h-8 rounded-xl bg-slate-200/70 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-white flex items-center justify-center transition disabled:opacity-40"
            >
              <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              title="Close"
              className="w-8 h-8 rounded-xl bg-slate-200/70 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-white flex items-center justify-center transition"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-6 overflow-y-auto flex-1 touch-scroll">
          {errorMessage && (
            <div className="mb-4 p-3.5 rounded-2xl bg-red-500/10 border border-red-500/25 text-red-600 dark:text-red-400 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 flex-shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          {isLoading ? (
            <div className="py-14 flex flex-col items-center justify-center gap-3 text-slate-500 dark:text-slate-400">
              <RefreshCw className="w-6 h-6 animate-spin text-orange-500" />
              <p className="text-xs font-bold">Loading submitted requirements...</p>
            </div>
          ) : requirements.length === 0 ? (
            <div className="py-14 text-center">
              <div className="w-14 h-14 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-400 flex items-center justify-center mx-auto mb-3">
                <FileText className="w-7 h-7" />
              </div>
              <p className="text-sm font-extrabold text-slate-800 dark:text-slate-200">No requirements submitted yet</p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-sm mx-auto">
                Upload a photo folder with this student's name or School ID to save submitted requirement files here.
              </p>
            </div>
          ) : (
            <>
              <div className="mb-4 flex items-center justify-between gap-2 flex-wrap">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 text-[11px] font-black">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {requirements.length} requirement file(s) submitted
                </span>
                {(() => {
                  const batches = [...new Set(requirements.map((r) => r.batch_number).filter(Boolean))];
                  return batches.length > 0 ? (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border border-indigo-500/25 text-[11px] font-mono font-black">
                      Batch: {batches.join(', ')}
                    </span>
                  ) : null;
                })()}
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Click a photo to view it full size
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {requirements.map((req) => {
                  const previewable = isPreviewableImage(req);
                  return (
                    <div
                      key={req.id}
                      className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 overflow-hidden flex flex-col"
                    >
                      <div className="h-40 bg-slate-100 dark:bg-slate-800/70 flex items-center justify-center overflow-hidden">
                        {previewable ? (
                          <button
                            type="button"
                            onClick={() => setPreviewRequirement(req)}
                            title="View full size"
                            className="w-full h-full group relative"
                          >
                            <img
                              src={req.file_data}
                              alt={req.file_name}
                              className="w-full h-full object-contain bg-slate-100 dark:bg-slate-900"
                              referrerPolicy="no-referrer"
                            />
                            <span className="absolute inset-0 bg-black/0 group-hover:bg-black/30 transition flex items-center justify-center opacity-0 group-hover:opacity-100">
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-black/70 text-white text-[10px] font-bold">
                                <Eye className="w-3 h-3" />
                                View
                              </span>
                            </span>
                          </button>
                        ) : (
                          <div className="flex flex-col items-center justify-center gap-1.5 text-slate-400">
                            <FileText className="w-10 h-10" />
                            <span className="text-[10px] font-bold uppercase tracking-wider">File attached</span>
                          </div>
                        )}
                      </div>
                      <div className="p-3 space-y-1.5 flex-1 flex flex-col">
                        <div className="flex items-start justify-between gap-2">
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-orange-500/10 text-orange-700 dark:text-orange-300 border border-orange-500/25 text-[9px] font-black uppercase tracking-wider">
                            {req.requirement_type || 'Requirement'}
                          </span>
                          <span className="text-[10px] text-slate-400 flex items-center gap-1 flex-shrink-0">
                            <Calendar className="w-3 h-3" />
                            {formatDate(req.submitted_at || req.created_at)}
                          </span>
                        </div>
                        <p className="text-xs font-bold text-slate-900 dark:text-white break-words" title={req.file_name}>
                          {req.file_name}
                        </p>
                        {req.batch_number && (
                          <p className="text-[10px] font-mono font-bold text-indigo-600 dark:text-indigo-400 truncate" title={`Batch: ${req.batch_number}`}>
                            Batch: {req.batch_number}
                          </p>
                        )}
                        {req.folder_path && (
                          <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate" title={req.folder_path}>
                            Folder: {req.folder_path}
                          </p>
                        )}
                        <div className="mt-auto pt-2 flex items-center gap-1.5">
                          {previewable && (
                            <button
                              type="button"
                              onClick={() => setPreviewRequirement(req)}
                              className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg bg-blue-500/10 hover:bg-blue-500/20 text-blue-600 dark:text-blue-400 text-[11px] font-bold transition"
                            >
                              <ImageIcon className="w-3.5 h-3.5" />
                              View
                            </button>
                          )}
                          {req.file_data ? (
                            <a
                              href={req.file_data}
                              download={req.file_name}
                              target="_blank"
                              rel="noreferrer"
                              className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 text-[11px] font-bold transition"
                            >
                              <Download className="w-3.5 h-3.5" />
                              Download
                            </a>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => handleDelete(req)}
                            disabled={deletingId === req.id}
                            title="Delete requirement"
                            className="inline-flex items-center justify-center p-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 transition disabled:opacity-40"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Full-size photo preview */}
      {previewRequirement && (
        <div
          className="fixed inset-0 z-[60] bg-black/90 flex items-center justify-center p-4"
          onClick={(e) => {
            e.stopPropagation();
            setPreviewRequirement(null);
          }}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setPreviewRequirement(null);
            }}
            className="absolute top-4 right-4 w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center"
            title="Close preview"
          >
            <X className="w-5 h-5" />
          </button>
          <div className="max-w-full max-h-full flex flex-col items-center gap-3" onClick={(e) => e.stopPropagation()}>
            <img
              src={previewRequirement.file_data}
              alt={previewRequirement.file_name}
              className="max-w-[92vw] max-h-[78vh] rounded-2xl object-contain bg-white shadow-2xl"
              referrerPolicy="no-referrer"
            />
            <div className="text-center">
              <p className="text-sm font-bold text-white">{previewRequirement.file_name}</p>
              <p className="text-[11px] text-slate-300">
                {previewRequirement.requirement_type || 'Requirement'} • {formatDate(previewRequirement.submitted_at || previewRequirement.created_at)}
                {previewRequirement.batch_number ? ` • Batch: ${previewRequirement.batch_number}` : ''}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
