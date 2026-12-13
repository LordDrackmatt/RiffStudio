import React, { useRef, useState } from 'react';
import { Cloud, Copy, CopyPlus, FolderPlus, HardDrive, Save, Trash2, Upload } from 'lucide-react';
import { TabProject } from '../types/music';
import { importProjectFile } from '../utils/exporters';

interface ProjectLibraryDrawerProps {
  projects: TabProject[];
  activeProjectId: string;
  isSignedIn: boolean;
  isOnline: boolean;
  onSelectProject: (projectId: string) => void;
  onCreateNewProject: () => void;
  onSaveCurrentProject: () => void;
  onOpenSaveAs: () => void;
  onDuplicateProject: (project: TabProject) => void;
  onDeleteProject: (projectId: string) => void;
  onImportProject: (project: TabProject) => void;
  onSignIn: () => void;
  onSyncNow: () => void;
}

export const ProjectLibraryDrawer: React.FC<ProjectLibraryDrawerProps> = ({
  projects,
  activeProjectId,
  isSignedIn,
  isOnline,
  onSelectProject,
  onCreateNewProject,
  onSaveCurrentProject,
  onOpenSaveAs,
  onDuplicateProject,
  onDeleteProject,
  onImportProject,
  onSignIn,
  onSyncNow,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [importError, setImportError] = useState<string | null>(null);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportError(null);
    try {
      const imported = await importProjectFile(file, 'local');
      onImportProject(imported);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Error importando el archivo.');
    } finally {
      e.target.value = '';
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-[#0D111A] p-4 sm:p-6 space-y-6">
      {/* Cloud Sync & Offline Status Summary */}
      <section className="rounded-xl bg-[#121723] border border-slate-800 p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            {isSignedIn ? (
              <Cloud className="w-4 h-4 text-emerald-400" />
            ) : (
              <HardDrive className="w-4 h-4 text-amber-400" />
            )}
            <h2 className="text-base font-semibold text-white">
              {isSignedIn ? 'Sincronización en la Nube Activa' : 'Almacenamiento Local Offline'}
            </h2>
          </div>
          <p className="text-xs text-slate-400">
            {isSignedIn
              ? isOnline
                ? 'Tus tablaturas se sincronizan automáticamente en Firestore entre todos tus dispositivos.'
                : 'Sin conexión: los cambios se guardan en caché local persistente y se subirán al reconectar.'
              : 'Trabaja sin conexión con guardado instantáneo. Inicia sesión con Google para sincronizar en la nube.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {isSignedIn ? (
            <button
              type="button"
              onClick={onSyncNow}
              className="px-4 py-2.5 min-h-[42px] rounded-lg border border-slate-700 hover:border-slate-500 text-xs font-medium text-slate-100 whitespace-nowrap"
            >
              Forzar sincronización
            </button>
          ) : (
            <button
              type="button"
              onClick={onSignIn}
              className="px-4 py-2.5 min-h-[42px] rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold whitespace-nowrap"
            >
              Conectar Google Cloud
            </button>
          )}
        </div>
      </section>

      {/* Actions Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-slate-200">
          Proyectos ({projects.length})
        </h3>
        <div className="flex flex-wrap items-center gap-2.5">
          <input
            ref={fileInputRef}
            type="file"
            accept=".gp,.gp3,.gp4,.gp5,.gpx,.musicxml,.xml,.mid,.midi,.json,*/*"
            onChange={(e) => void handleFileChange(e)}
            className="hidden"
          />
          <button
            type="button"
            onClick={onSaveCurrentProject}
            className="flex items-center gap-1.5 px-3.5 py-2.5 min-h-[44px] rounded-lg border border-emerald-500/50 bg-emerald-500/15 hover:bg-emerald-500/25 text-xs font-semibold text-emerald-300 whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            Guardar
          </button>
          <button
            type="button"
            onClick={onOpenSaveAs}
            className="flex items-center gap-1.5 px-3.5 py-2.5 min-h-[44px] rounded-lg border border-slate-700 hover:border-slate-500 text-xs font-medium text-slate-200 whitespace-nowrap"
          >
            <CopyPlus className="w-3.5 h-3.5" />
            Guardar como
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-1.5 px-3.5 py-2.5 min-h-[44px] rounded-lg border border-slate-700 hover:border-slate-500 text-xs font-medium text-slate-200 whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            Abrir Guitar Pro / MIDI
          </button>
          <button
            type="button"
            onClick={onCreateNewProject}
            className="flex items-center gap-1.5 px-4 py-2.5 min-h-[44px] rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold whitespace-nowrap"
          >
            <FolderPlus className="w-3.5 h-3.5" />
            Nueva tablatura
          </button>
        </div>
      </div>

      {importError && (
        <p className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
          {importError}
        </p>
      )}

      {/* Projects Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
        {projects.map((proj) => {
          const isCurrent = proj.id === activeProjectId;
          return (
            <div
              key={proj.id}
              onClick={() => onSelectProject(proj.id)}
              className={`rounded-xl border p-4 cursor-pointer transition-colors flex flex-col justify-between gap-4 ${
                isCurrent
                  ? 'bg-[#161C2B] border-amber-500/70'
                  : 'bg-[#121723] border-slate-800 hover:border-slate-700'
              }`}
            >
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-sm font-semibold text-white truncate">{proj.title}</h4>
                  <span className="font-mono text-[11px] text-slate-400 shrink-0">
                    {proj.bpm} BPM
                  </span>
                </div>
                <p className="text-xs text-slate-400 truncate">
                  {proj.artist || 'Sin autor'} · {proj.tracks.length} pistas · {proj.keySignature} ·{' '}
                  {proj.timeSignature.numerator}/{proj.timeSignature.denominator}
                </p>
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-slate-800/80 text-[11px] text-slate-400">
                <span>
                  {proj.syncStatus === 'synced'
                    ? 'Sincronizado'
                    : proj.syncStatus === 'pending'
                    ? 'Pendiente de subir'
                    : 'Local offline'}
                </span>
                <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    onClick={() => onDuplicateProject(proj)}
                    className="p-2 min-w-[36px] min-h-[36px] rounded-md hover:bg-slate-800 text-slate-400 hover:text-slate-100"
                    title="Duplicar proyecto"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                  {projects.length > 1 && (
                    <button
                      type="button"
                      onClick={() => onDeleteProject(proj.id)}
                      className="p-2 min-w-[36px] min-h-[36px] rounded-md hover:bg-rose-500/20 text-slate-400 hover:text-rose-300"
                      title="Eliminar proyecto"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
