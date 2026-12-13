import React, { useState } from 'react';
import {
  Download,
  FileAudio,
  FileCode2,
  FileMusic,
  FileText,
  FolderOpen,
  FolderPlus,
  Layers,
  Share2,
  X,
} from 'lucide-react';
import { TabProject } from '../types/music';
import {
  exportToAsciiTabBlob,
  exportToEncodedAudioBlob,
  exportToGuitarProBlob,
  exportToMidiBlob,
  exportToMusicXmlBlob,
  exportToPdfBlob,
  exportToProjectJsonBlob,
  exportToWavBlob,
  saveBlobWithFolderPicker,
  saveStemsIntoCreatedFolder,
} from '../utils/exporters';

interface ExportModalProps {
  isOpen: boolean;
  project: TabProject;
  onClose: () => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({ isOpen, project, onClose }) => {
  const [audioMode, setAudioMode] = useState<'mix' | 'stems'>('mix');
  const [busyFormat, setBusyFormat] = useState<string | null>(null);
  const [progressText, setProgressText] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<boolean>(false);
  const [readyFile, setReadyFile] = useState<{
    blob: Blob;
    downloadUrl?: string;
    fileName: string;
  } | null>(null);

  if (!isOpen) return null;

  const safeSlug =
    (project.title || 'luthier_proyecto')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '') || 'luthier_proyecto';

