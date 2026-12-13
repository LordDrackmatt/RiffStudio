import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  CopyPlus,
  Download,
  FileAudio,
  FileText,
  FolderOpen,
  HardDrive,
  Save,
  Share2,
  X,
} from 'lucide-react';
import { TabProject } from '../types/music';
import {
  BrowserDirectoryHandle,
  ProjectExportFormat,
  SaveFileResult,
  pickDirectoryHandle,
} from '../utils/exporters';

interface SaveAsModalProps {
  isOpen: boolean;
  project: TabProject;
  isSignedIn: boolean;
  onClose: () => void;
  onSaveAsProject: (
    title: string,
    artist: string,
    alsoPickFolderFile: boolean,
    format: ProjectExportFormat,
    targetDirectory?: BrowserDirectoryHandle | null
  ) => Promise<SaveFileResult | void>;
  onOpenExport: () => void;
}

const SAVE_AS_FORMAT_OPTIONS: Array<{
  id: ProjectExportFormat;
  label: string;
  ext: string;
  group: string;
}> = [
  { id: 'gp5', label: 'Guitar Pro 5 (.gp5)', ext: '.gp5', group: 'Tablatura y Partitura' },
  { id: 'pdf', label: 'PDF Partitura y Tablatura (.pdf)', ext: '.pdf', group: 'Documento' },
];