  const sanitizePart = (text: string, fallback: string) =>
    text
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '') || fallback;

  const deliverFile = async (
    blob: Blob,
    fileName: string,
    description: string,
    mimeType: string,
    extensions: string[],
    successLabel: string
  ) => {
    const res = await saveBlobWithFolderPicker(blob, fileName, description, mimeType, extensions);
    if (res.cancelled) {
      setStatusError(false);
      setStatusMessage('Selección de carpeta cancelada.');
      return;
    }
    if (res.method === 'picker') {
      setReadyFile(null);
      setStatusError(false);
      setStatusMessage(`${successLabel} guardado en la carpeta elegida (${res.fileName}).`);
    } else {
      setReadyFile({ blob, downloadUrl: res.downloadUrl, fileName: res.fileName });
      setStatusError(false);
      setStatusMessage(`${successLabel} listo. Si no inició la descarga automática, usa el enlace inferior.`);
    }
  };

  const exportSeparateStems = async (audioType: 'wav16' | 'wav24' | 'webm' | 'ogg') => {
    const total = project.tracks.length;
    const stemFiles: { fileName: string; blob: Blob }[] = [];

    for (let i = 0; i < total; i++) {
      const trk = project.tracks[i];
      const trackSlug = sanitizePart(trk.name, `pista_${i + 1}`);
      const numPrefix = String(i + 1).padStart(2, '0');
      setProgressText(`Renderizando pista ${i + 1}/${total}: ${trk.name}...`);

      if (audioType === 'wav16' || audioType === 'wav24') {
        const bitDepth = audioType === 'wav24' ? 24 : 16;
        const blob = await exportToWavBlob(project, bitDepth, { soloTrackIndex: i });
        stemFiles.push({
          fileName: `${numPrefix}_${trackSlug}_${bitDepth}bit.wav`,
          blob,
        });
      } else {
        const mime =
          audioType === 'ogg' ? 'audio/ogg;codecs=opus' : 'audio/webm;codecs=opus';
        const { blob, ext } = await exportToEncodedAudioBlob(project, mime, {
          soloTrackIndex: i,
        });
        stemFiles.push({
          fileName: `${numPrefix}_${trackSlug}.${ext}`,
          blob,
        });
      }
    }

    const folderName = `${safeSlug}_pistas_${audioType}`;
    setProgressText(`Creando carpeta "${folderName}"...`);
    const res = await saveStemsIntoCreatedFolder(folderName, stemFiles);

    if (res.cancelled) {
      setStatusError(false);
      setStatusMessage('Creación de carpeta cancelada.');
      return;
    }

    if (res.method === 'folder') {
      setReadyFile(null);
      setStatusError(false);
      setStatusMessage(
        `Carpeta "${res.folderName}" creada con ${res.count} archivos de pistas separadas.`
      );
    } else if (res.zipBlob && res.fileName) {
      setReadyFile({
        blob: res.zipBlob,
        downloadUrl: res.downloadUrl,
        fileName: res.fileName,
      });
      setStatusError(false);
      setStatusMessage(
        `Carpeta comprimida "${res.fileName}" creada con ${res.count} pistas separadas listas para descargar.`
      );
    }
  };

  const handleExport = async (type: string) => {
    if (busyFormat) return;
    setBusyFormat(type);
    setProgressText(null);
    setStatusMessage(null);
    setStatusError(false);
    setReadyFile(null);
    try {
      if (
        audioMode === 'stems' &&
        (type === 'wav16' || type === 'wav24' || type === 'webm' || type === 'ogg')
      ) {
        await exportSeparateStems(type);
        return;
      }

      if (type === 'gp') {
        await deliverFile(
          exportToGuitarProBlob(project),
          `${safeSlug}.gp`,
          'Archivo Guitar Pro',
          'application/octet-stream',
          ['.gp'],
          'Guitar Pro (.gp)'
        );
      } else if (type === 'midi') {
        await deliverFile(
          exportToMidiBlob(project),
          `${safeSlug}.mid`,
          'Archivo MIDI Estándar',
          'audio/midi',
          ['.mid', '.midi'],
          'MIDI multicanal'
        );
      } else if (type === 'wav16') {
        const blob = await exportToWavBlob(project, 16);
        await deliverFile(
          blob,
          `${safeSlug}_16bit.wav`,
          'Audio WAV Estéreo 16-bit',
          'audio/wav',
          ['.wav'],
          'WAV PCM 16-bit'
        );
      } else if (type === 'wav24') {
        const blob = await exportToWavBlob(project, 24);
        await deliverFile(
          blob,
          `${safeSlug}_24bit.wav`,
          'Audio WAV Master 24-bit',
          'audio/wav',
          ['.wav'],
          'WAV Master 24-bit'
        );
      } else if (type === 'webm') {
        const { blob, ext } = await exportToEncodedAudioBlob(project, 'audio/webm;codecs=opus');
        await deliverFile(
          blob,
          `${safeSlug}.${ext}`,
          'Audio Comprimido Opus',
          blob.type || 'audio/webm',
          [`.${ext}`],
          `Audio (.${ext})`
        );
      } else if (type === 'ogg') {
        const { blob, ext } = await exportToEncodedAudioBlob(project, 'audio/ogg;codecs=opus');
        await deliverFile(
          blob,
          `${safeSlug}.${ext}`,
          'Audio Ogg Opus',
          blob.type || 'audio/ogg',
          [`.${ext}`],
          `Audio (.${ext})`
        );
      } else if (type === 'musicxml') {
        await deliverFile(
          exportToMusicXmlBlob(project),
          `${safeSlug}.musicxml`,
          'Partitura MusicXML 3.1',
          'application/vnd.recordare.musicxml+xml',
          ['.musicxml', '.xml'],
          'MusicXML 3.1'
        );
      } else if (type === 'ascii') {
        await deliverFile(
          exportToAsciiTabBlob(project),
          `${safeSlug}_tab.txt`,
          'Tablatura ASCII',
          'text/plain',
          ['.txt'],
          'Tablatura ASCII'
        );
      } else if (type === 'pdf') {
        await deliverFile(
          exportToPdfBlob(project),
          `${safeSlug}.pdf`,
          'Documento PDF Partitura y Tablatura',
          'application/pdf',
          ['.pdf'],
          'Partitura y Tablatura PDF'
        );
      } else if (type === 'json') {
        await deliverFile(
          exportToProjectJsonBlob(project),
          `${safeSlug}.luthier.json`,
          'Proyecto RiffStudio',
          'application/json',
          ['.json'],
          'Respaldo .luthier.json'
        );
      }
    } catch (err) {
      setStatusError(true);
      setStatusMessage(err instanceof Error ? err.message : 'Error al exportar el archivo.');
    } finally {
      setBusyFormat(null);
      setProgressText(null);
    }
  };

  const handleShareReadyFile = async () => {
    if (!readyFile) return;
    try {
      const file = new File([readyFile.blob], readyFile.fileName, {
        type: readyFile.blob.type || 'application/octet-stream',
      });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: readyFile.fileName,
        });
      }
    } catch {
      // User cancelled share
    }
  };

  const canShareFiles =
    typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof navigator.canShare === 'function';

  const options = [
    {
      id: 'gp',
      title: 'Guitar Pro (.gp)',
      desc: 'Formato binario nativo compatible con Guitar Pro 7/8 y RiffStudio.',
      icon: FileMusic,
      isAudio: false,
    },
    {
      id: 'wav16',
      title: 'WAV Estéreo 16-bit (.wav)',
      desc: 'Audio sin pérdida renderizado con el motor DSP, sonidos IA y reverb.',
      icon: FileAudio,
      isAudio: true,
    },
    {
      id: 'wav24',
      title: 'WAV Master 24-bit (.wav)',
      desc: 'Máxima resolución de audio PCM lista para DAW o masterización.',
      icon: FileAudio,
      isAudio: true,
    },
    {
      id: 'midi',
      title: 'MIDI Multicanal (.mid)',
      desc: 'Formato estándar 1 con cambios de tempo, compás, canales, batería GM y bends.',
      icon: FileMusic,
      isAudio: false,
    },
    {
      id: 'webm',
      title: 'Audio Opus WebM (.webm)',
      desc: 'Audio comprimido ligero de alta calidad para compartir rápido.',
      icon: FileAudio,
      isAudio: true,
    },
    {
      id: 'ogg',
      title: 'Audio Ogg / Opus (.ogg / .webm)',
      desc: 'Formato comprimido compatible con reproductores modernos.',
      icon: FileAudio,
      isAudio: true,
    },
    {
      id: 'musicxml',
      title: 'MusicXML 3.1 (.musicxml)',
      desc: 'Compatible con Guitar Pro 7/8, MuseScore, Finale y Sibelius.',
      icon: FileCode2,
      isAudio: false,
    },
    {
      id: 'ascii',
      title: 'Tablatura ASCII (.txt)',
      desc: 'Texto plano legible en cualquier editor o dispositivo.',
      icon: FileText,
      isAudio: false,
    },
    {
      id: 'pdf',
      title: 'PDF Partitura y Tablatura (.pdf)',
      desc: 'Documento imprimible multipágina con pentagrama, tablatura, acordes y dinámicas.',
      icon: FileText,
      isAudio: false,
    },
    {
      id: 'json',
      title: 'Proyecto RiffStudio (.luthier.json)',
      desc: 'Respaldo integral con pistas, afinaciones y configuración de tono IA.',
      icon: Download,
      isAudio: false,
    },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-2xl rounded-2xl bg-[#131722] border border-slate-800 shadow-2xl overflow-hidden max-h-[90dvh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800 shrink-0">
          <div>
            <h2 className="text-base font-semibold text-white">Exportar Audio y Partituras</h2>
            <p className="text-xs text-slate-400">
              {project.title} · {project.tracks.length} pistas · {project.bpm} BPM
            </p>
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

        {/* Audio Export Mode Selector: Full Mix vs Separate Track Folder */}
        <div className="px-6 pt-4 pb-2 border-b border-slate-800/70 bg-[#0F131D] space-y-2 shrink-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
              <FolderPlus className="w-4 h-4 text-amber-400" />
              Modo de exportación de audio:
            </span>
            {audioMode === 'stems' && (
              <span className="font-mono text-[11px] text-emerald-300">
                Carpeta con {project.tracks.length} pistas separadas
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={Boolean(busyFormat)}
              onClick={() => setAudioMode('mix')}
              className={`min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center justify-center gap-2 transition-colors ${
                audioMode === 'mix'
                  ? 'bg-amber-500/20 border-amber-500 text-amber-200'
                  : 'bg-[#0B0E14] border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              <FileAudio className="w-3.5 h-3.5" />
              <span>Mezcla completa (1 archivo)</span>
            </button>
            <button
              type="button"
              disabled={Boolean(busyFormat)}
              onClick={() => setAudioMode('stems')}
              className={`min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center justify-center gap-2 transition-colors ${
                audioMode === 'stems'
                  ? 'bg-emerald-500/20 border-emerald-500 text-emerald-200'
                  : 'bg-[#0B0E14] border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Pistas separadas en carpeta</span>
            </button>
          </div>
        </div>

        <div className="p-6 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-3">
          {options.map((opt) => {
            const Icon = opt.icon;
            const isWorking = busyFormat === opt.id;
            const stemBadge = audioMode === 'stems' && opt.isAudio;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={Boolean(busyFormat)}
                onClick={() => void handleExport(opt.id)}
                className={`flex items-start gap-3 p-4 rounded-xl bg-[#0D111A] border text-left transition-colors disabled:opacity-60 ${
                  stemBadge
                    ? 'border-emerald-500/40 hover:border-emerald-400'
                    : 'border-slate-800 hover:border-amber-500/60'
                }`}
              >
                <div
                  className={`p-2 rounded-lg bg-slate-800/80 shrink-0 ${
                    stemBadge ? 'text-emerald-400' : 'text-amber-400'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-white truncate">
                    {isWorking
                      ? progressText || 'Generando archivo...'
                      : opt.title}
                  </div>
                  <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                    {stemBadge
                      ? `Crea la carpeta "${safeSlug}_pistas_${opt.id}" con ${project.tracks.length} archivos independientes.`
                      : opt.desc}
                  </p>
                </div>
              </button>
            );
          })}
        </div>

        {(statusMessage || readyFile) && (
          <div
            className={`px-6 py-3 border-t border-slate-800 bg-[#0B0E14] text-xs flex flex-wrap items-center justify-between gap-2 ${
              statusError ? 'text-rose-300' : 'text-emerald-400'
            }`}
          >
            <span className="flex items-center gap-1.5">
              <FolderOpen className="w-3.5 h-3.5 shrink-0" />
              <span>{statusMessage}</span>
            </span>

            {readyFile?.downloadUrl && (
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={readyFile.downloadUrl}
                  download={readyFile.fileName}
                  className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Descargar {readyFile.fileName}</span>
                </a>
                {canShareFiles && (
                  <button
                    type="button"
                    onClick={() => void handleShareReadyFile()}
                    className="px-3 py-1.5 rounded-lg border border-slate-700 hover:border-slate-500 text-slate-200 font-medium flex items-center gap-1.5"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    <span>Guardar en carpeta / Compartir</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