export const SaveAsModal: React.FC<SaveAsModalProps> = ({
  isOpen,
  project,
  isSignedIn,
  onClose,
  onSaveAsProject,
  onOpenExport,
}) => {
  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');
  const [selectedFormat, setSelectedFormat] = useState<ProjectExportFormat>('gp5');
  const [selectedDirectory, setSelectedDirectory] = useState<BrowserDirectoryHandle | null>(null);
  const [selectedFolderName, setSelectedFolderName] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [fallbackDownload, setFallbackDownload] = useState<SaveFileResult | null>(null);

  useEffect(() => {
    if (isOpen) {
      setTitle(`${project.title} (Copia)`);
      setArtist(project.artist || '');
      const initialFmt: ProjectExportFormat =
        project.sourceFileExt === 'pdf' ? 'pdf' : 'gp5';
      setSelectedFormat(initialFmt);
      setIsSaving(false);
      setSaveNotice(null);
      setFallbackDownload(null);
    }
  }, [isOpen, project.artist, project.sourceFileExt, project.title]);

  if (!isOpen) return null;

  const cleanTitle = title.trim() || `${project.title} (Copia)`;
  const cleanArtist = artist.trim();
  const formatMeta =
    SAVE_AS_FORMAT_OPTIONS.find((f) => f.id === selectedFormat) || SAVE_AS_FORMAT_OPTIONS[0];

  const handleChooseFolder = async () => {
    const res = await pickDirectoryHandle();
    if (res.status === 'picked') {
      setSelectedDirectory(res.handle);
      setSelectedFolderName(res.handle.name);
      setSaveNotice(`Carpeta destino seleccionada: "${res.handle.name}".`);
    } else if (res.status === 'unsupported') {
      setSaveNotice(
        'Al pulsar "Guardar archivo en carpeta..." se abrirá el explorador nativo del sistema para elegir cualquier carpeta o unidad.'
      );
    }
  };

  const handleConfirm = async (alsoPickFolderFile: boolean) => {
    if (isSaving) return;
    setIsSaving(true);
    setSaveNotice(null);
    setFallbackDownload(null);
    try {
      const result = await onSaveAsProject(
        cleanTitle,
        cleanArtist,
        alsoPickFolderFile,
        selectedFormat,
        selectedDirectory
      );
      if (alsoPickFolderFile && result) {
        if (result.cancelled) {
          setSaveNotice('Copia guardada en biblioteca. Selección de carpeta cancelada.');
          return;
        }
        if (result.method === 'download' && result.downloadUrl) {
          setFallbackDownload(result);
          setSaveNotice(
            `Archivo ${result.fileName} generado. Si el visor embebido restringe el selector de carpetas, descárgalo o compártelo para ubicarlo en tu carpeta.`
          );
          return;
        }
      }
      onClose();
    } catch (err) {
      setSaveNotice(err instanceof Error ? err.message : 'No se pudo guardar el archivo.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-lg max-h-[90dvh] rounded-2xl bg-[#131722] border border-slate-800 shadow-2xl overflow-hidden flex flex-col">
        <div className="shrink-0 flex items-center justify-between px-5 py-4 border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-amber-500/15 text-amber-400">
              <CopyPlus className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-white">Guardar como...</h2>
              <p className="text-xs text-slate-400">
                Elige el formato (.gp5 o .pdf) y la carpeta de destino
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
            aria-label="Cerrar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleConfirm(false);
          }}
          className="p-5 space-y-4 overflow-y-auto"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label htmlFor="save-as-title" className="block text-xs font-medium text-slate-300">
                Nombre del proyecto / archivo
              </label>
              <input
                id="save-as-title"
                type="text"
                value={title}
                maxLength={120}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ej. Mi Riff Versión 2"
                autoFocus
                className="w-full bg-[#0B0E14] border border-slate-700 focus:border-amber-500 rounded-lg px-3.5 py-2 text-sm text-white placeholder:text-slate-500 outline-none min-h-[42px]"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="save-as-artist" className="block text-xs font-medium text-slate-300">
                Artista / Autor
              </label>
              <input
                id="save-as-artist"
                type="text"
                value={artist}
                maxLength={100}
                onChange={(e) => setArtist(e.target.value)}
                placeholder="Nombre del compositor"
                className="w-full bg-[#0B0E14] border border-slate-700 focus:border-amber-500 rounded-lg px-3.5 py-2 text-sm text-white placeholder:text-slate-500 outline-none min-h-[42px]"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="save-as-format" className="block text-xs font-medium text-slate-300 flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5 text-amber-400" />
              <span>Tipo / formato de archivo</span>
            </label>
            <select
              id="save-as-format"
              value={selectedFormat}
              onChange={(e) => setSelectedFormat(e.target.value as ProjectExportFormat)}
              className="w-full bg-[#0B0E14] border border-slate-700 focus:border-amber-500 rounded-lg px-3 py-2 text-sm text-white outline-none min-h-[42px]"
            >
              {SAVE_AS_FORMAT_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  [{opt.group}] {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="p-3 rounded-xl bg-[#0B0E14] border border-slate-800 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-medium text-slate-200">Carpeta de destino</div>
                <div className="text-[11px] text-slate-400 truncate">
                  {selectedFolderName
                    ? `Carpeta elegida: ${selectedFolderName}`
                    : 'Se preguntará la carpeta o ruta al guardar en disco'}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleChooseFolder()}
                className="shrink-0 px-3 py-1.5 min-h-[36px] rounded-lg border border-slate-700 hover:border-amber-500/60 bg-slate-900 text-xs font-medium text-amber-300 flex items-center gap-1.5"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span>{selectedFolderName ? 'Cambiar carpeta' : 'Buscar carpeta...'}</span>
              </button>
            </div>
            {selectedFolderName && (
              <div className="flex items-center justify-between text-[11px] text-emerald-300">
                <span className="flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Listo para guardar directo en &quot;{selectedFolderName}&quot;</span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedDirectory(null);
                    setSelectedFolderName(null);
                  }}
                  className="text-slate-400 hover:text-white underline"
                >
                  Quitar
                </button>
              </div>
            )}
          </div>

          <div className="pt-1 space-y-2.5">
            <button
              type="button"
              disabled={isSaving}
              onClick={() => void handleConfirm(true)}
              className="w-full flex items-center justify-center gap-2 px-4 py-2.5 min-h-[44px] rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 text-xs font-semibold transition-colors"
            >
              <FolderOpen className="w-4 h-4" />
              <span>
                {isSaving
                  ? `Generando ${formatMeta.ext}...`
                  : selectedFolderName
                  ? `Guardar ${formatMeta.ext} en "${selectedFolderName}"`
                  : `Elegir ubicación y guardar como ${formatMeta.ext}`}
              </span>
            </button>

            <button
              type="submit"
              disabled={isSaving}
              className="w-full flex items-center justify-center gap-2 px-4 py-2.5 min-h-[44px] rounded-lg border border-slate-700 hover:border-slate-500 bg-[#0D111A] disabled:opacity-50 text-slate-100 text-xs font-medium transition-colors"
            >
              <Save className="w-4 h-4 text-emerald-400" />
              <span>
                {isSaving
                  ? 'Guardando...'
                  : isSignedIn
                  ? 'Solo guardar copia en Biblioteca y Nube'
                  : 'Solo guardar copia en Biblioteca local'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenExport();
              }}
              className="w-full flex items-center justify-center gap-2 px-4 py-2 min-h-[38px] rounded-lg text-slate-400 hover:text-amber-300 hover:bg-slate-800/50 text-xs font-medium transition-colors"
            >
              <FileAudio className="w-3.5 h-3.5" />
              <span>Exportar pistas de audio por separado en carpeta...</span>
            </button>
          </div>

          {saveNotice && (
            <div className="p-3 rounded-lg bg-[#0B0E14] border border-slate-700 space-y-2 text-xs text-slate-300">
              <p>{saveNotice}</p>
              {fallbackDownload?.downloadUrl && (
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={fallbackDownload.downloadUrl}
                    download={fallbackDownload.fileName}
                    className="px-3 py-1.5 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Descargar {fallbackDownload.fileName}</span>
                  </a>
                  {typeof navigator !== 'undefined' && typeof navigator.share === 'function' && (
                    <button
                      type="button"
                      onClick={onClose}
                      className="px-3 py-1.5 rounded-md border border-slate-700 text-slate-300 flex items-center gap-1"
                    >
                      <Share2 className="w-3.5 h-3.5" />
                      <span>Listo</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="flex items-center gap-2 text-[11px] text-slate-500 pt-1 border-t border-slate-800/70">
            <HardDrive className="w-3.5 h-3.5 shrink-0" />
            <span>
              &quot;Guardar&quot; (Ctrl+S) actualiza directamente el archivo original cuando se abrió o guardó en disco.
            </span>
          </div>
        </form>
      </div>
    </div>
  );
};
