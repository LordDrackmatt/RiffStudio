import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  Cloud,
  CloudOff,
  CopyPlus,
  Download,
  FilePlus2,
  FileText,
  FolderOpen,
  Guitar,
  Keyboard,
  Layers,
  LogIn,
  LogOut,
  Music2,
  Pause,
  Play,
  Plus,
  Redo2,
  Repeat,
  Save,
  SkipBack,
  Sliders,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  Volume2,
  X,
  ZoomIn,
} from 'lucide-react';
import { User, onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import { audioEngine } from './audio/AudioEngine';
import {
  BUILTIN_SOUND_BANKS,
  SoundBankRecord,
  deleteCustomSoundBank,
  importSoundBankFiles,
  loadAllSoundBanks,
} from './audio/soundBanks';
import { AiTrackModal, AiTrackProgress } from './components/AiTrackModal';
import { BufferedNumberInput } from './components/BufferedNumberInput';
import { ExportModal } from './components/ExportModal';
import { FretboardView } from './components/FretboardView';
import {
  ALL_NOTE_DURATIONS,
  ALL_TUPLET_OPTIONS,
  DYNAMIC_CHANGE_OPTIONS,
  DYNAMIC_MARK_OPTIONS,
  DURATION_NAMES_ES,
  MetronomeSvgIcon,
  NoteFigureIcon,
  RestFigureIcon,
  TEMPO_MARKING_OPTIONS,
  TupletFigureIcon,
} from './components/NotationIcons';
import { ProjectLibraryDrawer } from './components/ProjectLibraryDrawer';
import { PWAInstallButton } from './components/PWAInstallButton';
import { SaveAsModal } from './components/SaveAsModal';
import { InspectorTab, ScoreInspector, TempoScope, TimeSigScope } from './components/ScoreInspector';
import { TabCanvas } from './components/TabCanvas';
import { TrackMixerPanel } from './components/TrackMixerPanel';
import {
  CHORD_LIBRARY,
  DEFAULT_TONES,
  DRUM_TUNING,
  INSTRUMENT_LABELS,
  TUNING_PRESETS,
  createDemoProjects,
  createEmptyMeasure,
} from './data/presets';
import { auth, googleProvider } from './firebase';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import {
  deleteCloudProject,
  ensureUserProfile,
  loadLocalProjects,
  saveCloudProject,
  saveLocalProjects,
  subscribeUserCloudProjects,
} from './services/storageService';
import {
  AiCustomSynthProfile,
  AiToneMode,
  CursorPosition,
  CustomSynthEngine,
  DisplayNotationMode,
  DspToneConfig,
  DynamicChange,
  DynamicMark,
  InstrumentType,
  NoteDuration,
  PlaybackHead,
  SaturationCharacter,
  TabBeat,
  TabMeasure,
  TabNote,
  TabProject,
  TabTrack,
  TempoMarking,
  TimeSignature,
  TupletSpec,
  beatDurationToQuarterBeats,
  consolidateRestsInMeasure,
  createId,
  equalizeProjectTrackVolumes,
  getEffectiveTuplet,
  normalizeMeasureBeatsToTimeSig,
} from './types/music';
import {
  BrowserDirectoryHandle,
  BrowserFileHandle,
  ProjectExportFormat,
  SaveFileResult,
  formatExtensionToSaveFormat,
  importProjectFile,
  openProjectFileWithNativePicker,
  saveBlobWithFolderPicker,
  serializeProjectToFormat,
  writeBlobToFileHandle,
} from './utils/exporters';
import { buildTrackContextForAi } from './utils/scoreAnalysis';
import { composeLocalAiTrack, designLocalAiTone, humanizeLocalTrack } from './utils/localAiEngine';

type WorkspaceView = 'editor' | 'fretboard' | 'mixer' | 'library';
type ToolbarMenu = 'notation' | 'divisions' | 'dynamics' | 'techniques' | 'chords' | 'measure';

const DISPLAY_MODE_STORAGE_KEY = 'luthier_pro_display_mode_v1';

async function safeFetchJson<T>(url: string, init: RequestInit, timeoutMs = 42000): Promise<T> {
  const apiBase = ((import.meta as unknown as { env?: { VITE_API_BASE_URL?: string } }).env?.VITE_API_BASE_URL || '').replace(/\/+$/, '');
  const resolvedUrl = url.startsWith('/') && apiBase ? `${apiBase}${url}` : url;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(resolvedUrl, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('La petición a la IA tardó demasiado tiempo. Inténtalo de nuevo.');
    }
    throw new Error('No se pudo conectar con el servidor local.');
  } finally {
    window.clearTimeout(timer);
  }

  const rawText = await res.text();
  const trimmed = rawText.trim();
  if (trimmed.startsWith('<!') || trimmed.toLowerCase().startsWith('<html')) {
    throw new Error(
      `El servidor devolvió una respuesta HTML inesperada (HTTP ${res.status}). Reintenta en unos segundos.`
    );
  }
  let parsed: (T & { error?: string }) | null = null;
  try {
    parsed = trimmed ? (JSON.parse(trimmed) as T & { error?: string }) : null;
  } catch {
    throw new Error(
      res.ok
        ? 'La respuesta del servidor no tuvo formato JSON válido.'
        : `Error del servidor (HTTP ${res.status}).`
    );
  }
  if (!res.ok) {
    throw new Error(parsed?.error || `Error del servidor (HTTP ${res.status}).`);
  }
  if (!parsed) {
    throw new Error('Respuesta vacía del servidor.');
  }
  return parsed;
}

function shouldUseLocalAiFallback(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /html inesperada|conectar con el servidor|failed to fetch|networkerror|tard[oó] demasiado|formato json|error del servidor \(http (404|500|502|503|504)\)|gemini_api_key|api key|no est[aá] configurad/i.test(
    msg
  );
}

function resolveMutuallyExclusiveTechniques(note: TabNote, changedKey?: string): void {
  if (changedKey === 'hammerOn' && note.hammerOn) note.pullOff = false;
  else if (changedKey === 'pullOff' && note.pullOff) note.hammerOn = false;
  else if (note.hammerOn && note.pullOff) note.pullOff = false;

  if (changedKey === 'vibrato' && note.vibrato) note.wideVibrato = false;
  else if (changedKey === 'wideVibrato' && note.wideVibrato) note.vibrato = false;
  else if (note.vibrato && note.wideVibrato) note.vibrato = false;

  if (changedKey === 'accent' && note.accent) note.heavyAccent = false;
  else if (changedKey === 'heavyAccent' && note.heavyAccent) note.accent = false;
  else if (note.accent && note.heavyAccent) note.accent = false;

  if (changedKey === 'harmonic' && note.harmonic) note.pinchHarmonic = false;
  else if (changedKey === 'pinchHarmonic' && note.pinchHarmonic) note.harmonic = false;
  else if (note.harmonic && note.pinchHarmonic) note.harmonic = false;

  if (changedKey === 'staccato' && note.staccato) note.letRing = false;
  else if (changedKey === 'letRing' && note.letRing) note.staccato = false;
  else if (note.staccato && note.letRing) note.letRing = false;
}

const TRACK_COLORS = ['#F59E0B', '#10B981', '#38BDF8', '#A78BFA', '#F43F5E', '#EC4899'];
const DURATION_OPTIONS: { value: NoteDuration; label: string }[] = ALL_NOTE_DURATIONS.map((value) => ({
  value,
  label: DURATION_NAMES_ES[value],
}));

const QUICK_TIME_SIGNATURES: TimeSignature[] = [
  { numerator: 4, denominator: 4 },
  { numerator: 3, denominator: 4 },
  { numerator: 6, denominator: 8 },
  { numerator: 2, denominator: 4 },
  { numerator: 5, denominator: 4 },
  { numerator: 7, denominator: 8 },
  { numerator: 12, denominator: 8 },
];

export default function App() {
  const isOnline = useOnlineStatus();

  const [projects, setProjects] = useState<TabProject[]>(() => loadLocalProjects());
  const [activeProjectId, setActiveProjectId] = useState<string>(() => loadLocalProjects()[0]?.id || '');
  const [view, setView] = useState<WorkspaceView>('editor');
  const [showFretboardDock, setShowFretboardDock] = useState(true);
  const [zoom, setZoom] = useState(100);

  const [user, setUser] = useState<User | null>(null);
  const [cloudStatusText, setCloudStatusText] = useState<string>('Guardado local offline');

  const [cursor, setCursor] = useState<CursorPosition>({
    trackIndex: 0,
    measureIndex: 0,
    beatIndex: 0,
    stringIndex: 0,
  });

  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackHead, setPlaybackHead] = useState<PlaybackHead | null>(null);
  const [activePlaybackNotes, setActivePlaybackNotes] = useState<{ trackIndex: number; note: TabNote }[]>([]);
  const [loopEnabled, setLoopEnabled] = useState(false);
  const [metronomeEnabled, setMetronomeEnabled] = useState(false);
  const peakBarRef = useRef<HTMLDivElement>(null);

  const [isExportOpen, setIsExportOpen] = useState(false);
  const [isSaveAsOpen, setIsSaveAsOpen] = useState(false);
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [isSavingProject, setIsSavingProject] = useState(false);
  const [isAiTrackOpen, setIsAiTrackOpen] = useState(false);
  const [openToolbarMenu, setOpenToolbarMenu] = useState<ToolbarMenu | null>(null);
  const [quickTsScope, setQuickTsScope] = useState<TimeSigScope>('single');
  const [quickTsCount, setQuickTsCount] = useState<number>(4);
  const [tempoScope, setTempoScope] = useState<TempoScope>('until_next');
  const [tempoPopoverOpen, setTempoPopoverOpen] = useState(false);
  const [bpmDraft, setBpmDraft] = useState<string>('120');
  const [stopSoundMeasureTarget, setStopSoundMeasureTarget] = useState<number | null>(null);
  const [stopSoundAllTracksScope, setStopSoundAllTracksScope] = useState<boolean>(true);
  const [importStatus, setImportStatus] = useState<{ type: 'error' | 'success'; text: string } | null>(null);
  const [showMobileKeypad, setShowMobileKeypad] = useState(false);
  const [mobileAddTen, setMobileAddTen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('note');
  const [copiedMeasure, setCopiedMeasure] = useState<TabMeasure | null>(null);
  const [scrollToStartToken, setScrollToStartToken] = useState(0);
  const [displayMode, setDisplayMode] = useState<DisplayNotationMode>(() => {
    try {
      const saved = localStorage.getItem(DISPLAY_MODE_STORAGE_KEY);
      if (saved === 'tab' || saved === 'score' || saved === 'both') return saved;
    } catch {
      // Ignore storage access errors
    }
    return 'tab';
  });
  const [soundBanks, setSoundBanks] = useState<SoundBankRecord[]>(BUILTIN_SOUND_BANKS);

  const projectsRef = useRef<TabProject[]>(projects);
  projectsRef.current = projects;

  const historyByProjectRef = useRef<Record<string, { undo: TabProject[]; redo: TabProject[] }>>({});
  const [historyCounts, setHistoryCounts] = useState<{ undo: number; redo: number }>({
    undo: 0,
    redo: 0,
  });
  const dirtyCloudIdsRef = useRef<Set<string>>(new Set());
  const fileHandlesRef = useRef<
    Map<string, { handle: BrowserFileHandle; format: ProjectExportFormat; fileName: string }>
  >(new Map());

  const digitBufferRef = useRef<{ digits: string; time: number }>({ digits: '', time: 0 });
  const cloudSyncTimerRef = useRef<number | null>(null);
  const openFileInputRef = useRef<HTMLInputElement>(null);
  const importBannerTimerRef = useRef<number | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const tempoPopoverRef = useRef<HTMLDivElement>(null);
  const fileMenuRef = useRef<HTMLDivElement>(null);
  const fretboardVisibleRef = useRef<boolean>(true);

  useEffect(() => {
    fretboardVisibleRef.current = view === 'fretboard' || (view === 'editor' && showFretboardDock);
  }, [view, showFretboardDock]);

  useEffect(() => {
    if (!openToolbarMenu && !tempoPopoverOpen && !fileMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (openToolbarMenu && toolbarRef.current && !toolbarRef.current.contains(target)) {
        setOpenToolbarMenu(null);
      }
      if (tempoPopoverOpen && tempoPopoverRef.current && !tempoPopoverRef.current.contains(target)) {
        setTempoPopoverOpen(false);
      }
      if (fileMenuOpen && fileMenuRef.current && !fileMenuRef.current.contains(target)) {
        setFileMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenToolbarMenu(null);
        setTempoPopoverOpen(false);
        setFileMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [openToolbarMenu, tempoPopoverOpen, fileMenuOpen]);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) || projects[0],
    [projects, activeProjectId]
  );

  useEffect(() => {
    try {
      localStorage.setItem(DISPLAY_MODE_STORAGE_KEY, displayMode);
    } catch {
      // Ignore storage access errors
    }
  }, [displayMode]);

  useEffect(() => {
    const pid = activeProject?.id;
    if (!pid) {
      setHistoryCounts({ undo: 0, redo: 0 });
      return;
    }
    const bucket = historyByProjectRef.current[pid];
    setHistoryCounts({
      undo: bucket?.undo.length ?? 0,
      redo: bucket?.redo.length ?? 0,
    });
  }, [activeProject?.id]);

  const activeTrack = useMemo(
    () => activeProject?.tracks[cursor.trackIndex] || activeProject?.tracks[0],
    [activeProject, cursor.trackIndex]
  );

  const effectiveCursorTempo = useMemo(() => {
    if (!activeProject) return 120;
    let active = activeProject.bpm || 120;
    const maxIdx = Math.min(cursor.measureIndex, (activeProject.tracks[0]?.measures.length ?? 1) - 1);
    for (let i = 0; i <= maxIdx; i++) {
      let barTempo: number | undefined;
      for (const t of activeProject.tracks) {
        const mt = t.measures[i]?.tempo;
        if (mt && mt > 0) {
          barTempo = mt;
          break;
        }
      }
      if (barTempo) active = barTempo;
    }
    return active;
  }, [activeProject, cursor.measureIndex]);

  useEffect(() => {
    setBpmDraft(String(effectiveCursorTempo));
  }, [effectiveCursorTempo, cursor.measureIndex]);

  // Sync Web Audio Engine callbacks & mixer parameters
  useEffect(() => {
    audioEngine.setCallbacks(
      (head, notes) => {
        setPlaybackHead(head);
        if (fretboardVisibleRef.current) {
          setActivePlaybackNotes(notes);
        }
      },
      (playing) => {
        setIsPlaying(playing);
        if (!playing) {
          setPlaybackHead(null);
          setActivePlaybackNotes([]);
        }
      }
    );
  }, []);

  useEffect(() => {
    let active = true;
    void loadAllSoundBanks().then((banks) => {
      if (!active) return;
      setSoundBanks(banks);
      audioEngine.registerSoundBanks(banks);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    audioEngine.registerSoundBanks(soundBanks);
  }, [soundBanks]);

  useEffect(() => {
    if (activeProject) {
      audioEngine.syncTrackMixers(activeProject);
    }
  }, [activeProject]);

  useEffect(() => {
    audioEngine.setLoop(loopEnabled, loopEnabled ? cursor.measureIndex : null);
  }, [loopEnabled, cursor.measureIndex]);

  useEffect(() => {
    audioEngine.setMetronome(metronomeEnabled);
  }, [metronomeEnabled]);

  useEffect(() => {
    if (!isPlaying) {
      if (peakBarRef.current) peakBarRef.current.style.width = '0%';
      return;
    }
    const id = window.setInterval(() => {
      if (peakBarRef.current) {
        peakBarRef.current.style.width = `${Math.round(audioEngine.getPeakLevel() * 100)}%`;
      }
    }, 80);
    return () => clearInterval(id);
  }, [isPlaying]);

  // Persist locally on every change & schedule Cloud Sync if signed in
  useEffect(() => {
    saveLocalProjects(projects);
  }, [projects]);

  useEffect(() => {
    if (!user || !activeProject) return;
    if (cloudSyncTimerRef.current) clearTimeout(cloudSyncTimerRef.current);
    const projectSnapshot = activeProject;
    cloudSyncTimerRef.current = window.setTimeout(() => {
      void saveCloudProject(user, projectSnapshot)
        .then(() => {
          dirtyCloudIdsRef.current.delete(projectSnapshot.id);
          setCloudStatusText(isOnline ? 'Sincronizado en la nube' : 'En cola offline para subir');
        })
        .catch((err) => {
          console.error('Error sincronizando proyecto:', err);
          setCloudStatusText('Error al sincronizar en la nube');
        });
    }, 1100);
    return () => {
      if (cloudSyncTimerRef.current) clearTimeout(cloudSyncTimerRef.current);
    };
  }, [activeProject, user, isOnline]);

  // Firebase Auth & Firestore Subscription
  useEffect(() => {
    let unsubCloud: (() => void) | null = null;
    const unsubAuth = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      if (unsubCloud) {
        unsubCloud();
        unsubCloud = null;
      }
      if (nextUser) {
        try {
          await ensureUserProfile(nextUser);
          unsubCloud = subscribeUserCloudProjects(
            nextUser,
            (cloudProjects) => {
              if (cloudProjects.length > 0) {
                setProjects((prevLocal) => {
                  const map = new Map<string, TabProject>();
                  prevLocal.forEach((p) => map.set(p.id, p));
                  cloudProjects.forEach((cp) => {
                    const existing = map.get(cp.id);
                    const isDirty = dirtyCloudIdsRef.current.has(cp.id);
                    if (!existing) {
                      map.set(cp.id, cp);
                    } else if (!isDirty && cp.updatedAtMs > existing.updatedAtMs) {
                      map.set(cp.id, cp);
                    }
                  });
                  return Array.from(map.values()).sort((a, b) => b.updatedAtMs - a.updatedAtMs);
                });
                setCloudStatusText(isOnline ? 'Sincronizado en la nube' : 'Sin conexión · Caché offline');
              } else {
                const local = loadLocalProjects();
                local.forEach((p) => {
                  void saveCloudProject(nextUser, p);
                });
              }
            },
            (err) => {
              console.error('Suscripción Firestore falló:', err);
              setCloudStatusText('Modo local offline');
            }
          );
        } catch (err) {
          console.error('Error al inicializar perfil en la nube:', err);
        }
      } else {
        setCloudStatusText('Guardado local offline');
      }
    });

    return () => {
      unsubAuth();
      if (unsubCloud) unsubCloud();
    };
  }, [isOnline]);

  const showStatusToast = useCallback((type: 'error' | 'success', text: string) => {
    setImportStatus({ type, text });
    if (importBannerTimerRef.current) clearTimeout(importBannerTimerRef.current);
    importBannerTimerRef.current = window.setTimeout(() => setImportStatus(null), 4200);
  }, []);

  const mutateActiveProject = useCallback(
    (updater: (proj: TabProject) => TabProject, pushUndo = true) => {
      const targetId = activeProject?.id;
      if (!targetId) return;
      const currentList = projectsRef.current;
      const targetProj = currentList.find((p) => p.id === targetId);
      if (!targetProj) return;

      if (pushUndo) {
        if (!historyByProjectRef.current[targetId]) {
          historyByProjectRef.current[targetId] = { undo: [], redo: [] };
        }
        const bucket = historyByProjectRef.current[targetId];
        bucket.undo.push(structuredClone(targetProj));
        bucket.redo = [];
        setHistoryCounts({ undo: bucket.undo.length, redo: 0 });
      }

      const updated = updater(structuredClone(targetProj));
      const finalProj: TabProject = {
        ...updated,
        updatedAtMs: Date.now(),
        syncStatus: user ? 'pending' : 'local',
      };

      dirtyCloudIdsRef.current.add(targetId);
      const nextList = currentList.map((proj) => (proj.id === targetId ? finalProj : proj));
      projectsRef.current = nextList;
      setHasUnsavedChanges(true);
      setProjects(nextList);
    },
    [activeProject?.id, user]
  );

  const handleSaveProject = useCallback(async () => {
    if (!activeProject || isSavingProject) return;
    setIsSavingProject(true);
    if (cloudSyncTimerRef.current) {
      clearTimeout(cloudSyncTimerRef.current);
      cloudSyncTimerRef.current = null;
    }

    const nowMs = Date.now();
    const savedCopy: TabProject = {
      ...activeProject,
      ownerId: user?.uid || activeProject.ownerId || 'local',
      updatedAtMs: nowMs,
      syncStatus: user ? (isOnline ? 'synced' : 'pending') : 'local',
    };

    const nextProjects = projectsRef.current.map((p) => (p.id === activeProject.id ? savedCopy : p));
    projectsRef.current = nextProjects;
    setProjects(nextProjects);
    saveLocalProjects(nextProjects);

    let diskMessage = '';
    const fileEntry = fileHandlesRef.current.get(activeProject.id);
    if (fileEntry) {
      try {
        const serialized = await serializeProjectToFormat(savedCopy, fileEntry.format, savedCopy.title);
        await writeBlobToFileHandle(fileEntry.handle, serialized.blob);
        diskMessage = ` y actualizado el archivo original "${fileEntry.fileName}"`;
      } catch (diskErr) {
        console.error('No se pudo sobrescribir el archivo original:', diskErr);
        showStatusToast(
          'error',
          diskErr instanceof Error
            ? diskErr.message
            : `No se pudo escribir directamente en "${fileEntry.fileName}". Usa Guardar como para elegir nueva ubicación.`
        );
      }
    }

    try {
      if (user) {
        await saveCloudProject(user, savedCopy);
        dirtyCloudIdsRef.current.delete(savedCopy.id);
        setCloudStatusText(isOnline ? 'Guardado en la nube' : 'Guardado offline · En cola');
        if (!diskMessage) {
          showStatusToast(
            'success',
            isOnline
              ? `Guardado "${savedCopy.title}" en el dispositivo y la nube.`
              : `Guardado "${savedCopy.title}" offline (se subirá al reconectar).`
          );
        } else {
          showStatusToast('success', `Guardado "${savedCopy.title}"${diskMessage}.`);
        }
      } else {
        dirtyCloudIdsRef.current.delete(savedCopy.id);
        setCloudStatusText('Guardado en dispositivo');
        showStatusToast(
          'success',
          diskMessage
            ? `Guardado "${savedCopy.title}"${diskMessage}.`
            : `Guardado "${savedCopy.title}" en almacenamiento local.`
        );
      }
      setHasUnsavedChanges(false);
    } catch (err) {
      console.error('Error al guardar proyecto:', err);
      showStatusToast(
        'error',
        'Se guardó localmente, pero falló la sincronización en la nube.'
      );
    } finally {
      setIsSavingProject(false);
    }
  }, [activeProject, isOnline, isSavingProject, showStatusToast, user]);

  const handleSaveAsProject = useCallback(
    async (
      newTitle: string,
      newArtist: string,
      alsoPickFolderFile: boolean,
      format: ProjectExportFormat = 'gp5',
      targetDirectory?: BrowserDirectoryHandle | null
    ): Promise<SaveFileResult | void> => {
      if (!activeProject) return;
      if (cloudSyncTimerRef.current) {
        clearTimeout(cloudSyncTimerRef.current);
        cloudSyncTimerRef.current = null;
      }

      const newId = createId('proj');
      const cloned: TabProject = {
        ...structuredClone(activeProject),
        id: newId,
        ownerId: user?.uid || 'local',
        title: newTitle.slice(0, 120),
        artist: newArtist.slice(0, 100),
        sourceFileExt: format,
        updatedAtMs: Date.now(),
        syncStatus: user ? (isOnline ? 'synced' : 'pending') : 'local',
        tracks: activeProject.tracks.map((t) => ({
          ...structuredClone(t),
          id: createId('trk'),
          measures: t.measures.map((m) => ({
            ...structuredClone(m),
            id: createId('m'),
            beats: m.beats.map((b) => ({ ...structuredClone(b), id: createId('b') })),
          })),
        })),
      };

      let fileResult: SaveFileResult | undefined;
      if (alsoPickFolderFile) {
        const serialized = await serializeProjectToFormat(cloned, format, newTitle);
        fileResult = await saveBlobWithFolderPicker(
          serialized.blob,
          serialized.fileName,
          serialized.description,
          serialized.mimeType,
          serialized.extensions,
          targetDirectory
        );
        if (fileResult && !fileResult.cancelled) {
          cloned.sourceFileName = fileResult.fileName;
          cloned.sourceFileExt = format;
          if (fileResult.fileHandle) {
            fileHandlesRef.current.set(cloned.id, {
              handle: fileResult.fileHandle,
              format,
              fileName: fileResult.fileName,
            });
          }
        }
      }

      historyByProjectRef.current[cloned.id] = { undo: [], redo: [] };
      const nextProjects = [cloned, ...projectsRef.current];
      projectsRef.current = nextProjects;
      setProjects(nextProjects);
      setActiveProjectId(cloned.id);
      setHistoryCounts({ undo: 0, redo: 0 });
      saveLocalProjects(nextProjects);
      setHasUnsavedChanges(false);

      if (user) {
        try {
          await saveCloudProject(user, cloned);
          dirtyCloudIdsRef.current.delete(cloned.id);
          setCloudStatusText(isOnline ? 'Sincronizado en la nube' : 'En cola offline');
        } catch (err) {
          console.error('Error guardando copia en la nube:', err);
        }
      }

      if (!alsoPickFolderFile) {
        showStatusToast('success', `Guardado como "${cloned.title}".`);
      } else if (fileResult && !fileResult.cancelled) {
        showStatusToast(
          'success',
          fileResult.method === 'folder' || fileResult.method === 'picker'
            ? `Guardado "${fileResult.fileName}"${fileResult.folderName ? ` en carpeta "${fileResult.folderName}"` : ' en la ubicación elegida'}.`
            : `Archivo "${fileResult.fileName}" preparado para descargar.`
        );
      }

      return fileResult;
    },
    [activeProject, isOnline, showStatusToast, user]
  );

  const handleUndo = useCallback(() => {
    const targetId = activeProject?.id;
    if (!targetId) return;
    const bucket = historyByProjectRef.current[targetId];
    if (!bucket || bucket.undo.length === 0) return;

    const currentProj = projectsRef.current.find((p) => p.id === targetId);
    const prev = bucket.undo.pop();
    if (!prev || !currentProj) return;

    bucket.redo.push(structuredClone(currentProj));
    dirtyCloudIdsRef.current.add(targetId);
    const nextList = projectsRef.current.map((p) => (p.id === targetId ? prev : p));
    projectsRef.current = nextList;
    setProjects(nextList);
    setHasUnsavedChanges(true);
    setHistoryCounts({ undo: bucket.undo.length, redo: bucket.redo.length });
  }, [activeProject?.id]);

  const handleRedo = useCallback(() => {
    const targetId = activeProject?.id;
    if (!targetId) return;
    const bucket = historyByProjectRef.current[targetId];
    if (!bucket || bucket.redo.length === 0) return;

    const currentProj = projectsRef.current.find((p) => p.id === targetId);
    const next = bucket.redo.pop();
    if (!next || !currentProj) return;

    bucket.undo.push(structuredClone(currentProj));
    dirtyCloudIdsRef.current.add(targetId);
    const nextList = projectsRef.current.map((p) => (p.id === targetId ? next : p));
    projectsRef.current = nextList;
    setProjects(nextList);
    setHasUnsavedChanges(true);
    setHistoryCounts({ undo: bucket.undo.length, redo: bucket.redo.length });
  }, [activeProject?.id]);

  const togglePlay = useCallback(() => {
    if (!activeProject) return;
    if (isPlaying) {
      audioEngine.stop(true);
    } else {
      void audioEngine.play(activeProject, cursor.measureIndex, cursor.beatIndex, cursor.trackIndex);
    }
  }, [activeProject, isPlaying, cursor.measureIndex, cursor.beatIndex, cursor.trackIndex]);

  const goToStart = useCallback(() => {
    setCursor((c) => ({ ...c, measureIndex: 0, beatIndex: 0 }));
    setScrollToStartToken((n) => n + 1);
    if (isPlaying && activeProject) {
      void audioEngine.play(activeProject, 0, 0, cursor.trackIndex);
    }
  }, [isPlaying, activeProject, cursor.trackIndex]);

  const selectTrack = useCallback(
    (idx: number) => {
      if (!activeProject) return;
      const target = activeProject.tracks[idx];
      if (!target) return;
      setCursor((c) => {
        const safeMeasureIdx = Math.min(c.measureIndex, Math.max(0, target.measures.length - 1));
        const maxBeatIdx = Math.max(0, (target.measures[safeMeasureIdx]?.beats.length ?? 1) - 1);
        return {
          trackIndex: idx,
          measureIndex: safeMeasureIdx,
          beatIndex: Math.min(c.beatIndex, maxBeatIdx),
          stringIndex: Math.min(c.stringIndex, Math.max(0, target.strings - 1)),
        };
      });
    },
    [activeProject]
  );

  const handleOpenGuitarProFile = useCallback(
    async (file: File, handle?: BrowserFileHandle, explicitFormat?: ProjectExportFormat) => {
      try {
        audioEngine.stop(true);
        const imported = await importProjectFile(file, user?.uid || 'local');
        const fmt = explicitFormat || formatExtensionToSaveFormat(file.name);
        imported.sourceFileName = file.name;
        imported.sourceFileExt = fmt;
        if (handle) {
          fileHandlesRef.current.set(imported.id, {
            handle,
            format: fmt,
            fileName: file.name,
          });
        }
        historyByProjectRef.current[imported.id] = { undo: [], redo: [] };
        const nextList = [imported, ...projectsRef.current];
        projectsRef.current = nextList;
        setProjects(nextList);
        setActiveProjectId(imported.id);
        setHistoryCounts({ undo: 0, redo: 0 });
        setHasUnsavedChanges(false);
        setCursor({ trackIndex: 0, measureIndex: 0, beatIndex: 0, stringIndex: 0 });
        setView('editor');
        setImportStatus({
          type: 'success',
          text: `Abierto: ${imported.title} (${imported.tracks.length} ${imported.tracks.length === 1 ? 'pista' : 'pistas'})`,
        });
        if (importBannerTimerRef.current) clearTimeout(importBannerTimerRef.current);
        importBannerTimerRef.current = window.setTimeout(() => setImportStatus(null), 4500);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'No se pudo abrir el archivo.';
        setImportStatus({ type: 'error', text: msg });
      }
    },
    [user?.uid]
  );

  const handleOpenFileAction = useCallback(async () => {
    const native = await openProjectFileWithNativePicker(user?.uid || 'local');
    if (native.status === 'opened') {
      audioEngine.stop(true);
      fileHandlesRef.current.set(native.project.id, {
        handle: native.handle,
        format: native.format,
        fileName: native.fileName,
      });
      historyByProjectRef.current[native.project.id] = { undo: [], redo: [] };
      const nextList = [native.project, ...projectsRef.current];
      projectsRef.current = nextList;
      setProjects(nextList);
      setActiveProjectId(native.project.id);
      setHistoryCounts({ undo: 0, redo: 0 });
      setHasUnsavedChanges(false);
      setCursor({ trackIndex: 0, measureIndex: 0, beatIndex: 0, stringIndex: 0 });
      setView('editor');
      showStatusToast(
        'success',
        `Abierto "${native.fileName}". "Guardar" (Ctrl+S) actualizará este archivo directamente.`
      );
      return;
    }
    if (native.status === 'cancelled') return;
    openFileInputRef.current?.click();
  }, [showStatusToast, user?.uid]);

  // Android / Desktop PWA File Handler API ("Abrir con RiffStudio")
  useEffect(() => {
    const win = window as unknown as {
      launchQueue?: {
        setConsumer: (
          cb: (params: { files?: Array<BrowserFileHandle & { getFile: () => Promise<File> }> }) => void
        ) => void;
      };
    };
    if (!win.launchQueue?.setConsumer) return;
    win.launchQueue.setConsumer((launchParams) => {
      const handle = launchParams?.files?.[0];
      if (!handle) return;
      void handle.getFile().then((file) => {
        const writableHandle = typeof handle.createWritable === 'function' ? handle : undefined;
        void handleOpenGuitarProFile(file, writableHandle);
      });
    });
  }, [handleOpenGuitarProFile]);

  const stepCursorBeat = useCallback(
    (delta: -1 | 1) => {
      if (!activeTrack) return;
      setCursor((c) => {
        if (delta > 0) {
          const curMeasure = activeTrack.measures[c.measureIndex];
          if (curMeasure && c.beatIndex + 1 < curMeasure.beats.length) {
            return { ...c, beatIndex: c.beatIndex + 1 };
          }
          if (c.measureIndex + 1 < activeTrack.measures.length) {
            return { ...c, measureIndex: c.measureIndex + 1, beatIndex: 0 };
          }
          return c;
        }
        if (c.beatIndex > 0) return { ...c, beatIndex: c.beatIndex - 1 };
        if (c.measureIndex > 0) {
          const prevBeats = activeTrack.measures[c.measureIndex - 1]?.beats.length ?? 1;
          return { ...c, measureIndex: c.measureIndex - 1, beatIndex: Math.max(0, prevBeats - 1) };
        }
        return c;
      });
    },
    [activeTrack]
  );

  const setNoteAt = useCallback(
    (mIdx: number, bIdx: number, sIdx: number, fret: number) => {
      if (!activeTrack) return;
      const clampedFret = activeTrack.instrument === 'drums' ? fret : Math.max(0, Math.min(24, fret));
      audioEngine.auditionNote(activeTrack, sIdx, clampedFret);

      mutateActiveProject((proj) => {
        const trk = proj.tracks[cursor.trackIndex];
        const beat = trk?.measures[mIdx]?.beats[bIdx];
        if (!beat) return proj;
        beat.isRest = false;
        const existingIdx = beat.notes.findIndex((n) => n.string === sIdx);
        if (existingIdx >= 0) {
          beat.notes[existingIdx] = { ...beat.notes[existingIdx], fret: clampedFret, dead: false };
        } else {
          beat.notes.push({ string: sIdx, fret: clampedFret, velocity: 96 });
        }
        return proj;
      });
    },
    [activeTrack, cursor.trackIndex, mutateActiveProject]
  );

  const clearNoteAt = useCallback(
    (mIdx: number, bIdx: number, sIdx: number) => {
      let nextBeatsLen: number | null = null;
      mutateActiveProject((proj) => {
        const trk = proj.tracks[cursor.trackIndex];
        const measure = trk?.measures[mIdx];
        const beat = measure?.beats[bIdx];
        if (!measure || !beat) return proj;
        beat.notes = beat.notes.filter((n) => n.string !== sIdx);
        if (beat.notes.length === 0) {
          beat.isRest = true;
          const ts = measure.timeSignature || proj.timeSignature;
          measure.beats = consolidateRestsInMeasure(measure.beats, ts);
          nextBeatsLen = measure.beats.length;
        }
        return proj;
      });
      if (nextBeatsLen !== null) {
        setCursor((c) => ({
          ...c,
          beatIndex: Math.min(c.beatIndex, Math.max(0, nextBeatsLen! - 1)),
        }));
      }
    },
    [cursor.trackIndex, mutateActiveProject]
  );

  const toggleTieToPreviousNote = useCallback(() => {
    const trk = activeTrack;
    const curMeasure = trk?.measures[cursor.measureIndex];
    const curBeat = curMeasure?.beats[cursor.beatIndex];
    if (!trk || !curBeat || trk.instrument === 'drums') return;

    const existing = curBeat.notes.find((n) => n.string === cursor.stringIndex);
    if (existing?.tie) {
      mutateActiveProject((proj) => {
        const beat = proj.tracks[cursor.trackIndex]?.measures[cursor.measureIndex]?.beats[cursor.beatIndex];
        const note = beat?.notes.find((n) => n.string === cursor.stringIndex);
        if (note) note.tie = false;
        return proj;
      });
      return;
    }

    // Search backwards (across measures too) to locate the immediately preceding note on this string
    let prevNote: TabNote | undefined;
    let prevMeasureNum = cursor.measureIndex + 1;
    for (let m = cursor.measureIndex; m >= 0 && !prevNote; m--) {
      const measure = trk.measures[m];
      if (!measure) continue;
      const startBeat = m === cursor.measureIndex ? cursor.beatIndex - 1 : measure.beats.length - 1;
      for (let b = startBeat; b >= 0; b--) {
        const beat = measure.beats[b];
        if (!beat || beat.isRest) continue;
        const found = beat.notes.find((n) => n.string === cursor.stringIndex);
        if (found) {
          prevNote = found;
          prevMeasureNum = m + 1;
          break;
        }
      }
    }

    if (!prevNote) {
      showStatusToast('error', 'No hay ninguna nota anterior en esa cuerda para ligar.');
      return;
    }

    const tiedFret = prevNote.fret;
    const tiedVel = prevNote.velocity ?? 94;
    mutateActiveProject((proj) => {
      const beat = proj.tracks[cursor.trackIndex]?.measures[cursor.measureIndex]?.beats[cursor.beatIndex];
      if (!beat) return proj;
      beat.isRest = false;
      const curNote = beat.notes.find((n) => n.string === cursor.stringIndex);
      if (curNote) {
        curNote.fret = tiedFret;
        curNote.velocity = curNote.velocity ?? tiedVel;
        curNote.tie = true;
      } else {
        beat.notes.push({
          string: cursor.stringIndex,
          fret: tiedFret,
          velocity: tiedVel,
          tie: true,
        });
      }
      return proj;
    });
    if (prevMeasureNum !== cursor.measureIndex + 1) {
      showStatusToast('success', `Nota ligada desde compás ${prevMeasureNum} (traste ${tiedFret}).`);
    }
  }, [
    activeTrack,
    cursor.beatIndex,
    cursor.measureIndex,
    cursor.stringIndex,
    cursor.trackIndex,
    mutateActiveProject,
    showStatusToast,
  ]);

  const toggleTechniqueOnCurrent = useCallback(
    (
      tech:
        | 'palmMute'
        | 'hammerOn'
        | 'pullOff'
        | 'slide'
        | 'slideIn'
        | 'slideOut'
        | 'vibrato'
        | 'wideVibrato'
        | 'harmonic'
        | 'pinchHarmonic'
        | 'tap'
        | 'letRing'
        | 'staccato'
        | 'dead'
        | 'ghost'
        | 'accent'
        | 'heavyAccent'
        | 'tie'
        | 'trill'
        | 'tremolo'
        | 'fadeIn'
        | 'whammy'
        | 'slap'
        | 'pop'
        | 'pickDown'
        | 'pickUp'
        | 'bendQuarter'
        | 'bend1'
        | 'bend2'
        | 'bend3'
        | 'bend4'
    ) => {
      if (tech === 'tie') {
        toggleTieToPreviousNote();
        return;
      }
      const curBeat =
        activeTrack?.measures[cursor.measureIndex]?.beats[cursor.beatIndex];
      const hasAnyNote = Boolean(
        curBeat &&
          (curBeat.notes.find((n) => n.string === cursor.stringIndex) || curBeat.notes[0])
      );
      if (!hasAnyNote) {
        showStatusToast('error', 'Selecciona o escribe una nota primero para aplicar técnicas.');
        return;
      }
      mutateActiveProject((proj) => {
        const trk = proj.tracks[cursor.trackIndex];
        const beat = trk?.measures[cursor.measureIndex]?.beats[cursor.beatIndex];
        if (!beat) return proj;
        let note = beat.notes.find((n) => n.string === cursor.stringIndex);
        if (!note && beat.notes.length > 0) note = beat.notes[0];
        if (!note) return proj;

        let changedKey: string = tech;
        if (tech === 'bendQuarter') {
          note.bend = note.bend === 0.5 ? undefined : 0.5;
          changedKey = 'bend';
        } else if (tech === 'bend1') {
          note.bend = note.bend === 1 ? undefined : 1;
          changedKey = 'bend';
        } else if (tech === 'bend2') {
          note.bend = note.bend === 2 ? undefined : 2;
          changedKey = 'bend';
        } else if (tech === 'bend3') {
          note.bend = note.bend === 3 ? undefined : 3;
          changedKey = 'bend';
        } else if (tech === 'bend4') {
          note.bend = note.bend === 4 ? undefined : 4;
          changedKey = 'bend';
        } else if (tech === 'pickDown') {
          note.pickStroke = note.pickStroke === 'down' ? null : 'down';
          changedKey = 'pickStroke';
        } else if (tech === 'pickUp') {
          note.pickStroke = note.pickStroke === 'up' ? null : 'up';
          changedKey = 'pickStroke';
        } else {
          note[tech] = !note[tech];
        }
        resolveMutuallyExclusiveTechniques(note, changedKey);
        return proj;
      });
      const updatedProj = projectsRef.current.find((p) => p.id === activeProject?.id);
      const updatedTrk = updatedProj?.tracks[cursor.trackIndex];
      const updatedBeat = updatedTrk?.measures[cursor.measureIndex]?.beats[cursor.beatIndex];
      const updatedNote =
        updatedBeat?.notes.find((n) => n.string === cursor.stringIndex) || updatedBeat?.notes[0];
      if (updatedTrk && updatedNote && !updatedNote.tie) {
        audioEngine.auditionNote(updatedTrk, updatedNote.string, updatedNote.fret, updatedNote);
      }
    },
    [activeProject?.id, activeTrack, cursor, mutateActiveProject, showStatusToast, toggleTieToPreviousNote]
  );

  const setBeatDuration = useCallback(
    (duration: NoteDuration) => {
      let nextIdx: number | null = null;
      mutateActiveProject((proj) => {
        const trk = proj.tracks[cursor.trackIndex];
        const measure = trk?.measures[cursor.measureIndex];
        const beat = measure?.beats[cursor.beatIndex];
        if (measure && beat) {
          const targetBeatId = beat.id;
          beat.duration = duration;
          if (measure.beats.some((b) => b.isRest || b.notes.length === 0)) {
            const ts = measure.timeSignature || proj.timeSignature;
            measure.beats = consolidateRestsInMeasure(measure.beats, ts);
            const foundIdx = measure.beats.findIndex((b) => b.id === targetBeatId);
            nextIdx =
              foundIdx >= 0
                ? foundIdx
                : Math.min(cursor.beatIndex, Math.max(0, measure.beats.length - 1));
          }
        }
        return proj;
      });
      if (nextIdx !== null) {
        setCursor((c) => ({
          ...c,
          beatIndex: nextIdx!,
        }));
      }
    },
    [cursor, mutateActiveProject]
  );

  const toggleBeatFlag = useCallback(
    (flag: 'dotted' | 'doubleDotted' | 'triplet' | 'isRest') => {
      let nextIdx: number | null = null;
      mutateActiveProject((proj) => {
        const trk = proj.tracks[cursor.trackIndex];
        const measure = trk?.measures[cursor.measureIndex];
        const beat = measure?.beats[cursor.beatIndex];
        if (!measure || !beat) return proj;
        const targetBeatId = beat.id;
        if (flag === 'isRest') {
          if (beat.isRest) {
            if (beat.notes.length > 0) beat.isRest = false;
          } else {
            beat.isRest = true;
            beat.notes = [];
          }
        } else if (flag === 'dotted') {
          beat.dotted = !beat.dotted;
          if (beat.dotted) beat.doubleDotted = false;
        } else if (flag === 'doubleDotted') {
          beat.doubleDotted = !beat.doubleDotted;
          if (beat.doubleDotted) beat.dotted = false;
        } else {
          const nextTriplet = !beat.triplet;
          beat.triplet = nextTriplet;
          beat.tuplet = nextTriplet ? { actual: 3, normal: 2 } : null;
        }
        if (measure.beats.some((b) => b.isRest || b.notes.length === 0)) {
          const ts = measure.timeSignature || proj.timeSignature;
          measure.beats = consolidateRestsInMeasure(measure.beats, ts);
          const foundIdx = measure.beats.findIndex((b) => b.id === targetBeatId);
          nextIdx =
            foundIdx >= 0
              ? foundIdx
              : Math.min(cursor.beatIndex, Math.max(0, measure.beats.length - 1));
        }
        return proj;
      });
      if (nextIdx !== null) {
        setCursor((c) => ({
          ...c,
          beatIndex: nextIdx!,
        }));
      }
    },
    [cursor, mutateActiveProject]
  );

  const setBeatTuplet = useCallback(
    (tuplet: TupletSpec | null) => {
      let nextIdx: number | null = null;
      mutateActiveProject((proj) => {
        const trk = proj.tracks[cursor.trackIndex];
        const measure = trk?.measures[cursor.measureIndex];
        const beat = measure?.beats[cursor.beatIndex];
        if (!measure || !beat) return proj;
        const targetBeatId = beat.id;
        beat.tuplet = tuplet ? { ...tuplet } : null;
        beat.triplet = Boolean(tuplet && tuplet.actual === 3 && tuplet.normal === 2);
        if (measure.beats.some((b) => b.isRest || b.notes.length === 0)) {
          const ts = measure.timeSignature || proj.timeSignature;
          measure.beats = consolidateRestsInMeasure(measure.beats, ts);
          const foundIdx = measure.beats.findIndex((b) => b.id === targetBeatId);
          nextIdx =
            foundIdx >= 0
              ? foundIdx
              : Math.min(cursor.beatIndex, Math.max(0, measure.beats.length - 1));
        }
        return proj;
      });
      if (nextIdx !== null) {
        setCursor((c) => ({
          ...c,
          beatIndex: nextIdx!,
        }));
      }
    },
    [cursor, mutateActiveProject]
  );

  const setBeatDynamicMark = useCallback(
    (mark: DynamicMark | null) => {
      const dynSpec = mark ? DYNAMIC_MARK_OPTIONS.find((d) => d.mark === mark) : undefined;
      mutateActiveProject((proj) => {
        const trk = proj.tracks[cursor.trackIndex];
        const beat = trk?.measures[cursor.measureIndex]?.beats[cursor.beatIndex];
        if (!beat) return proj;
        beat.dynamicMark = mark;
        if (dynSpec) {
          beat.notes.forEach((n) => {
            n.velocity = dynSpec.velocity;
          });
        }
        return proj;
      });
    },
    [cursor, mutateActiveProject]
  );

  const setBeatDynamicChange = useCallback(
    (change: DynamicChange | null) => {
      mutateActiveProject((proj) => {
        const trk = proj.tracks[cursor.trackIndex];
        const beat = trk?.measures[cursor.measureIndex]?.beats[cursor.beatIndex];
        if (beat) beat.dynamicChange = change;
        return proj;
      });
    },
    [cursor, mutateActiveProject]
  );

  const setBeatTempoMarking = useCallback(
    (marking: TempoMarking | null) => {
      mutateActiveProject((proj) => {
        const trk = proj.tracks[cursor.trackIndex];
        const beat = trk?.measures[cursor.measureIndex]?.beats[cursor.beatIndex];
        if (beat) beat.tempoMarking = marking;
        return proj;
      });
    },
    [cursor, mutateActiveProject]
  );

  const updateCurrentBeatProps = useCallback(
    (patch: Partial<TabBeat>) => {
      mutateActiveProject((proj) => {
        const trk = proj.tracks[cursor.trackIndex];
        const beat = trk?.measures[cursor.measureIndex]?.beats[cursor.beatIndex];
        if (beat) Object.assign(beat, patch);
        return proj;
      });
    },
    [cursor, mutateActiveProject]
  );

  const toggleBrush = useCallback(
    (dir: 'down' | 'up') => {
      mutateActiveProject((proj) => {
        const trk = proj.tracks[cursor.trackIndex];
        const beat = trk?.measures[cursor.measureIndex]?.beats[cursor.beatIndex];
        if (!beat) return proj;
        beat.brush = beat.brush === dir ? null : dir;
        return proj;
      });
      const updatedProj = projectsRef.current.find((p) => p.id === activeProject?.id);
      const updatedTrk = updatedProj?.tracks[cursor.trackIndex];
      const updatedBeat = updatedTrk?.measures[cursor.measureIndex]?.beats[cursor.beatIndex];
      if (updatedTrk && updatedBeat && updatedBeat.notes.length > 0 && !updatedBeat.isRest) {
        audioEngine.auditionBeat(updatedTrk, updatedBeat);
      }
    },
    [activeProject?.id, cursor, mutateActiveProject]
  );

  const insertChordAtCursor = (chordName: string) => {
    const template = CHORD_LIBRARY.find((c) => c.name === chordName);
    if (!template || !activeTrack) return;
    setOpenToolbarMenu(null);

    mutateActiveProject((proj) => {
      const trk = proj.tracks[cursor.trackIndex];
      const beat = trk?.measures[cursor.measureIndex]?.beats[cursor.beatIndex];
      if (!beat) return proj;
      beat.isRest = false;
      beat.chordName = template.name;
      beat.brush = 'down';
      beat.notes = [];
      template.frets.forEach((f, sIdx) => {
        if (f !== null && sIdx < trk.strings) {
          beat.notes.push({ string: sIdx, fret: f, velocity: 92 });
        }
      });
      audioEngine.auditionBeat(trk, beat);
      return proj;
    });
  };

  const addMeasureToAllTracks = useCallback(() => {
    mutateActiveProject((proj) => {
      const nextNum = (proj.tracks[0]?.measures.length ?? 0) + 1;
      proj.tracks.forEach((trk) => {
        trk.measures.push(
          createEmptyMeasure(nextNum, proj.timeSignature.numerator, proj.timeSignature.denominator)
        );
      });
      return proj;
    });
  }, [mutateActiveProject]);

  const duplicateCurrentMeasure = () => {
    mutateActiveProject((proj) => {
      proj.tracks.forEach((trk) => {
        const src = trk.measures[cursor.measureIndex];
        if (!src) return;
        const clone: TabMeasure = {
          ...structuredClone(src),
          id: createId('m'),
          beats: src.beats.map((b) => ({ ...structuredClone(b), id: createId('b') })),
        };
        trk.measures.splice(cursor.measureIndex + 1, 0, clone);
        trk.measures.forEach((m, i) => {
          m.number = i + 1;
        });
      });
      return proj;
    });
  };

  const deleteCurrentMeasure = () => {
    if (!activeTrack || activeTrack.measures.length <= 1) return;
    mutateActiveProject((proj) => {
      proj.tracks.forEach((trk) => {
        if (trk.measures.length > 1) {
          trk.measures.splice(cursor.measureIndex, 1);
          trk.measures.forEach((m, i) => {
            m.number = i + 1;
          });
        }
      });
      return proj;
    });
    setCursor((c) => ({ ...c, measureIndex: Math.max(0, c.measureIndex - 1), beatIndex: 0 }));
  };

  const addBeatToMeasure = useCallback(
    (mIdx: number) => {
      mutateActiveProject((proj) => {
        const trk = proj.tracks[cursor.trackIndex];
        const measure = trk?.measures[mIdx];
        if (!measure) return proj;
        measure.beats.push({
          id: createId('b'),
          duration: '4',
          isRest: true,
          notes: [],
        });
        return proj;
      });
    },
    [cursor.trackIndex, mutateActiveProject]
  );

  const handleSelectCell = useCallback(
    (mIdx: number, bIdx: number, sIdx: number) => {
      setCursor((c) => ({ ...c, measureIndex: mIdx, beatIndex: bIdx, stringIndex: sIdx }));
      if (!activeTrack) return;
      if (isPlaying && activeProject) {
        void audioEngine.play(activeProject, mIdx, bIdx, cursor.trackIndex);
        return;
      }
      const note = activeTrack.measures[mIdx]?.beats[bIdx]?.notes.find((n) => n.string === sIdx);
      if (note) audioEngine.auditionNote(activeTrack, sIdx, note.fret, note);
    },
    [activeProject, activeTrack, cursor.trackIndex, isPlaying]
  );

  const handleInspectMeasure = useCallback((mIdx: number) => {
    setCursor((c) => ({ ...c, measureIndex: mIdx, beatIndex: 0 }));
    setInspectorTab('measure');
    setInspectorOpen(true);
  }, []);

  const handleInspectNote = useCallback((mIdx: number, bIdx: number, sIdx: number) => {
    setCursor((c) => ({ ...c, measureIndex: mIdx, beatIndex: bIdx, stringIndex: sIdx }));
    setInspectorTab('note');
    setInspectorOpen(true);
  }, []);

  const toggleDrumCell = useCallback(
    (mIdx: number, bIdx: number, sIdx: number, defaultMidi: number) => {
      if (!activeTrack) return;
      const existing = activeTrack.measures[mIdx]?.beats[bIdx]?.notes.find(
        (n) => n.string === sIdx
      );
      if (existing) {
        clearNoteAt(mIdx, bIdx, sIdx);
      } else {
        setNoteAt(mIdx, bIdx, sIdx, defaultMidi);
      }
    },
    [activeTrack, clearNoteAt, setNoteAt]
  );

  const updateCurrentNoteProps = useCallback(
    (patch: Partial<TabNote>) => {
      mutateActiveProject((proj) => {
        const trk = proj.tracks[cursor.trackIndex];
        const beat = trk?.measures[cursor.measureIndex]?.beats[cursor.beatIndex];
        if (!beat) return proj;
        const note = beat.notes.find((n) => n.string === cursor.stringIndex);
        if (!note) return proj;
        Object.assign(note, patch);
        const changedKey = Object.keys(patch).find((k) => Boolean(patch[k as keyof TabNote]));
        resolveMutuallyExclusiveTechniques(note, changedKey);
        return proj;
      });
      const updatedProj = projectsRef.current.find((p) => p.id === activeProject?.id);
      const updatedTrk = updatedProj?.tracks[cursor.trackIndex];
      const updatedNote = updatedTrk?.measures[cursor.measureIndex]?.beats[
        cursor.beatIndex
      ]?.notes.find((n) => n.string === cursor.stringIndex);
      if (updatedTrk && updatedNote && !updatedNote.tie) {
        audioEngine.auditionNote(updatedTrk, updatedNote.string, updatedNote.fret, updatedNote);
      }
    },
    [activeProject?.id, cursor, mutateActiveProject]
  );

  const setCurrentBeatChord = useCallback(
    (chordName: string | undefined) => {
      mutateActiveProject((proj) => {
        const trk = proj.tracks[cursor.trackIndex];
        const beat = trk?.measures[cursor.measureIndex]?.beats[cursor.beatIndex];
        if (beat) beat.chordName = chordName;
        return proj;
      });
    },
    [cursor, mutateActiveProject]
  );

  const insertBeatAtCursor = useCallback(
    (where: 'before' | 'after') => {
      mutateActiveProject((proj) => {
        const trk = proj.tracks[cursor.trackIndex];
        const measure = trk?.measures[cursor.measureIndex];
        if (!measure) return proj;
        const curDur = measure.beats[cursor.beatIndex]?.duration || '4';
        const insertIdx = where === 'before' ? cursor.beatIndex : cursor.beatIndex + 1;
        measure.beats.splice(insertIdx, 0, {
          id: createId('b'),
          duration: curDur,
          isRest: true,
          notes: [],
        });
        return proj;
      });
      if (where === 'after') {
        setCursor((c) => ({ ...c, beatIndex: c.beatIndex + 1 }));
      }
    },
    [cursor.beatIndex, cursor.measureIndex, cursor.trackIndex, mutateActiveProject]
  );

  const deleteCurrentBeat = useCallback(
    (direction: 'back' | 'stay' = 'stay') => {
      const curMeasure = activeTrack?.measures[cursor.measureIndex];
      if (!curMeasure || curMeasure.beats.length <= 1) return;
      let nextLen = curMeasure.beats.length - 1;
      mutateActiveProject((proj) => {
        const trk = proj.tracks[cursor.trackIndex];
        const measure = trk?.measures[cursor.measureIndex];
        if (!measure || measure.beats.length <= 1) return proj;
        measure.beats.splice(cursor.beatIndex, 1);
        const ts = measure.timeSignature || proj.timeSignature;
        measure.beats = consolidateRestsInMeasure(measure.beats, ts);
        nextLen = measure.beats.length;
        return proj;
      });
      setCursor((c) => ({
        ...c,
        beatIndex:
          direction === 'back'
            ? Math.min(Math.max(0, nextLen - 1), Math.max(0, c.beatIndex - 1))
            : Math.min(Math.max(0, nextLen - 1), c.beatIndex),
      }));
    },
    [activeTrack, cursor.beatIndex, cursor.measureIndex, cursor.trackIndex, mutateActiveProject]
  );

  const clearOrDeleteAtCursor = useCallback(
    (direction: 'back' | 'stay' = 'back') => {
      const curBeat = activeTrack?.measures[cursor.measureIndex]?.beats[cursor.beatIndex];
      if (!curBeat) return;
      if (curBeat.isRest || curBeat.notes.length === 0) {
        deleteCurrentBeat(direction);
        return;
      }
      clearNoteAt(cursor.measureIndex, cursor.beatIndex, cursor.stringIndex);
    },
    [
      activeTrack,
      clearNoteAt,
      cursor.beatIndex,
      cursor.measureIndex,
      cursor.stringIndex,
      deleteCurrentBeat,
    ]
  );

  const setMeasureTimeSignature = useCallback(
    (ts: TimeSignature, scope: TimeSigScope, measureCount = 1) => {
      const clampedCount = Math.max(1, Math.round(measureCount || 1));
      let nextLen: number | null = null;
      mutateActiveProject((proj) => {
        if (scope === 'all') {
          proj.timeSignature = { ...ts };
        }
        proj.tracks.forEach((trk, tIdx) => {
          trk.measures.forEach((m, idx) => {
            const shouldApply =
              scope === 'all' ||
              (scope === 'single' && idx === cursor.measureIndex) ||
              (scope === 'count' &&
                idx >= cursor.measureIndex &&
                idx < cursor.measureIndex + clampedCount) ||
              (scope === 'forward' && idx >= cursor.measureIndex);
            if (shouldApply) {
              m.timeSignature = { ...ts };
              m.beats = consolidateRestsInMeasure(normalizeMeasureBeatsToTimeSig(m.beats, ts), ts);
              if (tIdx === cursor.trackIndex && idx === cursor.measureIndex) {
                nextLen = m.beats.length;
              }
            }
          });
        });
        return proj;
      });
      if (nextLen !== null) {
        setCursor((c) => ({
          ...c,
          beatIndex: Math.min(c.beatIndex, Math.max(0, nextLen! - 1)),
        }));
      }
    },
    [cursor.measureIndex, cursor.trackIndex, mutateActiveProject]
  );

  const fitMeasureBeatsToTimeSig = useCallback(() => {
    let nextLen: number | null = null;
    let appliedTs: TimeSignature | null = null;
    mutateActiveProject((proj) => {
      const trk = proj.tracks[cursor.trackIndex];
      const measure = trk?.measures[cursor.measureIndex];
      if (!measure) return proj;
      const ts = measure.timeSignature || proj.timeSignature;
      appliedTs = ts;
      measure.beats = consolidateRestsInMeasure(normalizeMeasureBeatsToTimeSig(measure.beats, ts), ts);
      nextLen = measure.beats.length;
      return proj;
    });
    if (nextLen !== null) {
      setCursor((c) => ({
        ...c,
        beatIndex: Math.min(c.beatIndex, Math.max(0, nextLen! - 1)),
      }));
      if (appliedTs) {
        const tsObj = appliedTs as TimeSignature;
        showStatusToast(
          'success',
          `Compás simplificado y ajustado a ${tsObj.numerator}/${tsObj.denominator}.`
        );
      }
    }
  }, [cursor.measureIndex, cursor.trackIndex, mutateActiveProject, showStatusToast]);

  const simplifyAllMeasuresInProject = useCallback(() => {
    let updatedMeasures = 0;
    let updatedTracks = 0;
    let nextBeatCountAtCursor: number | null = null;
    mutateActiveProject((proj) => {
      proj.tracks.forEach((trk, tIdx) => {
        let trackTouched = false;
        trk.measures.forEach((measure, mIdx) => {
          const ts = measure.timeSignature || proj.timeSignature;
          measure.beats = consolidateRestsInMeasure(normalizeMeasureBeatsToTimeSig(measure.beats, ts), ts);
          updatedMeasures += 1;
          trackTouched = true;
          if (tIdx === cursor.trackIndex && mIdx === cursor.measureIndex) {
            nextBeatCountAtCursor = measure.beats.length;
          }
        });
        if (trackTouched) updatedTracks += 1;
      });
      return proj;
    });
    if (nextBeatCountAtCursor !== null) {
      setCursor((c) => ({
        ...c,
        beatIndex: Math.min(c.beatIndex, Math.max(0, nextBeatCountAtCursor! - 1)),
      }));
    }
    showStatusToast(
      'success',
      `Compases simplificados en toda la obra (${updatedMeasures} compases en ${updatedTracks} ${updatedTracks === 1 ? 'pista' : 'pistas'}).`
    );
  }, [cursor.measureIndex, cursor.trackIndex, mutateActiveProject, showStatusToast]);

  const setMeasureTempo = useCallback(
    (newTempo: number, scope: TempoScope) => {
      const clamped = Math.max(30, Math.min(300, Math.round(newTempo)));
      const targetIdx = cursor.measureIndex;
      mutateActiveProject((proj) => {
        if (targetIdx === 0) {
          proj.bpm = clamped;
        }
        proj.tracks.forEach((trk) => {
          trk.measures.forEach((m, idx) => {
            if (idx === targetIdx) {
              m.tempo = clamped;
            } else if (scope === 'to_end' && idx > targetIdx) {
              m.tempo = undefined;
            }
          });
        });
        return proj;
      });
    },
    [cursor.measureIndex, mutateActiveProject]
  );

  const updateMeasureMeta = useCallback(
    (patch: Partial<TabMeasure>) => {
      mutateActiveProject((proj) => {
        proj.tracks.forEach((trk) => {
          const m = trk.measures[cursor.measureIndex];
          if (m) Object.assign(m, patch);
        });
        return proj;
      });
    },
    [cursor.measureIndex, mutateActiveProject]
  );

  const setMeasureStopSound = useCallback(
    (measureIndex: number, enabled: boolean, allTracks: boolean) => {
      mutateActiveProject((proj) => {
        if (allTracks) {
          proj.tracks.forEach((trk) => {
            const m = trk.measures[measureIndex];
            if (m) {
              m.stopSoundAtEnd = enabled;
              m.stopSoundAllTracks = enabled;
            }
          });
        } else {
          const trk = proj.tracks[cursor.trackIndex];
          const m = trk?.measures[measureIndex];
          if (m) {
            m.stopSoundAtEnd = enabled;
            m.stopSoundAllTracks = false;
          }
          if (!enabled) {
            proj.tracks.forEach((other) => {
              const om = other.measures[measureIndex];
              if (om?.stopSoundAllTracks) {
                om.stopSoundAtEnd = false;
                om.stopSoundAllTracks = false;
              }
            });
          }
        }
        return proj;
      });
    },
    [cursor.trackIndex, mutateActiveProject]
  );

  const handleEqualizeTrackVolumes = useCallback(() => {
    mutateActiveProject((proj) => ({
      ...proj,
      unisonMixEnabled: true,
      tracks: equalizeProjectTrackVolumes(proj.tracks),
    }));
  }, [mutateActiveProject]);

  const handleToggleUnisonMix = useCallback(() => {
    mutateActiveProject((proj) => ({
      ...proj,
      unisonMixEnabled: !proj.unisonMixEnabled,
    }));
  }, [mutateActiveProject]);

  const insertMeasureAt = useCallback(
    (where: 'before' | 'after') => {
      const insertIdx = where === 'before' ? cursor.measureIndex : cursor.measureIndex + 1;
      mutateActiveProject((proj) => {
        const refTs =
          proj.tracks[0]?.measures[cursor.measureIndex]?.timeSignature || proj.timeSignature;
        proj.tracks.forEach((trk) => {
          trk.measures.splice(
            insertIdx,
            0,
            createEmptyMeasure(insertIdx + 1, refTs.numerator, refTs.denominator)
          );
          trk.measures.forEach((m, i) => {
            m.number = i + 1;
          });
        });
        return proj;
      });
      setCursor((c) => ({ ...c, measureIndex: insertIdx, beatIndex: 0 }));
    },
    [cursor.measureIndex, mutateActiveProject]
  );

  const clearCurrentMeasure = useCallback(() => {
    mutateActiveProject((proj) => {
      const trk = proj.tracks[cursor.trackIndex];
      const m = trk?.measures[cursor.measureIndex];
      if (!m) return proj;
      const ts = m.timeSignature || proj.timeSignature;
      m.beats = createEmptyMeasure(m.number, ts.numerator, ts.denominator).beats;
      return proj;
    });
    setCursor((c) => ({ ...c, beatIndex: 0 }));
  }, [cursor.measureIndex, cursor.trackIndex, mutateActiveProject]);

  const transposeMeasure = useCallback(
    (semitones: number) => {
      mutateActiveProject((proj) => {
        const trk = proj.tracks[cursor.trackIndex];
        const m = trk?.measures[cursor.measureIndex];
        if (!m || trk.instrument === 'drums') return proj;
        m.beats.forEach((b) => {
          b.notes.forEach((n) => {
            n.fret = Math.max(0, Math.min(24, n.fret + semitones));
          });
        });
        return proj;
      });
    },
    [cursor.measureIndex, cursor.trackIndex, mutateActiveProject]
  );

  const transposeTrack = useCallback(
    (semitones: number) => {
      mutateActiveProject((proj) => {
        const trk = proj.tracks[cursor.trackIndex];
        if (!trk || trk.instrument === 'drums') return proj;
        trk.measures.forEach((m) => {
          m.beats.forEach((b) => {
            b.notes.forEach((n) => {
              n.fret = Math.max(0, Math.min(24, n.fret + semitones));
            });
          });
        });
        return proj;
      });
    },
    [cursor.trackIndex, mutateActiveProject]
  );

  const pasteCopiedMeasure = useCallback(() => {
    if (!copiedMeasure) return;
    let nextLen: number | null = null;
    mutateActiveProject((proj) => {
      const trk = proj.tracks[cursor.trackIndex];
      const target = trk?.measures[cursor.measureIndex];
      if (!target) return proj;
      const ts = target.timeSignature || proj.timeSignature;
      const clonedBeats = consolidateRestsInMeasure(
        copiedMeasure.beats.map((b) => ({ ...structuredClone(b), id: createId('b') })),
        ts
      );
      nextLen = clonedBeats.length;
      trk.measures[cursor.measureIndex] = {
        ...structuredClone(copiedMeasure),
        id: target.id,
        number: target.number,
        beats: clonedBeats,
      };
      return proj;
    });
    if (nextLen !== null) {
      setCursor((c) => ({
        ...c,
        beatIndex: Math.min(c.beatIndex, Math.max(0, nextLen! - 1)),
      }));
    }
  }, [copiedMeasure, cursor.measureIndex, cursor.trackIndex, mutateActiveProject]);

  const addManualTrack = useCallback(
    (instrument: InstrumentType) => {
      if (!activeProject) return;
      const isDrum = instrument === 'drums';
      const isBass = instrument === 'bass_finger' || instrument === 'bass_slap';
      const tuning = isDrum ? [...DRUM_TUNING] : isBass ? [43, 38, 33, 28] : [64, 59, 55, 50, 45, 40];
      const refMeasures = activeProject.tracks[0]?.measures || [createEmptyMeasure(1, 4, 4)];

      const newTrack: TabTrack = {
        id: createId('trk'),
        name: INSTRUMENT_LABELS[instrument],
        instrument,
        tuning,
        strings: tuning.length,
        capo: 0,
        volume: 82,
        pan: activeProject.tracks.length % 2 === 0 ? -12 : 12,
        muted: false,
        solo: false,
        color: TRACK_COLORS[activeProject.tracks.length % TRACK_COLORS.length],
        tone: { ...DEFAULT_TONES[instrument] },
        measures: refMeasures.map((rm, idx) => {
          const ts = rm.timeSignature || activeProject.timeSignature;
          const m = createEmptyMeasure(idx + 1, ts.numerator, ts.denominator);
          m.section = rm.section;
          m.tempo = rm.tempo;
          m.repeatStart = rm.repeatStart;
          m.repeatEnd = rm.repeatEnd;
          return m;
        }),
      };

      const nextTrackIdx = projectsRef.current.find((p) => p.id === activeProject.id)?.tracks.length ?? activeProject.tracks.length;
      mutateActiveProject((proj) => {
        proj.tracks.push(newTrack);
        return proj;
      });
      setCursor((c) => ({
        trackIndex: nextTrackIdx,
        measureIndex: Math.min(c.measureIndex, Math.max(0, newTrack.measures.length - 1)),
        beatIndex: 0,
        stringIndex: 0,
      }));
    },
    [activeProject, mutateActiveProject]
  );

  // Guitar Pro Keyboard Navigation & Fret Entry
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const targetEl = e.target as HTMLElement | null;
      const tag = targetEl?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || targetEl?.isContentEditable) return;
      if (!activeTrack) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (e.shiftKey) setIsSaveAsOpen(true);
        else void handleSaveProject();
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
        return;
      }

      if (e.key === 'Home') {
        e.preventDefault();
        goToStart();
        return;
      }

      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setCursor((c) => ({ ...c, stringIndex: Math.max(0, c.stringIndex - 1) }));
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setCursor((c) => ({ ...c, stringIndex: Math.min(activeTrack.strings - 1, c.stringIndex + 1) }));
        return;
      }
      if (e.key === 'ArrowRight' || e.key === 'Tab') {
        e.preventDefault();
        setCursor((c) => {
          const curMeasure = activeTrack.measures[c.measureIndex];
          if (curMeasure && c.beatIndex + 1 < curMeasure.beats.length) {
            return { ...c, beatIndex: c.beatIndex + 1 };
          }
          if (c.measureIndex + 1 < activeTrack.measures.length) {
            return { ...c, measureIndex: c.measureIndex + 1, beatIndex: 0 };
          }
          return c;
        });
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setCursor((c) => {
          if (c.beatIndex > 0) return { ...c, beatIndex: c.beatIndex - 1 };
          if (c.measureIndex > 0) {
            const prevBeats = activeTrack.measures[c.measureIndex - 1]?.beats.length ?? 1;
            return { ...c, measureIndex: c.measureIndex - 1, beatIndex: Math.max(0, prevBeats - 1) };
          }
          return c;
        });
        return;
      }

      if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        const dir = e.key === 'Backspace' ? 'back' : 'stay';
        if (e.shiftKey) {
          deleteCurrentBeat(dir);
        } else {
          clearOrDeleteAtCursor(dir);
        }
        return;
      }

      if (e.key === 'Insert') {
        e.preventDefault();
        insertBeatAtCursor('after');
        return;
      }

      const lowerKey = e.key.toLowerCase();
      if (lowerKey === 'r') {
        e.preventDefault();
        toggleBeatFlag('isRest');
        return;
      }
      if (lowerKey === 'l') {
        e.preventDefault();
        toggleTieToPreviousNote();
        return;
      }
      if (lowerKey === 'p') {
        e.preventDefault();
        toggleTechniqueOnCurrent('palmMute');
        return;
      }
      if (lowerKey === 'h') {
        e.preventDefault();
        toggleTechniqueOnCurrent('hammerOn');
        return;
      }
      if (lowerKey === 's') {
        e.preventDefault();
        toggleTechniqueOnCurrent('slide');
        return;
      }
      if (lowerKey === 'v') {
        e.preventDefault();
        toggleTechniqueOnCurrent('vibrato');
        return;
      }
      if (lowerKey === 'b') {
        e.preventDefault();
        toggleTechniqueOnCurrent('bend2');
        return;
      }
      if (lowerKey === 'x') {
        e.preventDefault();
        toggleTechniqueOnCurrent('dead');
        return;
      }
      if (lowerKey === 'g') {
        e.preventDefault();
        const curNote = activeTrack.measures[cursor.measureIndex]?.beats[cursor.beatIndex]?.notes.find((n) => n.string === cursor.stringIndex);
        if (curNote) updateCurrentNoteProps({ ghost: !curNote.ghost });
        return;
      }
      if (e.key === '*') {
        e.preventDefault();
        toggleTechniqueOnCurrent('harmonic');
        return;
      }
      if (e.key === '.') {
        e.preventDefault();
        toggleBeatFlag('dotted');
        return;
      }
      if (lowerKey === 't') {
        e.preventDefault();
        toggleBeatFlag('triplet');
        return;
      }

      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        const curBeat = activeTrack.measures[cursor.measureIndex]?.beats[cursor.beatIndex];
        const idx = DURATION_OPTIONS.findIndex((d) => d.value === curBeat?.duration);
        if (idx > 0) setBeatDuration(DURATION_OPTIONS[idx - 1].value);
        return;
      }
      if (e.key === '-') {
        e.preventDefault();
        const curBeat = activeTrack.measures[cursor.measureIndex]?.beats[cursor.beatIndex];
        const idx = DURATION_OPTIONS.findIndex((d) => d.value === curBeat?.duration);
        if (idx >= 0 && idx < DURATION_OPTIONS.length - 1) setBeatDuration(DURATION_OPTIONS[idx + 1].value);
        return;
      }

      if (/^[0-9]$/.test(e.key) && activeTrack.instrument !== 'drums') {
        e.preventDefault();
        const now = Date.now();
        const buf = digitBufferRef.current;
        let nextFret = Number(e.key);
        if (now - buf.time < 550 && buf.digits.length === 1) {
          const combined = Number(buf.digits + e.key);
          if (combined <= 24) {
            nextFret = combined;
            digitBufferRef.current = { digits: '', time: 0 };
          } else {
            digitBufferRef.current = { digits: e.key, time: now };
          }
        } else {
          digitBufferRef.current = { digits: e.key, time: now };
        }
        setNoteAt(cursor.measureIndex, cursor.beatIndex, cursor.stringIndex, nextFret);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    activeTrack,
    cursor,
    clearOrDeleteAtCursor,
    deleteCurrentBeat,
    goToStart,
    handleRedo,
    handleSaveProject,
    handleUndo,
    insertBeatAtCursor,
    setBeatDuration,
    setNoteAt,
    toggleBeatFlag,
    togglePlay,
    toggleTechniqueOnCurrent,
    updateCurrentNoteProps,
  ]);

  // AI Endpoints
  const handleGenerateAiTrack = async ({
    instrument,
    instrumentSpec,
    musicalStyle,
    measureCount,
    prompt,
    onProgress,
  }: {
    instrument: InstrumentType;
    instrumentSpec?: string;
    musicalStyle?: string;
    measureCount: number;
    prompt: string;
    onProgress?: (progress: AiTrackProgress) => void;
  }) => {
    if (!activeProject) return;
    const isDrum = instrument === 'drums';
    const isBass = instrument === 'bass_finger' || instrument === 'bass_slap';
    const combinedDesc = `${instrumentSpec || ''} ${musicalStyle || ''} ${prompt || ''}`;
    let tuning: number[] = isDrum
      ? [...DRUM_TUNING]
      : isBass
      ? [43, 38, 33, 28]
      : [64, 59, 55, 50, 45, 40];

    if (isBass) {
      if (/5\s*cuerd|5-string|si\s*grave|drop\s*a\b/i.test(combinedDesc)) {
        tuning = [43, 38, 33, 28, 23];
      } else if (/drop\s*d\b/i.test(combinedDesc)) {
        tuning = [43, 38, 33, 26];
      }
    } else if (!isDrum) {
      if (/8\s*cuerd|8-string/i.test(combinedDesc)) {
        tuning = [64, 59, 55, 50, 45, 40, 35, 30];
      } else if (/7\s*cuerd|7-string/i.test(combinedDesc)) {
        tuning = /drop\s*a\b/i.test(combinedDesc)
          ? [64, 59, 55, 50, 45, 40, 33]
          : [64, 59, 55, 50, 45, 40, 35];
      } else if (/drop\s*c\b/i.test(combinedDesc)) {
        tuning = [62, 57, 53, 48, 43, 36];
      } else if (/drop\s*d\b/i.test(combinedDesc)) {
        tuning = [64, 59, 55, 50, 45, 38];
      } else if (/d\s*est[aá]ndar|re\s*est[aá]ndar/i.test(combinedDesc)) {
        tuning = [62, 57, 53, 48, 43, 38];
      }
    }

    const fullContext = buildTrackContextForAi(activeProject, measureCount);
    const existingSummary = activeProject.tracks
      .map((t) => `${t.name} (${t.instrument})`)
      .join(', ');

    const CHUNK_SIZE = 4;
    const rawMeasures: Array<{ number?: number; section?: string; beats?: Partial<TabBeat>[] }> = [];
    let finalTrackName = 'Pista IA';
    let finalToneDesc = '';
    let previousTailSummary = '';
    let usedLocalFallback = false;

    for (let offset = 0; offset < measureCount; offset += CHUNK_SIZE) {
      const startMeasure = offset + 1;
      const endMeasure = Math.min(measureCount, offset + CHUNK_SIZE);
      onProgress?.({ done: offset, total: measureCount, from: startMeasure, to: endMeasure });

      const chunkMeasuresCtx = fullContext.measures.slice(offset, endMeasure);
      const chunkPayload = {
        title: activeProject.title,
        bpm: activeProject.bpm,
        keySignature: activeProject.keySignature,
        timeSignature: activeProject.timeSignature,
        instrument,
        instrumentSpec: instrumentSpec || '',
        musicalStyle: musicalStyle || '',
        strings: tuning.length,
        tuning,
        measureCount: endMeasure - startMeasure + 1,
        startMeasure,
        endMeasure,
        totalMeasureCount: measureCount,
        previousTailSummary,
        prompt,
        existingTracksSummary: existingSummary,
        scoreContext: {
          projectProfile: fullContext.projectProfile,
          measures: chunkMeasuresCtx,
        },
      };

      type AiTrackChunkResponse = {
        trackName?: string;
        toneDescription?: string;
        previousTailSummary?: string;
        measures?: Array<{ number?: number; section?: string; beats?: Partial<TabBeat>[] }>;
        error?: string;
      };
      let chunkData: AiTrackChunkResponse | null = null;
      let lastErr: Error | null = null;

      if (usedLocalFallback) {
        chunkData = composeLocalAiTrack({
          instrument,
          instrumentSpec,
          musicalStyle,
          keySignature: activeProject.keySignature,
          timeSignature: activeProject.timeSignature,
          tuning,
          startMeasure,
          endMeasure,
          prompt,
          scoreMeasures: chunkMeasuresCtx,
        });
      } else {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            if (attempt > 0) {
              await new Promise((r) => setTimeout(r, 900));
            }
            chunkData = await safeFetchJson<AiTrackChunkResponse>(
              '/api/ai/generate-track',
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(chunkPayload),
              },
              52000
            );
            break;
          } catch (err) {
            lastErr = err instanceof Error ? err : new Error('Error de conexión con el compositor IA.');
            if (shouldUseLocalAiFallback(lastErr)) {
              usedLocalFallback = true;
              chunkData = composeLocalAiTrack({
                instrument,
                instrumentSpec,
                musicalStyle,
                keySignature: activeProject.keySignature,
                timeSignature: activeProject.timeSignature,
                tuning,
                startMeasure,
                endMeasure,
                prompt,
                scoreMeasures: chunkMeasuresCtx,
              });
              break;
            }
            if (attempt === 1) throw lastErr;
          }
        }
      }

      if (!chunkData) {
        throw lastErr || new Error('No se pudo generar el bloque de compases con IA.');
      }

      if (offset === 0) {
        if (chunkData.trackName) finalTrackName = String(chunkData.trackName);
        if (chunkData.toneDescription) finalToneDesc = String(chunkData.toneDescription);
      }
      if (chunkData.previousTailSummary) {
        previousTailSummary = String(chunkData.previousTailSummary);
      }
      const chunkMeasures = Array.isArray(chunkData.measures) ? chunkData.measures : [];
      for (let i = 0; i < endMeasure - startMeasure + 1; i++) {
        rawMeasures.push(
          chunkMeasures[i] || {
            number: startMeasure + i,
            beats: [{ duration: '1', isRest: true, notes: [] }],
          }
        );
      }
      onProgress?.({ done: endMeasure, total: measureCount, from: startMeasure, to: endMeasure });
    }

    const refTrack = activeProject.tracks[0];
    const aiMeasures: TabMeasure[] = rawMeasures.map((m, mIdx) => {
      const refM = refTrack?.measures[mIdx];
      const ts = refM?.timeSignature || activeProject.timeSignature;
      const rawBeats: Partial<TabBeat>[] =
        Array.isArray(m.beats) && m.beats.length > 0
          ? m.beats
          : [{ duration: '4', isRest: true, notes: [] }];
      const mappedBeats: TabBeat[] = rawBeats.map((b) => ({
        id: createId('b'),
        duration: (ALL_NOTE_DURATIONS.includes(String(b.duration) as NoteDuration)
          ? b.duration
          : '4') as NoteDuration,
        dotted: Boolean(b.dotted),
        doubleDotted: Boolean(b.doubleDotted),
        triplet: Boolean(b.triplet),
        tuplet:
          b.tuplet && typeof b.tuplet === 'object'
            ? {
                actual: Number(b.tuplet.actual) || 3,
                normal: Number(b.tuplet.normal) || 2,
              }
            : b.triplet
            ? { actual: 3, normal: 2 }
            : null,
        isRest: Boolean(b.isRest) || !b.notes || b.notes.length === 0,
        chordName: b.chordName || undefined,
        dynamicMark: b.dynamicMark || null,
        dynamicChange: b.dynamicChange || null,
        tempoMarking: b.tempoMarking || null,
        brush: b.brush === 'up' || b.brush === 'down' ? b.brush : null,
        notes: (Array.isArray(b.notes) ? b.notes : [])
          .filter((n): n is TabNote => Boolean(n && typeof n === 'object'))
          .map((n) => ({
            string: Math.max(0, Math.min(tuning.length - 1, Number(n.string) || 0)),
            fret: isDrum ? Number(n.fret) || 36 : Math.max(0, Math.min(24, Number(n.fret) || 0)),
            velocity: n.velocity ? Math.max(30, Math.min(127, Number(n.velocity))) : 94,
            palmMute: Boolean(n.palmMute),
            hammerOn: Boolean(n.hammerOn),
            pullOff: Boolean(n.pullOff),
            slide: Boolean(n.slide),
            bend: n.bend ? Number(n.bend) : undefined,
            vibrato: Boolean(n.vibrato),
            wideVibrato: Boolean(n.wideVibrato),
            harmonic: Boolean(n.harmonic),
            pinchHarmonic: Boolean(n.pinchHarmonic),
            tap: Boolean(n.tap),
            letRing: Boolean(n.letRing),
            staccato: Boolean(n.staccato),
            accent: Boolean(n.accent),
            heavyAccent: Boolean(n.heavyAccent),
            ghost: Boolean(n.ghost),
            dead: Boolean(n.dead),
            tie: Boolean(n.tie),
          })),
      }));
      return {
        id: createId('m'),
        number: m.number || mIdx + 1,
        section: m.section || refM?.section || undefined,
        tempo: refM?.tempo,
        repeatStart: refM?.repeatStart,
        repeatEnd: refM?.repeatEnd,
        timeSignature: { ...ts },
        beats: consolidateRestsInMeasure(normalizeMeasureBeatsToTimeSig(mappedBeats, ts), ts),
      };
    });

    const newTrack: TabTrack = {
      id: createId('trk'),
      name: finalTrackName.slice(0, 48),
      instrument,
      tuning,
      strings: tuning.length,
      volume: 82,
      pan: activeProject.tracks.length % 2 === 0 ? -15 : 15,
      muted: false,
      solo: false,
      color: TRACK_COLORS[activeProject.tracks.length % TRACK_COLORS.length],
      isAiGenerated: true,
      tone: {
        ...DEFAULT_TONES[instrument],
        ...(isDrum && /doble\s*bombo|double\s*kick|metal|djent|thrash/i.test(combinedDesc)
          ? { pickAttack: 92, compression: 78, brightness: 76, bass: 72 }
          : {}),
        toneLabel: finalToneDesc ? finalToneDesc.slice(0, 40) : DEFAULT_TONES[instrument].toneLabel,
      },
      measures: aiMeasures,
    };

    const currentProjSnap = projectsRef.current.find((p) => p.id === activeProject.id) || activeProject;
    const nextTrackIdx = currentProjSnap.tracks.length;
    const syncedTrack: TabTrack = {
      ...newTrack,
      pan: nextTrackIdx % 2 === 0 ? -15 : 15,
      color: TRACK_COLORS[nextTrackIdx % TRACK_COLORS.length],
    };

    mutateActiveProject((proj) => {
      proj.tracks.push(syncedTrack);
      return proj;
    });
    setCursor((c) => ({
      trackIndex: nextTrackIdx,
      measureIndex: Math.min(c.measureIndex, Math.max(0, aiMeasures.length - 1)),
      beatIndex: 0,
      stringIndex: 0,
    }));
    if (usedLocalFallback) {
      showStatusToast('success', 'Pista creada sin conexión con el motor inteligente local.');
    }
  };

  const handleApplyAiTone = async (trackIdx: number, prompt: string, mode: AiToneMode) => {
    const trk = projectsRef.current.find((p) => p.id === activeProject?.id)?.tracks[trackIdx] || activeProject?.tracks[trackIdx];
    if (!trk) return;
    let usedLocalFallback = false;
    let data: Record<string, unknown>;
    try {
      data = await safeFetchJson<Record<string, unknown>>(
        '/api/ai/tone',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt,
            instrument: trk.instrument,
            mode,
            currentTone: trk.tone,
          }),
        },
        35000
      );
    } catch (err) {
      if (!shouldUseLocalAiFallback(err)) throw err;
      data = designLocalAiTone(
        prompt,
        trk.instrument,
        mode,
        trk.tone
      ) as unknown as Record<string, unknown>;
      usedLocalFallback = true;
    }

    const clamp = (v: unknown, fallback: number, min = 0, max = 100) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
    };

    const validEngines: CustomSynthEngine[] = [
      'plucked_waveguide',
      'hybrid_layered',
      'analog_osc',
      'fm_bell_pad',
      'bowed_string',
    ];
    const validWaves = ['sine', 'triangle', 'sawtooth', 'square'] as const;
    const validSatChars: SaturationCharacter[] = [
      'clean',
      'warm_tube',
      'tight_metal',
      'fuzz_octave',
      'tape_warmth',
    ];

    let nextCustomSynth: AiCustomSynthProfile | undefined = trk.tone.customSynth
      ? { ...trk.tone.customSynth }
      : undefined;
    if (mode === 'create_new' && data.customSynth && typeof data.customSynth === 'object') {
      const rawCs = data.customSynth as Record<string, unknown>;
      const rawWeights = Array.isArray(rawCs.harmonicWeights) ? rawCs.harmonicWeights : [];
      const harmonicWeights = Array.from({ length: 12 }, (_, idx) => {
        const val = Number(rawWeights[idx]);
        if (Number.isFinite(val)) return Math.max(0, Math.min(1.5, val));
        return idx === 0 ? 1 : Number((0.6 / (idx + 1)).toFixed(3));
      });
      nextCustomSynth = {
        id: createId('ai_synth'),
        description: String(rawCs.description || data.notes || prompt).slice(0, 140),
        synthEngine: validEngines.includes(rawCs.synthEngine as CustomSynthEngine)
          ? (rawCs.synthEngine as CustomSynthEngine)
          : 'hybrid_layered',
        waveform: validWaves.includes(rawCs.waveform as (typeof validWaves)[number])
          ? (rawCs.waveform as (typeof validWaves)[number])
          : 'triangle',
        harmonicWeights,
        inharmonicity: clamp(rawCs.inharmonicity, 18),
        pluckPosition: clamp(rawCs.pluckPosition, 0.18, 0.05, 0.48),
        loopDamping: clamp(rawCs.loopDamping, 0.34, 0.08, 0.65),
        sustainSec: clamp(rawCs.sustainSec, 2.0, 0.35, 4.2),
        attackMs: clamp(rawCs.attackMs, 14, 1, 420),
        subOctaveMix: clamp(rawCs.subOctaveMix, 20),
        shimmerOctaveMix: clamp(rawCs.shimmerOctaveMix, 15),
        detuneCents: clamp(rawCs.detuneCents, 10, 0, 45),
        formantHz: clamp(rawCs.formantHz, 680, 140, 2800),
        formantQ: clamp(rawCs.formantQ, 2.2, 0.6, 9.0),
        formantGainDb: clamp(rawCs.formantGainDb, 4, -8, 15),
        saturationCharacter: validSatChars.includes(rawCs.saturationCharacter as SaturationCharacter)
          ? (rawCs.saturationCharacter as SaturationCharacter)
          : 'warm_tube',
        tremoloRateHz: clamp(rawCs.tremoloRateHz, 0, 0, 10),
        tremoloDepth: clamp(rawCs.tremoloDepth, 0),
      };
    } else if (
      mode === 'tweak_params' &&
      nextCustomSynth &&
      data.customSynth &&
      typeof data.customSynth === 'object'
    ) {
      const rawCs = data.customSynth as Record<string, unknown>;
      if (rawCs.sustainMs !== undefined) {
        nextCustomSynth.sustainSec = clamp(Number(rawCs.sustainMs) / 1000, nextCustomSynth.sustainSec, 0.35, 4.2);
      } else if (rawCs.sustainSec !== undefined) {
        nextCustomSynth.sustainSec = clamp(rawCs.sustainSec, nextCustomSynth.sustainSec, 0.35, 4.2);
      }
      if (rawCs.attackMs !== undefined) {
        nextCustomSynth.attackMs = clamp(rawCs.attackMs, nextCustomSynth.attackMs, 1, 420);
      }
      if (rawCs.subOctaveMix !== undefined) {
        nextCustomSynth.subOctaveMix = clamp(rawCs.subOctaveMix, nextCustomSynth.subOctaveMix);
      }
      if (rawCs.shimmerOctaveMix !== undefined) {
        nextCustomSynth.shimmerOctaveMix = clamp(rawCs.shimmerOctaveMix, nextCustomSynth.shimmerOctaveMix);
      }
      if (rawCs.detuneCents !== undefined) {
        nextCustomSynth.detuneCents = clamp(rawCs.detuneCents, nextCustomSynth.detuneCents, 0, 45);
      }
      if (rawCs.tremoloRate10 !== undefined) {
        nextCustomSynth.tremoloRateHz = clamp(Number(rawCs.tremoloRate10) / 10, nextCustomSynth.tremoloRateHz, 0, 10);
      } else if (rawCs.tremoloRateHz !== undefined) {
        nextCustomSynth.tremoloRateHz = clamp(rawCs.tremoloRateHz, nextCustomSynth.tremoloRateHz, 0, 10);
      }
      if (rawCs.tremoloDepth !== undefined) {
        nextCustomSynth.tremoloDepth = clamp(rawCs.tremoloDepth, nextCustomSynth.tremoloDepth);
      }
    }

    const nextTone: DspToneConfig = {
      ...trk.tone,
      toneLabel: String(data.toneLabel || trk.tone.toneLabel).slice(0, 48),
      ampModel: (data.ampModel || trk.tone.ampModel) as DspToneConfig['ampModel'],
      cabinet: (data.cabinet || trk.tone.cabinet) as DspToneConfig['cabinet'],
      gain: clamp(data.gain, trk.tone.gain),
      drive: clamp(data.drive, trk.tone.drive),
      brightness: clamp(data.brightness, trk.tone.brightness),
      bodyResonance: clamp(data.bodyResonance, trk.tone.bodyResonance),
      pickAttack: clamp(data.pickAttack, trk.tone.pickAttack),
      bass: clamp(data.bass, trk.tone.bass),
      mid: clamp(data.mid, trk.tone.mid),
      treble: clamp(data.treble, trk.tone.treble),
      reverbMix: clamp(data.reverbMix, trk.tone.reverbMix),
      delayMix: clamp(data.delayMix, trk.tone.delayMix),
      delayTimeMs: clamp(data.delayTimeMs, trk.tone.delayTimeMs, 60, 800),
      chorusMix: clamp(data.chorusMix, trk.tone.chorusMix),
      compression: clamp(data.compression, trk.tone.compression),
      aiRealism: clamp(data.aiRealism, trk.tone.aiRealism),
      customSynth: nextCustomSynth,
    };

    const previewTrack: TabTrack = {
      ...trk,
      tone: nextTone,
    };

    mutateActiveProject((proj) => {
      const target = proj.tracks[trackIdx];
      if (!target) return proj;
      target.tone = nextTone;
      return proj;
    });

    setTimeout(() => {
      audioEngine.auditionTonePreview(previewTrack);
    }, 60);
    if (usedLocalFallback) {
      showStatusToast('success', 'Sonido diseñado con el motor DSP local.');
    }
  };

  const handleHumanizeTrack = async (trackIdx: number) => {
    const trk = projectsRef.current.find((p) => p.id === activeProject?.id)?.tracks[trackIdx] || activeProject?.tracks[trackIdx];
    if (!trk) return;
    type HumanizeResponse = {
      measurePatches?: Array<{
        measureIndex: number;
        beatIndex: number;
        velocity: number;
        vibrato?: boolean;
        accent?: boolean;
        letRing?: boolean;
        palmMute?: boolean;
      }>;
    };
    let usedLocalFallback = false;
    let data: HumanizeResponse;
    try {
      data = await safeFetchJson<HumanizeResponse>(
        '/api/ai/humanize',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            instrument: trk.instrument,
            style: 'sesión realista expresiva',
            measures: trk.measures.slice(0, 8),
          }),
        },
        35000
      );
    } catch (err) {
      if (!shouldUseLocalAiFallback(err)) throw err;
      data = { measurePatches: humanizeLocalTrack(trk.instrument, trk.measures) };
      usedLocalFallback = true;
    }

    const patches = Array.isArray(data.measurePatches) ? data.measurePatches : [];
    mutateActiveProject((proj) => {
      const target = proj.tracks[trackIdx];
      if (!target) return proj;
      patches.forEach(
        (p: {
          measureIndex: number;
          beatIndex: number;
          velocity: number;
          vibrato?: boolean;
          accent?: boolean;
          letRing?: boolean;
          palmMute?: boolean;
        }) => {
          const beat = target.measures[p.measureIndex]?.beats[p.beatIndex];
          if (!beat) return;
          beat.notes.forEach((n) => {
            n.velocity = Math.max(45, Math.min(125, Number(p.velocity) || 92));
            if (p.vibrato) n.vibrato = true;
            if (p.accent) n.accent = true;
            if (p.letRing) n.letRing = true;
            if (p.palmMute) n.palmMute = true;
          });
        }
      );
      return proj;
    });
    if (usedLocalFallback) {
      showStatusToast('success', 'Interpretación humanizada con el motor local.');
    }
  };

  const handleImportSoundBanks = useCallback(
    async (files: FileList) => {
      const imported = await importSoundBankFiles(files);
      const refreshed = await loadAllSoundBanks();
      setSoundBanks(refreshed);
      audioEngine.registerSoundBanks(refreshed);
      const primary = imported[0];
      if (primary) {
        mutateActiveProject((proj) => {
          const trk = proj.tracks[cursor.trackIndex];
          if (trk) {
            trk.soundBankId = primary.id;
            trk.soundBankPreset = primary.defaultPresetIndex ?? 0;
          }
          return proj;
        });
        const updatedProj = projectsRef.current.find((p) => p.id === activeProject?.id);
        const updatedTrk = updatedProj?.tracks[cursor.trackIndex];
        if (updatedTrk) {
          setTimeout(() => audioEngine.auditionTonePreview(updatedTrk), 60);
        }
        showStatusToast('success', `Banco "${primary.name}" cargado y asignado a la pista activa.`);
      }
    },
    [activeProject?.id, cursor.trackIndex, mutateActiveProject, showStatusToast]
  );

  const handleDeleteSoundBank = useCallback(
    async (bankId: string) => {
      await deleteCustomSoundBank(bankId);
      const refreshed = await loadAllSoundBanks();
      setSoundBanks(refreshed);
      audioEngine.registerSoundBanks(refreshed);
      mutateActiveProject((proj) => {
        proj.tracks.forEach((trk) => {
          if (trk.soundBankId === bankId) {
            trk.soundBankId = undefined;
            trk.soundBankPreset = undefined;
          }
        });
        return proj;
      }, false);
      showStatusToast('success', 'Banco de sonido eliminado.');
    },
    [mutateActiveProject, showStatusToast]
  );

  const handleSignIn = async () => {
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      console.error('Error al iniciar sesión con Google:', err);
    }
  };

  const handleCreateNewProject = () => {
    const newProj: TabProject = {
      id: createId('proj'),
      ownerId: user?.uid || 'local',
      title: `Nueva Composición ${projects.length + 1}`,
      artist: user?.displayName || 'RiffStudio',
      bpm: 110,
      keySignature: 'Am',
      timeSignature: { numerator: 4, denominator: 4 },
      updatedAtMs: Date.now(),
      syncStatus: user ? 'pending' : 'local',
      tracks: [
        {
          id: createId('trk'),
          name: 'Guitarra Principal',
          instrument: 'electric_clean',
          tuning: [64, 59, 55, 50, 45, 40],
          strings: 6,
          volume: 85,
          pan: 0,
          muted: false,
          solo: false,
          color: '#F59E0B',
          tone: { ...DEFAULT_TONES.electric_clean },
          measures: [1, 2, 3, 4].map((n) => createEmptyMeasure(n, 4, 4)),
        },
      ],
    };
    setProjects((prev) => [newProj, ...prev]);
    setActiveProjectId(newProj.id);
    setCursor({ trackIndex: 0, measureIndex: 0, beatIndex: 0, stringIndex: 0 });
    setView('editor');
  };

  const activeBeat = activeTrack?.measures[cursor.measureIndex]?.beats[cursor.beatIndex];
  const activeNote = activeBeat?.notes.find((n) => n.string === cursor.stringIndex);

  useEffect(() => {
    if (!activeProject || !activeTrack) {
      const fallback = createDemoProjects('local');
      setProjects(fallback);
      setActiveProjectId(fallback[0].id);
    }
  }, [activeProject, activeTrack]);

  if (!activeProject || !activeTrack) {
    return null;
  }

  return (
    <div
      className="h-[100dvh] w-full px-safe overflow-hidden flex flex-col bg-[#0B0E14] text-slate-100"
      onDragOver={(e) => {
        e.preventDefault();
      }}
      onDrop={(e) => {
        e.preventDefault();
        const file = e.dataTransfer.files?.[0];
        if (file) void handleOpenGuitarProFile(file);
      }}
    >
      <input
        ref={openFileInputRef}
        type="file"
        accept=".gp,.gp3,.gp4,.gp5,.gpx,.musicxml,.xml,.mid,.midi,.json,*/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleOpenGuitarProFile(file);
          e.target.value = '';
        }}
      />

      {/* Top Header Bar: 3-Zone Contract */}
      <header className="min-h-12 md:min-h-14 pt-safe shrink-0 px-2 sm:px-6 border-b border-slate-800/90 bg-[#0B0E14] flex items-center justify-between gap-1.5 sm:gap-6">
        {/* Zone 1: Brand Title */}
        <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0 shrink">
          <img
            src="/assets/aistudio/file_000000005d6c8210bc1ac8505d98142e_18e5b152.png"
            alt="RiffStudio"
            className="w-6 h-6 sm:w-7 sm:h-7 rounded-md object-cover shrink-0"
          />
          <span className="text-sm sm:text-base font-bold tracking-tight text-white whitespace-nowrap truncate">
            RiffStudio
          </span>
        </div>

        {/* Zone 2: Primary Navigation Links */}
        <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
          <button
            type="button"
            onClick={() => setView('editor')}
            className={`py-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
              view === 'editor'
                ? 'border-amber-400 text-white'
                : 'border-transparent text-slate-400 hover:text-slate-100'
            }`}
          >
            Editor Tab
          </button>
          <button
            type="button"
            onClick={() => setView('fretboard')}
            className={`py-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
              view === 'fretboard'
                ? 'border-amber-400 text-white'
                : 'border-transparent text-slate-400 hover:text-slate-100'
            }`}
          >
            Diapasón
          </button>
          <button
            type="button"
            onClick={() => setView('mixer')}
            className={`py-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
              view === 'mixer'
                ? 'border-amber-400 text-white'
                : 'border-transparent text-slate-400 hover:text-slate-100'
            }`}
          >
            Consola & IA
          </button>
          <button
            type="button"
            onClick={() => setView('library')}
            className={`py-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
              view === 'library'
                ? 'border-amber-400 text-white'
                : 'border-transparent text-slate-400 hover:text-slate-100'
            }`}
          >
            Proyectos
          </button>
        </nav>

        {/* Zone 3: Archivo Dropdown + PWA + Auth */}
        <div className="flex items-center gap-1 sm:gap-2 shrink-0">
          <div ref={fileMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setFileMenuOpen((v) => !v)}
              className={`flex items-center gap-1 sm:gap-1.5 px-2 sm:px-3.5 py-1.5 sm:py-2 min-h-[36px] sm:min-h-[40px] rounded-lg border text-[11px] sm:text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                fileMenuOpen
                  ? 'bg-amber-500 text-slate-950 border-amber-400'
                  : 'bg-[#151B2B] border-slate-700 hover:border-amber-500/60 text-slate-100'
              }`}
              title="Archivo: Nuevo, Abrir GP, Importar, Guardar, Guardar como (.gp) y Exportar"
            >
              <FileText className="w-3.5 h-3.5 shrink-0" />
              <span>Archivo</span>
              {hasUnsavedChanges && (
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" aria-hidden="true" />
              )}
              <ChevronDown className="w-3 h-3 sm:w-3.5 sm:h-3.5 opacity-80 shrink-0" />
            </button>

            {fileMenuOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-64 max-h-[75dvh] overflow-y-auto rounded-xl bg-[#161C2B] border border-slate-700 shadow-2xl p-1.5 z-50 space-y-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setFileMenuOpen(false);
                    handleCreateNewProject();
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-left text-xs text-slate-200 hover:bg-slate-800/80 transition-colors"
                >
                  <FilePlus2 className="w-4 h-4 text-sky-400 shrink-0" />
                  <span>Nuevo proyecto</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFileMenuOpen(false);
                    void handleOpenFileAction();
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-left text-xs text-slate-200 hover:bg-slate-800/80 transition-colors"
                >
                  <FolderOpen className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>Abrir / Importar (GP, XML, MIDI)...</span>
                </button>
                <div className="my-1 border-t border-slate-800" />
                <button
                  type="button"
                  disabled={isSavingProject}
                  onClick={() => {
                    setFileMenuOpen(false);
                    void handleSaveProject();
                  }}
                  className="w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-left text-xs text-slate-200 hover:bg-slate-800/80 disabled:opacity-40 transition-colors"
                >
                  <span className="flex items-center gap-2.5">
                    <Save className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>Guardar</span>
                  </span>
                  <span className="font-mono text-[10px] text-slate-500">Ctrl+S</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFileMenuOpen(false);
                    setIsSaveAsOpen(true);
                  }}
                  className="w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-left text-xs text-slate-200 hover:bg-slate-800/80 transition-colors"
                >
                  <span className="flex items-center gap-2.5">
                    <CopyPlus className="w-4 h-4 text-amber-400 shrink-0" />
                    <span>Guardar como...</span>
                  </span>
                  <span className="font-mono text-[10px] text-slate-500">Ctrl+⇧+S</span>
                </button>
                <div className="my-1 border-t border-slate-800" />
                <button
                  type="button"
                  onClick={() => {
                    setFileMenuOpen(false);
                    setIsExportOpen(true);
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-left text-xs font-semibold text-amber-300 hover:bg-amber-500/15 transition-colors"
                >
                  <Download className="w-4 h-4 shrink-0" />
                  <span>Exportar (GP, MIDI, MusicXML, WAV)...</span>
                </button>
              </div>
            )}
          </div>

          <PWAInstallButton />
          {user ? (
            <button
              type="button"
              onClick={() => void signOut(auth)}
              className="flex items-center gap-1.5 px-2 sm:px-3 py-1.5 sm:py-2 min-h-[36px] sm:min-h-[40px] rounded-lg border border-slate-700 hover:border-slate-500 text-[11px] sm:text-xs font-medium text-slate-200 whitespace-nowrap shrink-0"
              title={`Conectado como ${user.email || user.displayName || 'Usuario'}`}
            >
              <LogOut className="w-3.5 h-3.5 text-slate-400" />
              <span className="hidden lg:inline">Salir</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleSignIn()}
              className="flex items-center gap-1.5 px-2 sm:px-3 py-1.5 sm:py-2 min-h-[36px] sm:min-h-[40px] rounded-lg border border-slate-700 hover:border-slate-500 text-[11px] sm:text-xs font-medium text-slate-200 whitespace-nowrap shrink-0"
              title="Conectar cuenta Google para sincronización en la nube"
            >
              <LogIn className="w-3.5 h-3.5 text-amber-400" />
              <span className="hidden sm:inline">Nube</span>
            </button>
          )}
        </div>
      </header>

      {/* Studio Transport & Project Metadata Ribbon (single swipeable line on narrow viewports) */}
      <div
        ref={tempoPopoverRef}
        className="relative shrink-0 border-b border-slate-800/80 bg-[#111520]"
      >
        <div className="px-3 sm:px-6 py-1.5 flex items-center gap-2.5 overflow-x-auto">
          {/* Project Title, Display Mode Selector & Sync Indicator */}
          <div className="flex items-center gap-2.5 shrink-0">
            <input
              type="text"
              value={activeProject.title}
              onChange={(e) =>
                mutateActiveProject((p) => ({ ...p, title: e.target.value.slice(0, 120) }), false)
              }
              className="bg-transparent border-b border-transparent focus:border-amber-500 text-sm font-semibold text-white outline-none w-28 sm:w-44 truncate"
              aria-label="Título del proyecto"
            />
            <select
              value={displayMode}
              onChange={(e) => setDisplayMode(e.target.value as DisplayNotationMode)}
              className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[#0B0E14] border border-slate-700 hover:border-amber-500/60 focus:border-amber-500 text-xs font-medium text-amber-300 outline-none cursor-pointer shrink-0"
              title="Elegir vista: Tablatura, Partitura o Tab + Partitura"
              aria-label="Modo de vista de notación"
            >
              <option value="tab">Tablatura</option>
              <option value="score">Partitura</option>
              <option value="both">Tab + Partitura</option>
            </select>
            <div className="hidden lg:flex items-center gap-2 text-xs text-slate-400">
              <button
                type="button"
                onClick={() => {
                  setView('editor');
                  setInspectorTab('track');
                  setInspectorOpen(true);
                }}
                className="hover:text-amber-300 transition-colors font-medium whitespace-nowrap"
                title="Cambiar tonalidad de la obra"
              >
                {activeProject.keySignature}
              </button>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={() => {
                  setView('editor');
                  setInspectorTab('measure');
                  setInspectorOpen(true);
                }}
                className="hover:text-amber-300 transition-colors font-mono font-semibold whitespace-nowrap"
                title="Cambiar tipo de compás"
              >
                {activeProject.timeSignature.numerator}/{activeProject.timeSignature.denominator}
              </button>
              <span aria-hidden="true">·</span>
              <span className="flex items-center gap-1 whitespace-nowrap">
                {isOnline ? (
                  <Cloud className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <CloudOff className="w-3.5 h-3.5 text-amber-400" />
                )}
                <span>{isOnline ? cloudStatusText : 'Modo Offline Robusto'}</span>
              </span>
            </div>
          </div>

          {/* Transport Controls */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 ml-auto">
            <button
              type="button"
              onClick={goToStart}
              className="min-w-[40px] min-h-[40px] px-2 rounded-lg border border-slate-700 hover:border-amber-500/60 flex items-center justify-center gap-1 text-slate-300 hover:text-amber-300 transition-colors shrink-0 whitespace-nowrap"
              title="Ir al principio (Compás 1 · Tecla Inicio)"
              aria-label="Ir al principio"
            >
              <SkipBack className="w-4 h-4" />
              <span className="hidden lg:inline text-[11px] font-medium">Inicio</span>
            </button>

            <button
              type="button"
              onClick={togglePlay}
              className={`min-w-[44px] min-h-[40px] px-3.5 rounded-lg flex items-center justify-center gap-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                isPlaying
                  ? 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                  : 'bg-amber-500 text-slate-950 hover:bg-amber-400'
              }`}
              title={`Reproducir desde compás ${cursor.measureIndex + 1}, pulso ${cursor.beatIndex + 1} / Pausar (Espacio)`}
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              <span className="hidden sm:inline">{isPlaying ? 'Pausa' : 'Reproducir'}</span>
              {!isPlaying && (cursor.measureIndex > 0 || cursor.beatIndex > 0) && (
                <span className="hidden md:inline font-mono text-[10px] opacity-80">
                  C.{cursor.measureIndex + 1}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => audioEngine.stop(true)}
              className="min-w-[40px] min-h-[40px] rounded-lg border border-slate-700 hover:border-slate-500 flex items-center justify-center text-slate-300 hover:text-white shrink-0"
              title="Detener"
            >
              <Square className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setLoopEnabled((v) => !v)}
              className={`min-w-[40px] min-h-[40px] px-2.5 rounded-lg border flex items-center justify-center gap-1 text-xs font-medium transition-colors shrink-0 ${
                loopEnabled
                  ? 'bg-amber-500/20 border-amber-500/70 text-amber-300'
                  : 'border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
              title="Repetir compás activo en bucle"
            >
              <Repeat className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setMetronomeEnabled((v) => !v)}
              className={`min-w-[40px] min-h-[40px] px-2.5 rounded-lg border flex items-center justify-center transition-colors shrink-0 ${
                metronomeEnabled
                  ? 'bg-emerald-500 text-slate-950 border-emerald-400 hover:bg-emerald-400'
                  : 'bg-[#0B0E14] border-slate-700 text-slate-300 hover:text-white hover:border-slate-500'
              }`}
              title={metronomeEnabled ? 'Desactivar metrónomo' : 'Activar metrónomo'}
              aria-label={metronomeEnabled ? 'Desactivar metrónomo' : 'Activar metrónomo'}
              aria-pressed={metronomeEnabled}
            >
              <MetronomeSvgIcon className="w-4 h-4 shrink-0" />
            </button>

            {/* Keyboard-Editable Tempo BPM Trigger */}
            <div className="shrink-0">
              <div className="flex items-center gap-0.5 px-1.5 min-h-[40px] rounded-lg bg-[#0B0E14] border border-slate-800 focus-within:border-amber-500 transition-colors">
              <button
                type="button"
                onClick={() => {
                  const next = Math.max(30, effectiveCursorTempo - 2);
                  setBpmDraft(String(next));
                  setMeasureTempo(next, tempoScope);
                }}
                className="text-slate-400 hover:text-white min-w-[26px] min-h-[34px] flex items-center justify-center text-sm font-mono rounded hover:bg-slate-800/70"
                title="Bajar tempo 2 BPM"
                aria-label="Bajar tempo"
              >
                -
              </button>
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                value={bpmDraft}
                onChange={(e) => {
                  const digits = e.target.value.replace(/[^0-9]/g, '').slice(0, 3);
                  setBpmDraft(digits);
                }}
                onFocus={(e) => {
                  e.currentTarget.select();
                }}
                onBlur={() => {
                  const parsed = parseInt(bpmDraft, 10);
                  if (Number.isNaN(parsed)) {
                    setBpmDraft(String(effectiveCursorTempo));
                    return;
                  }
                  const clamped = Math.max(30, Math.min(300, parsed));
                  setBpmDraft(String(clamped));
                  if (clamped !== effectiveCursorTempo) {
                    setMeasureTempo(clamped, tempoScope);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    const parsed = parseInt(bpmDraft, 10);
                    const clamped = Math.max(
                      30,
                      Math.min(300, Number.isNaN(parsed) ? effectiveCursorTempo : parsed)
                    );
                    setBpmDraft(String(clamped));
                    setMeasureTempo(clamped, tempoScope);
                    e.currentTarget.blur();
                  } else if (e.key === 'Escape') {
                    setBpmDraft(String(effectiveCursorTempo));
                    e.currentTarget.blur();
                  }
                }}
                className="w-11 bg-transparent font-mono text-xs font-bold text-amber-400 text-center outline-none"
                title="Escribe el tempo BPM y pulsa Enter"
                aria-label="Tempo BPM"
              />
              <button
                type="button"
                onClick={() => setTempoPopoverOpen((v) => !v)}
                className="flex items-center gap-0.5 px-1 min-h-[34px] rounded hover:bg-slate-800/70 text-[10px] font-mono text-slate-400 hover:text-amber-300"
                title="Elegir alcance del cambio de tempo (hasta siguiente marca o hasta el final)"
              >
                <span>BPM</span>
                <ChevronDown className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => {
                  const next = Math.min(300, effectiveCursorTempo + 2);
                  setBpmDraft(String(next));
                  setMeasureTempo(next, tempoScope);
                }}
                className="text-slate-400 hover:text-white min-w-[26px] min-h-[34px] flex items-center justify-center text-sm font-mono rounded hover:bg-slate-800/70"
                title="Subir tempo 2 BPM"
                aria-label="Subir tempo"
              >
                +
              </button>
              </div>
            </div>

            {/* Icon-only Unlimited Undo / Redo */}
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleUndo}
                disabled={historyCounts.undo === 0}
                className="min-w-[40px] min-h-[40px] px-2.5 flex items-center justify-center rounded-lg border border-slate-600/80 bg-[#151B2B] text-slate-100 hover:text-white hover:border-amber-500/60 disabled:opacity-35 transition-colors shrink-0"
                title={`Deshacer último cambio (Ctrl+Z) · ${historyCounts.undo} en historial`}
                aria-label="Deshacer"
              >
                <Undo2 className="w-4 h-4 text-amber-400 shrink-0" />
              </button>
              <button
                type="button"
                onClick={handleRedo}
                disabled={historyCounts.redo === 0}
                className="min-w-[40px] min-h-[40px] px-2.5 flex items-center justify-center rounded-lg border border-slate-600/80 bg-[#151B2B] text-slate-100 hover:text-white hover:border-amber-500/60 disabled:opacity-35 transition-colors shrink-0"
                title={`Rehacer cambio deshecho (Ctrl+Y) · ${historyCounts.redo} disponibles`}
                aria-label="Rehacer"
              >
                <Redo2 className="w-4 h-4 text-sky-400 shrink-0" />
              </button>
            </div>

            <div className="hidden md:flex items-center gap-1.5 pl-1 shrink-0" title="Nivel Master">
              <Volume2 className="w-3.5 h-3.5 text-slate-400" />
              <div className="w-16 h-2 rounded-full bg-slate-800 overflow-hidden">
                <div
                  ref={peakBarRef}
                  className="h-full bg-gradient-to-r from-emerald-500 via-amber-400 to-rose-500 transition-[width] duration-75"
                  style={{ width: '0%' }}
                />
              </div>
            </div>
          </div>
        </div>

        {/* Tempo Scope Popover (kept outside overflow-x-auto so it never clips) */}
        {tempoPopoverOpen && (
          <div className="fixed inset-x-3 top-28 sm:inset-x-auto sm:absolute sm:right-6 sm:top-full sm:mt-1.5 sm:w-[310px] max-h-[72dvh] overflow-y-auto rounded-xl bg-[#161C2B] border border-slate-700 shadow-2xl p-3 z-50 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                Tempo desde compás #{cursor.measureIndex + 1}
              </span>
              <button
                type="button"
                onClick={() => setTempoPopoverOpen(false)}
                className="p-1 text-slate-400 hover:text-white"
                aria-label="Cerrar selector de tempo"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="space-y-1.5">
              <span className="block text-[11px] text-slate-400">
                ¿Dónde aplicar este cambio de tempo?
              </span>
              <div className="grid grid-cols-2 gap-1.5">
                {[
                  { id: 'until_next' as const, label: 'Hasta la siguiente marca' },
                  { id: 'to_end' as const, label: 'Hasta el final' },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setTempoScope(opt.id)}
                    className={`min-h-[36px] px-2 py-1.5 rounded-lg border text-[11px] font-medium text-center transition-colors ${
                      tempoScope === opt.id
                        ? 'bg-sky-500/20 border-sky-500 text-sky-200'
                        : 'bg-[#0B0E14] border-slate-800 text-slate-300 hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  const next = Math.max(30, effectiveCursorTempo - 10);
                  setBpmDraft(String(next));
                  setMeasureTempo(next, tempoScope);
                }}
                className="min-h-[38px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-700 text-slate-200 font-mono text-xs"
              >
                -10
              </button>
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                value={bpmDraft}
                onChange={(e) => {
                  const digits = e.target.value.replace(/[^0-9]/g, '').slice(0, 3);
                  setBpmDraft(digits);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    const parsed = parseInt(bpmDraft, 10);
                    const clamped = Math.max(
                      30,
                      Math.min(300, Number.isNaN(parsed) ? effectiveCursorTempo : parsed)
                    );
                    setBpmDraft(String(clamped));
                    setMeasureTempo(clamped, tempoScope);
                    setTempoPopoverOpen(false);
                  }
                }}
                className="flex-1 min-w-0 min-h-[38px] px-2 rounded-lg bg-[#0B0E14] border border-slate-700 focus:border-amber-500 font-mono text-sm font-bold text-amber-400 text-center outline-none"
                aria-label="Nuevo tempo BPM"
              />
              <button
                type="button"
                onClick={() => {
                  const next = Math.min(300, effectiveCursorTempo + 10);
                  setBpmDraft(String(next));
                  setMeasureTempo(next, tempoScope);
                }}
                className="min-h-[38px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-700 text-slate-200 font-mono text-xs"
              >
                +10
              </button>
              <button
                type="button"
                onClick={() => {
                  const parsed = parseInt(bpmDraft, 10);
                  const clamped = Math.max(
                    30,
                    Math.min(300, Number.isNaN(parsed) ? effectiveCursorTempo : parsed)
                  );
                  setBpmDraft(String(clamped));
                  setMeasureTempo(clamped, tempoScope);
                  setTempoPopoverOpen(false);
                }}
                className="min-h-[38px] px-3 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs"
              >
                Aplicar
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {[80, 100, 120, 140, 165, 190].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => {
                    setBpmDraft(String(preset));
                    setMeasureTempo(preset, tempoScope);
                  }}
                  className={`px-2 py-1 rounded-md font-mono text-[11px] border ${
                    effectiveCursorTempo === preset
                      ? 'bg-amber-500/20 border-amber-500 text-amber-300'
                      : 'bg-[#0B0E14] border-slate-800 text-slate-300 hover:border-slate-600'
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {importStatus && (
        <div
          className={`shrink-0 px-3 sm:px-6 py-1.5 text-xs flex items-center justify-between gap-2 border-b ${
            importStatus.type === 'error'
              ? 'bg-rose-500/15 border-rose-500/30 text-rose-200'
              : 'bg-emerald-500/15 border-emerald-500/30 text-emerald-200'
          }`}
        >
          <span className="truncate">{importStatus.text}</span>
          <button
            type="button"
            onClick={() => setImportStatus(null)}
            className="p-1 text-current opacity-80 hover:opacity-100 shrink-0"
            aria-label="Cerrar aviso"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main Content Area */}
      {view === 'editor' && (
        <div className="flex-1 min-h-0 flex flex-col">
          {/* Track Selector Strip */}
          <div className="shrink-0 px-3 sm:px-6 py-2 bg-[#0E121B] border-b border-slate-800/80 flex items-center gap-2">
            <div className="flex-1 min-w-0 flex items-center gap-2 overflow-x-auto">
              {activeProject.tracks.map((trk, idx) => {
                const isSelected = idx === cursor.trackIndex;
                return (
                  <button
                    key={trk.id}
                    type="button"
                    onClick={() => selectTrack(idx)}
                    className={`flex items-center gap-2 px-3 py-1.5 min-h-[36px] rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      isSelected
                        ? 'bg-[#1A2133] border-amber-500/70 text-white'
                        : 'bg-transparent border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <span
                      className="w-2 h-2 rounded-sm shrink-0"
                      style={{ backgroundColor: trk.color }}
                    />
                    <span>{trk.name}</span>
                    {trk.muted && <span className="font-mono text-[10px] text-rose-400">M</span>}
                    {trk.solo && <span className="font-mono text-[10px] text-amber-400">S</span>}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => setIsAiTrackOpen(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] rounded-lg border border-amber-500/50 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              <Sparkles className="w-3.5 h-3.5" />
              + Pista IA
            </button>
          </div>

          {/* Compact Grouped Dropdown Toolbar */}
          {(() => {
            const currentDur = activeBeat?.duration || '4';
            const currentTuplet = activeBeat ? getEffectiveTuplet(activeBeat) : null;
            const currentDyn =
              (activeBeat?.dynamicMark
                ? DYNAMIC_MARK_OPTIONS.find((d) => d.mark === activeBeat.dynamicMark)
                : undefined) ||
              DYNAMIC_MARK_OPTIONS.slice(0, 8).reduce((best, item) => {
                const v = activeNote?.velocity ?? 88;
                return Math.abs(item.velocity - v) < Math.abs(best.velocity - v) ? item : best;
              }, DYNAMIC_MARK_OPTIONS[4]);
            const exprBadge =
              activeBeat?.dynamicChange === 'crescendo'
                ? 'cresc.'
                : activeBeat?.dynamicChange === 'diminuendo'
                ? 'dim.'
                : activeBeat?.tempoMarking === 'accelerando'
                ? 'accel.'
                : activeBeat?.tempoMarking === 'ritardando'
                ? 'rit.'
                : activeBeat?.tempoMarking === 'a_tempo'
                ? 'a tempo'
                : activeBeat?.tempoMarking === 'fermata'
                ? '𝄐'
                : null;
            const activeMeasure =
              activeTrack.measures[cursor.measureIndex] || activeTrack.measures[0];
            const activeTs = activeMeasure?.timeSignature || activeProject.timeSignature;
            const activeTechniquesCount = [
              activeNote?.tie,
              activeNote?.palmMute,
              activeNote?.hammerOn,
              activeNote?.pullOff,
              activeNote?.slide,
              activeNote?.slideIn,
              activeNote?.slideOut,
              activeNote?.bend,
              activeNote?.vibrato,
              activeNote?.wideVibrato,
              activeNote?.harmonic,
              activeNote?.pinchHarmonic,
              activeNote?.tap,
              activeNote?.letRing,
              activeNote?.staccato,
              activeNote?.dead,
              activeNote?.ghost,
              activeNote?.accent,
              activeNote?.heavyAccent,
              activeNote?.trill,
              activeNote?.tremolo,
              activeNote?.fadeIn,
              activeNote?.whammy,
              activeNote?.slap,
              activeNote?.pop,
              activeNote?.pickStroke,
              activeBeat?.brush,
            ].filter(Boolean).length;

            const toggleMenu = (menu: ToolbarMenu) =>
              setOpenToolbarMenu((prev) => (prev === menu ? null : menu));

            return (
              <div
                ref={toolbarRef}
                className="relative shrink-0 bg-[#121723] border-b border-slate-800/80"
              >
                <div className="px-3 sm:px-6 py-1.5 flex items-center gap-1.5 sm:gap-2 overflow-x-auto">
                  <div className="flex items-center gap-1.5 shrink-0">
                    {/* Notación Dropdown Trigger */}
                    <button
                      type="button"
                      onClick={() => toggleMenu('notation')}
                      className={`min-h-[36px] px-2.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                        openToolbarMenu === 'notation'
                          ? 'bg-amber-500 text-slate-950 border-amber-400 font-semibold'
                          : 'bg-[#0B0E14] border-slate-800 hover:border-slate-600 text-slate-100'
                      }`}
                      title="Elegir entre todas las figuras de nota, puntillos y silencio"
                    >
                      <NoteFigureIcon duration={currentDur} className="w-4 h-4 shrink-0" />
                      <span>Notación</span>
                      <span className="text-[11px] opacity-80 hidden sm:inline">
                        · {DURATION_NAMES_ES[currentDur]}
                      </span>
                      <ChevronDown className="w-3.5 h-3.5 opacity-75" />
                    </button>

                    {/* Divisiones Dropdown Trigger */}
                    <button
                      type="button"
                      onClick={() => toggleMenu('divisions')}
                      className={`min-h-[36px] px-2.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                        openToolbarMenu === 'divisions'
                          ? 'bg-sky-500 text-slate-950 border-sky-400 font-semibold'
                          : currentTuplet
                          ? 'bg-sky-500/15 border-sky-500/70 text-sky-300'
                          : 'bg-[#0B0E14] border-slate-800 hover:border-slate-600 text-slate-200'
                      }`}
                      title="Elegir divisiones rítmicas (dosillo, tresillo, cuatrillo, quintillo, seisillo...)"
                    >
                      <TupletFigureIcon number={currentTuplet?.actual ?? 3} className="w-4 h-3.5 shrink-0" />
                      <span>Divisiones</span>
                      {currentTuplet && (
                        <span className="font-mono text-[11px] font-bold">
                          {currentTuplet.actual}:{currentTuplet.normal}
                        </span>
                      )}
                      <ChevronDown className="w-3.5 h-3.5 opacity-75" />
                    </button>

                    {/* Dinámicas Dropdown Trigger */}
                    <button
                      type="button"
                      onClick={() => toggleMenu('dynamics')}
                      className={`min-h-[36px] px-2.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                        openToolbarMenu === 'dynamics'
                          ? 'bg-amber-500 text-slate-950 border-amber-400 font-semibold'
                          : 'bg-[#0B0E14] border-slate-800 hover:border-slate-600 text-slate-200'
                      }`}
                      title="Dinámicas, crescendo, diminuendo, accelerando, ritardando y calderón"
                    >
                      <span>Dinámicas</span>
                      <span className="font-mono italic font-bold text-amber-400 text-[11px] px-1 rounded bg-slate-900/70">
                        {currentDyn.mark}
                      </span>
                      {exprBadge && (
                        <span className="font-mono italic text-[10px] text-sky-300">
                          {exprBadge}
                        </span>
                      )}
                      <ChevronDown className="w-3.5 h-3.5 opacity-75" />
                    </button>

                    {/* Técnicas Dropdown Trigger */}
                    <button
                      type="button"
                      onClick={() => toggleMenu('techniques')}
                      className={`min-h-[36px] px-2.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                        openToolbarMenu === 'techniques'
                          ? 'bg-amber-500 text-slate-950 border-amber-400 font-semibold'
                          : activeTechniquesCount > 0
                          ? 'bg-amber-500/20 border-amber-500/70 text-amber-300 hover:border-amber-400 font-semibold'
                          : 'bg-[#0B0E14] border-slate-800 hover:border-slate-600 text-slate-200'
                      }`}
                      title="Articulaciones y técnicas de ejecución"
                    >
                      <span>Técnicas</span>
                      {activeTechniquesCount > 0 && (
                        <span
                          className={`font-mono text-[10px] font-bold px-1.5 py-0.5 rounded ${
                            openToolbarMenu === 'techniques'
                              ? 'bg-slate-950/20 text-slate-950'
                              : 'bg-amber-500/30 text-amber-200'
                          }`}
                        >
                          {activeTechniquesCount}
                        </span>
                      )}
                      <ChevronDown className="w-3.5 h-3.5 opacity-75" />
                    </button>

                    {/* Acordes Dropdown Trigger */}
                    <button
                      type="button"
                      onClick={() => toggleMenu('chords')}
                      className={`min-h-[36px] px-2.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                        openToolbarMenu === 'chords'
                          ? 'bg-amber-500 text-slate-950 border-amber-400 font-semibold'
                          : 'bg-[#0B0E14] border-slate-800 hover:border-slate-600 text-slate-200'
                      }`}
                      title="Insertar acorde en el pulso actual"
                    >
                      <span>Acordes</span>
                      {activeBeat?.chordName && (
                        <span className="font-mono text-[11px] font-bold text-amber-400">
                          {activeBeat.chordName}
                        </span>
                      )}
                      <ChevronDown className="w-3.5 h-3.5 opacity-75" />
                    </button>

                    {/* Compás Dropdown Trigger */}
                    <button
                      type="button"
                      onClick={() => toggleMenu('measure')}
                      className={`min-h-[36px] px-2.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                        openToolbarMenu === 'measure'
                          ? 'bg-amber-500 text-slate-950 border-amber-400 font-semibold'
                          : 'bg-[#0B0E14] border-slate-800 hover:border-slate-600 text-slate-200'
                      }`}
                      title="Métrica, duración y acciones de compás"
                    >
                      <span>Compás</span>
                      <span className="font-mono text-[11px] font-semibold text-amber-300">
                        {activeTs.numerator}/{activeTs.denominator}
                      </span>
                      <ChevronDown className="w-3.5 h-3.5 opacity-75" />
                    </button>
                  </div>

                  {/* Right utility controls: Zoom + Fretboard + Inspector */}
                  <div className="flex items-center gap-1.5 shrink-0 ml-auto pl-2">
                    <div className="hidden lg:flex items-center gap-1.5 pl-2">
                      <ZoomIn className="w-3.5 h-3.5 text-slate-400" />
                      <input
                        type="range"
                        min={55}
                        max={240}
                        value={zoom}
                        onChange={(e) => setZoom(Number(e.target.value))}
                        className="w-20 accent-amber-500"
                        aria-label="Zoom de tablatura"
                      />
                      <span className="font-mono text-[11px] text-slate-400 w-9">{zoom}%</span>
                    </div>

                    <button
                      type="button"
                      onClick={() => setShowFretboardDock((v) => !v)}
                      className="hidden md:flex min-h-[36px] px-2.5 rounded-md bg-[#0B0E14] border border-slate-800 hover:border-slate-600 text-xs text-slate-300 items-center whitespace-nowrap shrink-0"
                    >
                      {showFretboardDock ? 'Ocultar Diapasón' : 'Ver Diapasón'}
                    </button>

                    <button
                      type="button"
                      onClick={() => setInspectorOpen((v) => !v)}
                      className={`min-h-[36px] px-3 rounded-md border text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                        inspectorOpen
                          ? 'bg-amber-500 text-slate-950 border-amber-400'
                          : 'bg-[#0B0E14] border-slate-700 hover:border-amber-500/60 text-amber-300'
                      }`}
                      title="Abrir Inspector completo (tipo de compás, notas, afinación, repeticiones, pistas)"
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5" />
                      <span>Inspector</span>
                    </button>
                  </div>
                </div>

                {/* Popover Menu Panels (responsive & scrollable on portrait mobile screens) */}
                {openToolbarMenu === 'notation' && (
                  <div className="fixed inset-x-3 bottom-16 sm:bottom-auto sm:inset-x-auto sm:absolute sm:top-full sm:left-6 sm:mt-1.5 sm:w-[390px] max-h-[68dvh] overflow-y-auto rounded-xl bg-[#161C2B] border border-slate-700 shadow-2xl p-3 z-50 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                        Todas las Figuras Musicales
                      </span>
                      <button
                        type="button"
                        onClick={() => setOpenToolbarMenu(null)}
                        className="p-1 text-slate-400 hover:text-white"
                        aria-label="Cerrar menú Notación"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {DURATION_OPTIONS.map((d) => {
                        const active = currentDur === d.value;
                        return (
                          <button
                            key={d.value}
                            type="button"
                            onClick={() => setBeatDuration(d.value)}
                            className={`flex items-center gap-2 px-2.5 py-2 min-h-[40px] rounded-lg border text-xs font-medium transition-colors ${
                              active
                                ? 'bg-amber-500 text-slate-950 border-amber-400 font-semibold'
                                : 'bg-[#0B0E14] border-slate-800 text-slate-200 hover:border-slate-600'
                            }`}
                          >
                            <NoteFigureIcon duration={d.value} className="w-5 h-5 shrink-0" />
                            <span className="truncate">{d.label}</span>
                          </button>
                        );
                      })}
                    </div>
                    <div className="pt-2 border-t border-slate-800 grid grid-cols-3 gap-1.5">
                      <button
                        type="button"
                        onClick={() => toggleBeatFlag('dotted')}
                        className={`flex items-center justify-center gap-1.5 min-h-[40px] px-2 rounded-lg border text-xs font-semibold ${
                          activeBeat?.dotted
                            ? 'bg-amber-500/20 border-amber-500 text-amber-300'
                            : 'bg-[#0B0E14] border-slate-800 text-slate-300 hover:text-white'
                        }`}
                      >
                        <span className="text-base leading-none">•</span>
                        <span>Puntillo</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleBeatFlag('doubleDotted')}
                        className={`flex items-center justify-center gap-1.5 min-h-[40px] px-2 rounded-lg border text-xs font-semibold ${
                          activeBeat?.doubleDotted
                            ? 'bg-amber-500/20 border-amber-500 text-amber-300'
                            : 'bg-[#0B0E14] border-slate-800 text-slate-300 hover:text-white'
                        }`}
                      >
                        <span className="text-base leading-none">••</span>
                        <span>Doble punt.</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleBeatFlag('isRest')}
                        className={`flex items-center justify-center gap-1.5 min-h-[40px] px-2 rounded-lg border text-xs font-semibold ${
                          activeBeat?.isRest
                            ? 'bg-slate-700 border-slate-500 text-white'
                            : 'bg-[#0B0E14] border-slate-800 text-slate-300 hover:text-white'
                        }`}
                      >
                        <RestFigureIcon className="w-4 h-4 shrink-0" />
                        <span>Silencio</span>
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => insertBeatAtCursor('after')}
                        className="flex items-center justify-center gap-1.5 min-h-[38px] px-2 rounded-lg border bg-[#0B0E14] border-slate-800 hover:border-slate-600 text-xs font-medium text-slate-200"
                      >
                        <Plus className="w-3.5 h-3.5 text-amber-400" />
                        <span>Añadir pulso</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteCurrentBeat('stay')}
                        disabled={activeMeasure.beats.length <= 1}
                        className="flex items-center justify-center gap-1.5 min-h-[38px] px-2 rounded-lg border bg-rose-500/10 border-rose-500/30 hover:border-rose-500/60 text-xs font-medium text-rose-300 disabled:opacity-35"
                        title={
                          activeMeasure.beats.length <= 1
                            ? 'El compás necesita al menos 1 pulso'
                            : 'Eliminar este silencio o pulso del compás (Supr / Retroceso)'
                        }
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{activeBeat?.isRest ? 'Borrar silencio' : 'Borrar pulso'}</span>
                      </button>
                    </div>
                  </div>
                )}

                {openToolbarMenu === 'divisions' && (
                  <div className="fixed inset-x-3 bottom-16 sm:bottom-auto sm:inset-x-auto sm:absolute sm:top-full sm:left-24 sm:mt-1.5 sm:w-[390px] max-h-[68dvh] overflow-y-auto rounded-xl bg-[#161C2B] border border-slate-700 shadow-2xl p-3 z-50 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                        Divisiones Irregulares (Tuplets)
                      </span>
                      <button
                        type="button"
                        onClick={() => setOpenToolbarMenu(null)}
                        className="p-1 text-slate-400 hover:text-white"
                        aria-label="Cerrar menú Divisiones"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {ALL_TUPLET_OPTIONS.map((opt) => {
                        const isMatch =
                          (!opt.tuplet && !currentTuplet) ||
                          (opt.tuplet &&
                            currentTuplet &&
                            opt.tuplet.actual === currentTuplet.actual &&
                            opt.tuplet.normal === currentTuplet.normal);
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => {
                              setBeatTuplet(opt.tuplet);
                              setOpenToolbarMenu(null);
                            }}
                            className={`flex items-center gap-2 px-2.5 py-2 min-h-[40px] rounded-lg border text-xs font-medium transition-colors ${
                              isMatch
                                ? 'bg-sky-500 text-slate-950 border-sky-400 font-semibold'
                                : 'bg-[#0B0E14] border-slate-800 text-slate-200 hover:border-slate-600'
                            }`}
                            title={opt.label}
                          >
                            {opt.tuplet ? (
                              <TupletFigureIcon number={opt.tuplet.actual} className="w-5 h-4 shrink-0" />
                            ) : (
                              <span className="font-mono text-[11px] font-bold shrink-0">1:1</span>
                            )}
                            <span className="truncate">{opt.label.split(' ')[0]}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {openToolbarMenu === 'dynamics' && (
                  <div className="fixed inset-x-3 bottom-16 sm:bottom-auto sm:inset-x-auto sm:absolute sm:top-full sm:left-40 sm:mt-1.5 sm:w-[410px] max-h-[68dvh] overflow-y-auto rounded-xl bg-[#161C2B] border border-slate-700 shadow-2xl p-3 z-50 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                        Dinámicas, Reguladores y Tempo
                      </span>
                      <button
                        type="button"
                        onClick={() => setOpenToolbarMenu(null)}
                        className="p-1 text-slate-400 hover:text-white"
                        aria-label="Cerrar menú Dinámicas"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="grid grid-cols-5 gap-1.5">
                      {DYNAMIC_MARK_OPTIONS.map((dyn) => {
                        const isMatch =
                          activeBeat?.dynamicMark === dyn.mark ||
                          (!activeBeat?.dynamicMark && currentDyn.mark === dyn.mark);
                        return (
                          <button
                            key={dyn.mark}
                            type="button"
                            onClick={() => {
                              setBeatDynamicMark(
                                activeBeat?.dynamicMark === dyn.mark ? null : dyn.mark
                              );
                            }}
                            className={`py-2 px-1.5 rounded-lg border text-center transition-colors ${
                              isMatch
                                ? 'bg-amber-500 text-slate-950 border-amber-400'
                                : 'bg-[#0B0E14] border-slate-800 text-slate-200 hover:border-slate-600'
                            }`}
                            title={`${dyn.label} (intensidad ${dyn.velocity})`}
                          >
                            <div className="font-mono italic text-sm font-bold">{dyn.mark}</div>
                            <div className="text-[9px] opacity-75 truncate">{dyn.label.split(' ')[0]}</div>
                          </button>
                        );
                      })}
                    </div>

                    <div className="pt-2 border-t border-slate-800 space-y-2">
                      <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                        Reguladores de intensidad (Crescendo / Diminuendo)
                      </span>
                      <div className="grid grid-cols-2 gap-1.5">
                        {DYNAMIC_CHANGE_OPTIONS.map((dc) => {
                          const active = activeBeat?.dynamicChange === dc.change;
                          return (
                            <button
                              key={dc.change}
                              type="button"
                              onClick={() => {
                                if (active) {
                                  setBeatDynamicChange(null);
                                } else {
                                  updateCurrentBeatProps({
                                    dynamicChange: dc.change,
                                    dynamicChangeBeats: activeBeat?.dynamicChangeBeats || 4,
                                    dynamicTargetMark:
                                      activeBeat?.dynamicTargetMark ?? (dc.change === 'crescendo' ? 'ff' : 'pp'),
                                    dynamicTargetVelocity:
                                      activeBeat?.dynamicTargetVelocity ?? (dc.change === 'crescendo' ? 116 : 38),
                                  });
                                }
                              }}
                              className={`min-h-[38px] px-2.5 rounded-lg border text-xs font-medium text-left flex items-center justify-between transition-colors ${
                                active
                                  ? 'bg-amber-500/20 border-amber-500 text-amber-200 font-semibold'
                                  : 'bg-[#0B0E14] border-slate-800 text-slate-200 hover:border-slate-600'
                              }`}
                            >
                              <span className="truncate">{dc.label.split(' ')[0]}</span>
                              <span className="font-mono italic text-amber-400 font-bold">{dc.symbol}</span>
                            </button>
                          );
                        })}
                      </div>

                      {activeBeat?.dynamicChange && (
                        <div className="p-2.5 rounded-lg bg-[#0B0E14] border border-amber-500/40 space-y-2">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="text-amber-300 font-semibold">
                              Configurar {activeBeat.dynamicChange === 'crescendo' ? 'Aumentando' : 'Diminuendo'}
                            </span>
                            <span className="font-mono text-slate-400">
                              {activeBeat.dynamicChangeBeats || 4} notas → {activeBeat.dynamicTargetMark || `${activeBeat.dynamicTargetVelocity ?? 104}`}
                            </span>
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            <label className="space-y-1">
                              <span className="block text-[10px] text-slate-400">Durante (notas/pulsos)</span>
                              <BufferedNumberInput
                                value={activeBeat.dynamicChangeBeats || 4}
                                min={1}
                                max={32}
                                maxDigits={2}
                                fallback={4}
                                ariaLabel="Duración del regulador en notas o pulsos"
                                onCommit={(val) => updateCurrentBeatProps({ dynamicChangeBeats: val })}
                                className="w-full min-h-[34px] px-2 rounded bg-[#121723] border border-slate-700 focus:border-amber-500 font-mono text-xs text-center text-white outline-none"
                              />
                            </label>
                            <label className="space-y-1">
                              <span className="block text-[10px] text-slate-400">Volumen destino (20–127)</span>
                              <BufferedNumberInput
                                value={
                                  activeBeat.dynamicTargetVelocity ??
                                  (activeBeat.dynamicChange === 'crescendo' ? 116 : 38)
                                }
                                min={20}
                                max={127}
                                step={4}
                                maxDigits={3}
                                fallback={activeBeat.dynamicChange === 'crescendo' ? 116 : 38}
                                ariaLabel="Volumen destino entre 20 y 127"
                                onCommit={(val) =>
                                  updateCurrentBeatProps({
                                    dynamicTargetVelocity: val,
                                    dynamicTargetMark: null,
                                  })
                                }
                                className="w-full min-h-[34px] px-2 rounded bg-[#121723] border border-slate-700 focus:border-amber-500 font-mono text-xs text-center text-amber-300 outline-none"
                              />
                            </label>
                          </div>
                          <div className="grid grid-cols-4 gap-1">
                            {DYNAMIC_MARK_OPTIONS.slice(0, 8).map((dm) => (
                              <button
                                key={dm.mark}
                                type="button"
                                onClick={() =>
                                  updateCurrentBeatProps({
                                    dynamicTargetMark: dm.mark,
                                    dynamicTargetVelocity: dm.velocity,
                                  })
                                }
                                className={`min-h-[28px] rounded border font-mono italic text-[11px] font-bold ${
                                  activeBeat.dynamicTargetMark === dm.mark
                                    ? 'bg-amber-500 text-slate-950 border-amber-400'
                                    : 'bg-[#121723] border-slate-800 text-slate-300 hover:border-slate-600'
                                }`}
                              >
                                {dm.mark}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="pt-2 border-t border-slate-800 space-y-2">
                      <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                        Variaciones de velocidad y articulación temporal
                      </span>
                      <div className="grid grid-cols-2 gap-1.5">
                        {TEMPO_MARKING_OPTIONS.map((tm) => {
                          const active = activeBeat?.tempoMarking === tm.marking;
                          return (
                            <button
                              key={tm.marking}
                              type="button"
                              onClick={() => {
                                if (active) {
                                  setBeatTempoMarking(null);
                                } else if (tm.marking === 'accelerando' || tm.marking === 'ritardando') {
                                  const defaultBpm =
                                    tm.marking === 'accelerando'
                                      ? Math.min(300, effectiveCursorTempo + 30)
                                      : Math.max(30, effectiveCursorTempo - 25);
                                  updateCurrentBeatProps({
                                    tempoMarking: tm.marking,
                                    tempoChangeBeats: activeBeat?.tempoChangeBeats || 4,
                                    tempoTargetBpm: activeBeat?.tempoTargetBpm || defaultBpm,
                                  });
                                } else {
                                  setBeatTempoMarking(tm.marking);
                                }
                              }}
                              className={`min-h-[38px] px-2.5 rounded-lg border text-xs font-medium text-left flex items-center justify-between transition-colors ${
                                active
                                  ? 'bg-sky-500/20 border-sky-500 text-sky-200 font-semibold'
                                  : 'bg-[#0B0E14] border-slate-800 text-slate-200 hover:border-slate-600'
                              }`}
                            >
                              <span className="truncate">{tm.label.split(' ')[0]}</span>
                              <span className="font-mono italic text-sky-300 font-bold">{tm.symbol}</span>
                            </button>
                          );
                        })}
                      </div>

                      {(activeBeat?.tempoMarking === 'accelerando' || activeBeat?.tempoMarking === 'ritardando') && (
                        <div className="p-2.5 rounded-lg bg-[#0B0E14] border border-sky-500/40 space-y-2">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="text-sky-300 font-semibold">
                              Configurar {activeBeat.tempoMarking === 'accelerando' ? 'Accelerando' : 'Ritardando'}
                            </span>
                            <span className="font-mono text-slate-400">
                              {activeBeat.tempoChangeBeats || 4} notas → {activeBeat.tempoTargetBpm || effectiveCursorTempo} BPM
                            </span>
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            <label className="space-y-1">
                              <span className="block text-[10px] text-slate-400">Durante (notas/pulsos)</span>
                              <BufferedNumberInput
                                value={activeBeat.tempoChangeBeats || 4}
                                min={1}
                                max={32}
                                maxDigits={2}
                                fallback={4}
                                ariaLabel="Duración del cambio de tempo en notas o pulsos"
                                onCommit={(val) => updateCurrentBeatProps({ tempoChangeBeats: val })}
                                className="w-full min-h-[34px] px-2 rounded bg-[#121723] border border-slate-700 focus:border-sky-500 font-mono text-xs text-center text-white outline-none"
                              />
                            </label>
                            <label className="space-y-1">
                              <span className="block text-[10px] text-slate-400">Tempo destino (BPM)</span>
                              <BufferedNumberInput
                                value={activeBeat.tempoTargetBpm || effectiveCursorTempo}
                                min={30}
                                max={300}
                                step={5}
                                maxDigits={3}
                                fallback={effectiveCursorTempo}
                                ariaLabel="Tempo destino en BPM"
                                onCommit={(val) => updateCurrentBeatProps({ tempoTargetBpm: val })}
                                className="w-full min-h-[34px] px-2 rounded bg-[#121723] border border-slate-700 focus:border-sky-500 font-mono text-xs text-center text-sky-300 outline-none"
                              />
                            </label>
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2 pt-1">
                      {(activeBeat?.dynamicMark || activeBeat?.dynamicChange || activeBeat?.tempoMarking) && (
                        <button
                          type="button"
                          onClick={() => {
                            updateCurrentBeatProps({
                              dynamicMark: null,
                              dynamicChange: null,
                              dynamicChangeBeats: undefined,
                              dynamicTargetMark: null,
                              dynamicTargetVelocity: undefined,
                              tempoMarking: null,
                              tempoChangeBeats: undefined,
                              tempoTargetBpm: undefined,
                            });
                          }}
                          className="flex-1 min-h-[34px] rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 font-medium"
                        >
                          Limpiar marcas
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setOpenToolbarMenu(null)}
                        className="flex-1 min-h-[34px] rounded-lg bg-amber-500 hover:bg-amber-400 text-xs text-slate-950 font-semibold"
                      >
                        Aplicar y cerrar
                      </button>
                    </div>
                  </div>
                )}

                {openToolbarMenu === 'techniques' && (
                  <div className="fixed inset-x-3 bottom-16 sm:bottom-auto sm:inset-x-auto sm:absolute sm:top-full sm:left-48 sm:mt-1.5 sm:w-[430px] max-h-[68dvh] overflow-y-auto rounded-xl bg-[#161C2B] border border-slate-700 shadow-2xl p-3 z-50 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                        Ligaduras, Técnicas y Articulaciones
                      </span>
                      <button
                        type="button"
                        onClick={() => setOpenToolbarMenu(null)}
                        className="p-1 text-slate-400 hover:text-white"
                        aria-label="Cerrar menú Técnicas"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {/* Ligadura & Legato */}
                    <div className="space-y-1.5">
                      <span className="block text-[10px] font-semibold uppercase tracking-wider text-amber-400/90">
                        Ligadura y Legato
                      </span>
                      <div className="grid grid-cols-3 gap-1.5">
                        {[
                          { key: 'tie' as const, sym: '⌒', name: 'Ligar nota (L)', active: Boolean(activeNote?.tie) },
                          { key: 'hammerOn' as const, sym: 'H', name: 'Hammer-On', active: Boolean(activeNote?.hammerOn) },
                          { key: 'pullOff' as const, sym: 'P', name: 'Pull-Off', active: Boolean(activeNote?.pullOff) },
                          { key: 'slide' as const, sym: '/', name: 'Slide / Gliss', active: Boolean(activeNote?.slide) },
                          { key: 'slideIn' as const, sym: '↗', name: 'Slide In', active: Boolean(activeNote?.slideIn) },
                          { key: 'slideOut' as const, sym: '↘', name: 'Slide Out', active: Boolean(activeNote?.slideOut) },
                        ].map((art) => (
                          <button
                            key={art.key}
                            type="button"
                            onClick={() => toggleTechniqueOnCurrent(art.key)}
                            className={`flex items-center gap-1.5 px-2.5 py-2 min-h-[38px] rounded-lg border text-xs transition-colors ${
                              art.active
                                ? 'bg-amber-500 text-slate-950 border-amber-400 font-semibold shadow-sm'
                                : 'bg-[#0B0E14] border-slate-800 text-slate-200 hover:border-slate-600'
                            }`}
                          >
                            <span className={`font-mono font-bold ${art.active ? 'text-slate-950' : 'text-amber-300'}`}>{art.sym}</span>
                            <span className="truncate text-[11px]">{art.name}</span>
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Bends & Vibrato */}
                    <div className="pt-2 border-t border-slate-800 space-y-1.5">
                      <span className="block text-[10px] font-semibold uppercase tracking-wider text-amber-400/90">
                        Bends, Vibrato y Palanca
                      </span>
                      <div className="grid grid-cols-4 gap-1.5">
                        {[
                          { key: 'bendQuarter' as const, sym: 'B¼', name: 'Bend ¼', active: activeNote?.bend === 0.5 },
                          { key: 'bend1' as const, sym: 'B½', name: 'Bend ½', active: activeNote?.bend === 1 },
                          { key: 'bend2' as const, sym: 'B1', name: 'Full 1T', active: activeNote?.bend === 2 },
                          { key: 'bend3' as const, sym: 'B1½', name: 'Bend 1½', active: activeNote?.bend === 3 },
                          { key: 'bend4' as const, sym: 'B2', name: 'Bend 2T', active: activeNote?.bend === 4 },
                          { key: 'vibrato' as const, sym: '~', name: 'Vibrato', active: Boolean(activeNote?.vibrato) },
                          { key: 'wideVibrato' as const, sym: '≈', name: 'Vib. Ancho', active: Boolean(activeNote?.wideVibrato) },
                          { key: 'whammy' as const, sym: 'w/', name: 'Whammy', active: Boolean(activeNote?.whammy) },
                        ].map((art) => (
                          <button
                            key={art.key}
                            type="button"
                            onClick={() => toggleTechniqueOnCurrent(art.key)}
                            className={`flex items-center gap-1 px-2 py-2 min-h-[36px] rounded-lg border text-xs transition-colors ${
                              art.active
                                ? 'bg-amber-500 text-slate-950 border-amber-400 font-semibold shadow-sm'
                                : 'bg-[#0B0E14] border-slate-800 text-slate-200 hover:border-slate-600'
                            }`}
                          >
                            <span className={`font-mono font-bold ${art.active ? 'text-slate-950' : 'text-amber-300'}`}>{art.sym}</span>
                            <span className="truncate text-[10px]">{art.name}</span>
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Harmonics, Picking & Articulations */}
                    <div className="pt-2 border-t border-slate-800 space-y-1.5">
                      <span className="block text-[10px] font-semibold uppercase tracking-wider text-amber-400/90">
                        Armónicos, Púa, Trinos y Bajo
                      </span>
                      <div className="grid grid-cols-3 gap-1.5">
                        {[
                          { key: 'harmonic' as const, sym: '‹›', name: 'Armónico', active: Boolean(activeNote?.harmonic) },
                          { key: 'pinchHarmonic' as const, sym: 'A.H.', name: 'Pinch Arm.', active: Boolean(activeNote?.pinchHarmonic) },
                          { key: 'tap' as const, sym: 'T', name: 'Tapping', active: Boolean(activeNote?.tap) },
                          { key: 'letRing' as const, sym: 'L.R.', name: 'Let Ring', active: Boolean(activeNote?.letRing) },
                          { key: 'palmMute' as const, sym: 'P.M.', name: 'Palm Mute', active: Boolean(activeNote?.palmMute) },
                          { key: 'staccato' as const, sym: '•', name: 'Staccato', active: Boolean(activeNote?.staccato) },
                          { key: 'accent' as const, sym: '>', name: 'Acento', active: Boolean(activeNote?.accent) },
                          { key: 'heavyAccent' as const, sym: '^', name: 'Marcato', active: Boolean(activeNote?.heavyAccent) },
                          { key: 'trill' as const, sym: 'tr', name: 'Trino', active: Boolean(activeNote?.trill) },
                          { key: 'tremolo' as const, sym: '///', name: 'Trémolo Púa', active: Boolean(activeNote?.tremolo) },
                          { key: 'fadeIn' as const, sym: '<', name: 'Fade In', active: Boolean(activeNote?.fadeIn) },
                          { key: 'dead' as const, sym: 'x', name: 'Nota Muerta', active: Boolean(activeNote?.dead) },
                          { key: 'ghost' as const, sym: '()', name: 'Fantasma', active: Boolean(activeNote?.ghost) },
                          { key: 'slap' as const, sym: 'SL', name: 'Slap Bajo', active: Boolean(activeNote?.slap) },
                          { key: 'pop' as const, sym: 'PO', name: 'Pop Bajo', active: Boolean(activeNote?.pop) },
                          { key: 'pickDown' as const, sym: 'Π', name: 'Púa Abajo', active: activeNote?.pickStroke === 'down' },
                          { key: 'pickUp' as const, sym: 'V', name: 'Púa Arriba', active: activeNote?.pickStroke === 'up' },
                        ].map((art) => (
                          <button
                            key={art.key}
                            type="button"
                            onClick={() => toggleTechniqueOnCurrent(art.key)}
                            className={`flex items-center gap-1.5 px-2 py-2 min-h-[36px] rounded-lg border text-xs transition-colors ${
                              art.active
                                ? 'bg-amber-500 text-slate-950 border-amber-400 font-semibold shadow-sm'
                                : 'bg-[#0B0E14] border-slate-800 text-slate-200 hover:border-slate-600'
                            }`}
                          >
                            <span className={`font-mono font-bold ${art.active ? 'text-slate-950' : 'text-amber-300'}`}>{art.sym}</span>
                            <span className="truncate text-[10px]">{art.name}</span>
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="pt-2 border-t border-slate-800 grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => toggleBrush('down')}
                        className={`min-h-[36px] px-2.5 rounded-lg border text-xs font-medium transition-colors ${
                          activeBeat?.brush === 'down'
                            ? 'bg-amber-500 text-slate-950 border-amber-400 font-semibold shadow-sm'
                            : 'bg-[#0B0E14] border-slate-800 text-slate-300'
                        }`}
                      >
                        ↓ Rasgueo Abajo
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleBrush('up')}
                        className={`min-h-[36px] px-2.5 rounded-lg border text-xs font-medium transition-colors ${
                          activeBeat?.brush === 'up'
                            ? 'bg-amber-500 text-slate-950 border-amber-400 font-semibold shadow-sm'
                            : 'bg-[#0B0E14] border-slate-800 text-slate-300'
                        }`}
                      >
                        ↑ Rasgueo Arriba
                      </button>
                    </div>
                  </div>
                )}

                {openToolbarMenu === 'chords' && (
                  <div className="fixed inset-x-3 bottom-16 sm:bottom-auto sm:inset-x-auto sm:absolute sm:top-full sm:left-72 sm:mt-1.5 sm:w-[300px] max-h-[68dvh] overflow-y-auto rounded-xl bg-[#161C2B] border border-slate-700 shadow-2xl p-3 z-50 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                        Insertar Acorde
                      </span>
                      <button
                        type="button"
                        onClick={() => setOpenToolbarMenu(null)}
                        className="p-1 text-slate-400 hover:text-white"
                        aria-label="Cerrar menú Acordes"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="grid grid-cols-4 gap-1.5">
                      {CHORD_LIBRARY.map((ch) => (
                        <button
                          key={ch.name}
                          type="button"
                          onClick={() => insertChordAtCursor(ch.name)}
                          className={`py-2 rounded-lg font-mono text-xs font-semibold transition-colors ${
                            activeBeat?.chordName === ch.name
                              ? 'bg-amber-500 text-slate-950'
                              : 'bg-[#0B0E14] hover:bg-amber-500 hover:text-slate-950 text-slate-200'
                          }`}
                        >
                          {ch.name}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {openToolbarMenu === 'measure' && (
                  <div className="fixed inset-x-3 bottom-16 sm:bottom-auto sm:inset-x-auto sm:absolute sm:top-full sm:left-96 sm:mt-1.5 sm:w-[360px] max-h-[68dvh] overflow-y-auto rounded-xl bg-[#161C2B] border border-slate-700 shadow-2xl p-3 z-50 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                        Compás #{cursor.measureIndex + 1} · {activeTs.numerator}/{activeTs.denominator}
                      </span>
                      <button
                        type="button"
                        onClick={() => setOpenToolbarMenu(null)}
                        className="p-1 text-slate-400 hover:text-white"
                        aria-label="Cerrar menú Compás"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {/* Scope selector for time signature changes */}
                    <div className="space-y-2">
                      <span className="block text-[11px] text-slate-400">
                        Alcance al cambiar métrica de compás:
                      </span>
                      <div className="grid grid-cols-2 gap-1.5">
                        {[
                          { id: 'single' as const, label: 'Solo este compás' },
                          { id: 'count' as const, label: 'Elegir cuántos' },
                          { id: 'forward' as const, label: 'Hasta el final' },
                          { id: 'all' as const, label: 'Toda la obra' },
                        ].map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setQuickTsScope(opt.id)}
                            className={`px-2 py-1.5 rounded-lg border text-[11px] font-medium text-left transition-colors ${
                              quickTsScope === opt.id
                                ? 'bg-amber-500/20 border-amber-500 text-amber-300'
                                : 'bg-[#0B0E14] border-slate-800 text-slate-300'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                      {quickTsScope === 'count' && (
                        <div className="flex items-center justify-between gap-2 bg-[#0B0E14] border border-slate-800 rounded-lg px-2.5 py-1.5">
                          <span className="text-[11px] text-slate-300">Cantidad de compases:</span>
                          <input
                            type="number"
                            min={1}
                            max={Math.max(1, activeTrack.measures.length - cursor.measureIndex)}
                            value={quickTsCount}
                            onChange={(e) =>
                              setQuickTsCount(Math.max(1, Number(e.target.value) || 1))
                            }
                            className="w-16 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-xs font-mono text-white text-center"
                          />
                        </div>
                      )}
                      <div className="flex flex-wrap gap-1.5">
                        {QUICK_TIME_SIGNATURES.map((ts) => {
                          const isCurrent =
                            ts.numerator === activeTs.numerator &&
                            ts.denominator === activeTs.denominator;
                          return (
                            <button
                              key={`${ts.numerator}/${ts.denominator}`}
                              type="button"
                              onClick={() => {
                                setMeasureTimeSignature(ts, quickTsScope, quickTsCount);
                              }}
                              className={`px-2.5 py-1.5 rounded-lg font-mono text-xs font-semibold border transition-colors ${
                                isCurrent
                                  ? 'bg-amber-500 text-slate-950 border-amber-400'
                                  : 'bg-[#0B0E14] border-slate-800 text-slate-200 hover:border-slate-600'
                              }`}
                            >
                              {ts.numerator}/{ts.denominator}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Tempo selector with scope choice inside Compás menu */}
                    <div className="pt-2 border-t border-slate-800 space-y-2">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-slate-400">Tempo desde compás #{cursor.measureIndex + 1}:</span>
                        <span className="font-mono text-sky-400 font-semibold">{effectiveCursorTempo} BPM</span>
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        {[
                          { id: 'until_next' as const, label: 'Hasta sig. marca' },
                          { id: 'to_end' as const, label: 'Hasta el final' },
                        ].map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setTempoScope(opt.id)}
                            className={`px-2 py-1.5 rounded-lg border text-[11px] font-medium transition-colors ${
                              tempoScope === opt.id
                                ? 'bg-sky-500/20 border-sky-500 text-sky-200'
                                : 'bg-[#0B0E14] border-slate-800 text-slate-300'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          inputMode="numeric"
                          pattern="[0-9]*"
                          value={bpmDraft}
                          onChange={(e) =>
                            setBpmDraft(e.target.value.replace(/[^0-9]/g, '').slice(0, 3))
                          }
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              const parsed = parseInt(bpmDraft, 10);
                              const clamped = Math.max(
                                30,
                                Math.min(300, Number.isNaN(parsed) ? effectiveCursorTempo : parsed)
                              );
                              setBpmDraft(String(clamped));
                              setMeasureTempo(clamped, tempoScope);
                            }
                          }}
                          className="flex-1 min-w-0 min-h-[36px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-700 focus:border-sky-500 font-mono text-xs font-bold text-white text-center outline-none"
                          aria-label="Tempo del compás"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const parsed = parseInt(bpmDraft, 10);
                            const clamped = Math.max(
                              30,
                              Math.min(300, Number.isNaN(parsed) ? effectiveCursorTempo : parsed)
                            );
                            setBpmDraft(String(clamped));
                            setMeasureTempo(clamped, tempoScope);
                          }}
                          className="min-h-[36px] px-3 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs"
                        >
                          Aplicar BPM
                        </button>
                      </div>
                    </div>

                    {/* Stop sound at end of chosen measure */}
                    {(() => {
                      const chosenIdx = Math.min(
                        Math.max(0, stopSoundMeasureTarget ?? cursor.measureIndex),
                        Math.max(0, activeTrack.measures.length - 1)
                      );
                      const chosenMeasure = activeTrack.measures[chosenIdx];
                      const isStoppedHere = Boolean(chosenMeasure?.stopSoundAtEnd);
                      return (
                        <div className="pt-2 border-t border-slate-800 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-medium text-slate-300">
                              Apagar sonido al finalizar compás:
                            </span>
                            <span
                              className={`font-mono text-[10px] font-semibold ${
                                isStoppedHere ? 'text-rose-400' : 'text-slate-500'
                              }`}
                            >
                              {isStoppedHere
                                ? chosenMeasure?.stopSoundAllTracks
                                  ? 'Obra detenida'
                                  : 'Pista silenciada'
                                : 'Normal'}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <select
                              value={chosenIdx}
                              onChange={(e) => setStopSoundMeasureTarget(Number(e.target.value))}
                              className="w-28 min-h-[34px] px-2 rounded-lg bg-[#0B0E14] border border-slate-700 font-mono text-xs text-white outline-none"
                              aria-label="Elegir compás para apagar sonido"
                            >
                              {activeTrack.measures.map((m, idx) => (
                                <option key={m.id} value={idx}>
                                  Compás #{m.number}{m.stopSoundAtEnd ? ' 🔇' : ''}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              onClick={() =>
                                setMeasureStopSound(chosenIdx, !isStoppedHere, stopSoundAllTracksScope)
                              }
                              className={`flex-1 min-h-[34px] px-2.5 rounded-lg border text-xs font-semibold transition-colors ${
                                isStoppedHere
                                  ? 'bg-rose-500/25 border-rose-500 text-rose-200'
                                  : 'bg-[#0B0E14] border-slate-700 hover:border-rose-500/60 text-slate-200'
                              }`}
                            >
                              {isStoppedHere ? 'Reactivar tras C.' + (chosenIdx + 1) : '🔇 Apagar al finalizar'}
                            </button>
                          </div>
                          <div className="grid grid-cols-2 gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setStopSoundAllTracksScope(true);
                                if (isStoppedHere) setMeasureStopSound(chosenIdx, true, true);
                              }}
                              className={`px-2 py-1 rounded-lg border text-[11px] font-medium transition-colors ${
                                stopSoundAllTracksScope
                                  ? 'bg-rose-500/15 border-rose-500/70 text-rose-200'
                                  : 'bg-[#0B0E14] border-slate-800 text-slate-400'
                              }`}
                            >
                              Todas las pistas
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setStopSoundAllTracksScope(false);
                                if (isStoppedHere) setMeasureStopSound(chosenIdx, true, false);
                              }}
                              className={`px-2 py-1 rounded-lg border text-[11px] font-medium transition-colors ${
                                !stopSoundAllTracksScope
                                  ? 'bg-rose-500/15 border-rose-500/70 text-rose-200'
                                  : 'bg-[#0B0E14] border-slate-800 text-slate-400'
                              }`}
                            >
                              Solo pista actual
                            </button>
                          </div>
                        </div>
                      );
                    })()}

                    <div className="pt-2 border-t border-slate-800 grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          addMeasureToAllTracks();
                          setOpenToolbarMenu(null);
                        }}
                        className="min-h-[36px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-800 hover:border-slate-600 text-xs text-slate-200 flex items-center gap-1.5"
                      >
                        <Plus className="w-3.5 h-3.5 text-amber-400" />
                        Añadir compás
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          duplicateCurrentMeasure();
                          setOpenToolbarMenu(null);
                        }}
                        className="min-h-[36px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-800 hover:border-slate-600 text-xs text-slate-200 flex items-center gap-1.5"
                      >
                        <CopyPlus className="w-3.5 h-3.5 text-sky-400" />
                        Duplicar compás
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          fitMeasureBeatsToTimeSig();
                          setOpenToolbarMenu(null);
                        }}
                        className="min-h-[36px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-800 hover:border-emerald-500/60 text-xs text-emerald-300 flex items-center justify-center"
                      >
                        Simplificar / Ajustar
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          clearCurrentMeasure();
                          setOpenToolbarMenu(null);
                        }}
                        className="min-h-[36px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-800 hover:border-slate-600 text-xs text-slate-300"
                      >
                        Vaciar compás
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          deleteCurrentMeasure();
                          setOpenToolbarMenu(null);
                        }}
                        className="min-h-[36px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-800 hover:border-rose-500/60 text-xs text-rose-300 flex items-center justify-center gap-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Eliminar
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          {/* Android Quick Fret Bar + Expandable Tactile Keypad (only visible on mobile) */}
          <div className="md:hidden shrink-0 px-2.5 py-1.5 bg-[#0F131D] border-b border-slate-800 flex items-center justify-between gap-1.5 overflow-x-auto">
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => stepCursorBeat(-1)}
                className="min-w-[36px] min-h-[36px] rounded-lg bg-slate-800/90 text-slate-200 flex items-center justify-center"
                aria-label="Pulso anterior"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => stepCursorBeat(1)}
                className="min-w-[36px] min-h-[36px] rounded-lg bg-slate-800/90 text-slate-200 flex items-center justify-center"
                aria-label="Siguiente pulso"
              >
                <ArrowRight className="w-4 h-4" />
              </button>
              <span className="text-[11px] font-mono text-slate-400 pl-1">
                C{cursor.stringIndex + 1}
              </span>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() =>
                  setNoteAt(
                    cursor.measureIndex,
                    cursor.beatIndex,
                    cursor.stringIndex,
                    Math.max(0, (activeNote?.fret ?? 1) - 1)
                  )
                }
                className="min-w-[36px] min-h-[36px] rounded-lg bg-slate-800 text-white font-mono text-xs font-bold"
              >
                -1
              </button>
              <span className="font-mono text-xs font-bold text-amber-400 min-w-[24px] text-center">
                {activeNote ? activeNote.fret : '—'}
              </span>
              <button
                type="button"
                onClick={() =>
                  setNoteAt(
                    cursor.measureIndex,
                    cursor.beatIndex,
                    cursor.stringIndex,
                    Math.min(24, (activeNote?.fret ?? -1) + 1)
                  )
                }
                className="min-w-[36px] min-h-[36px] rounded-lg bg-slate-800 text-white font-mono text-xs font-bold"
              >
                +1
              </button>
              <button
                type="button"
                onClick={() => clearOrDeleteAtCursor('back')}
                disabled={
                  Boolean(activeBeat?.isRest || activeBeat?.notes.length === 0) &&
                  (activeTrack.measures[cursor.measureIndex]?.beats.length ?? 1) <= 1
                }
                className="min-h-[36px] px-2 rounded-lg bg-rose-500/20 text-rose-300 disabled:opacity-35 font-mono text-[11px] font-semibold"
                title={
                  activeBeat?.isRest || activeBeat?.notes.length === 0
                    ? 'Borrar silencio'
                    : 'Borrar nota'
                }
              >
                Borrar
              </button>
              <button
                type="button"
                onClick={() => setShowMobileKeypad((v) => !v)}
                className={`min-w-[38px] min-h-[36px] px-2 rounded-lg border flex items-center justify-center gap-1 text-[11px] font-medium ${
                  showMobileKeypad
                    ? 'bg-amber-500/20 border-amber-500 text-amber-300'
                    : 'bg-[#0B0E14] border-slate-700 text-slate-300'
                }`}
                aria-label="Teclado numérico de trastes"
              >
                <Keyboard className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {showMobileKeypad && activeTrack.instrument !== 'drums' && (
            <div className="md:hidden shrink-0 px-2.5 py-2 bg-[#111726] border-b border-slate-800 grid grid-cols-6 gap-1.5">
              {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((digit) => {
                const targetFret = mobileAddTen ? Math.min(24, digit + 10) : digit;
                return (
                  <button
                    key={digit}
                    type="button"
                    onClick={() => {
                      setNoteAt(cursor.measureIndex, cursor.beatIndex, cursor.stringIndex, targetFret);
                      if (mobileAddTen) setMobileAddTen(false);
                    }}
                    className="min-h-[40px] rounded-lg bg-[#0B0E14] border border-slate-800 active:bg-amber-500 active:text-slate-950 font-mono text-sm font-bold text-slate-100"
                  >
                    {targetFret}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setMobileAddTen((v) => !v)}
                className={`min-h-[40px] rounded-lg border font-mono text-xs font-bold ${
                  mobileAddTen
                    ? 'bg-amber-500 text-slate-950 border-amber-400'
                    : 'bg-slate-800 border-slate-700 text-amber-300'
                }`}
              >
                +10
              </button>
              <button
                type="button"
                onClick={() => stepCursorBeat(1)}
                className="min-h-[40px] rounded-lg bg-emerald-500/20 border border-emerald-500/50 text-emerald-300 font-mono text-xs font-bold"
              >
                Sig →
              </button>
            </div>
          )}

          {/* Main Workspace: TabCanvas + Guitar Pro Inspector */}
          <div className="flex-1 min-h-0 flex">
            <TabCanvas
              track={activeTrack}
              trackIndex={cursor.trackIndex}
              cursor={cursor}
              playbackHead={playbackHead}
              zoom={zoom}
              displayMode={displayMode}
              isPlaying={isPlaying}
              scrollToStartToken={scrollToStartToken}
              onChangeZoom={setZoom}
              onSelectCell={handleSelectCell}
              onSetNoteFret={setNoteAt}
              onToggleDrumCell={toggleDrumCell}
              onAddMeasure={addMeasureToAllTracks}
              onAddBeatToMeasure={addBeatToMeasure}
              onInspectMeasure={handleInspectMeasure}
              onInspectNote={handleInspectNote}
            />

            <ScoreInspector
              isOpen={inspectorOpen}
              activeTab={inspectorTab}
              onChangeTab={setInspectorTab}
              onClose={() => setInspectorOpen(false)}
              project={activeProject}
              track={activeTrack}
              measure={activeTrack.measures[cursor.measureIndex] || activeTrack.measures[0]}
              beat={activeBeat}
              note={activeNote}
              cursor={cursor}
              hasCopiedMeasure={Boolean(copiedMeasure)}
              onSelectString={(sIdx) => setCursor((c) => ({ ...c, stringIndex: sIdx }))}
              onSetNoteFret={(fret) =>
                setNoteAt(cursor.measureIndex, cursor.beatIndex, cursor.stringIndex, fret)
              }
              onClearNote={() => clearNoteAt(cursor.measureIndex, cursor.beatIndex, cursor.stringIndex)}
              onToggleTie={toggleTieToPreviousNote}
              onUpdateNoteProps={updateCurrentNoteProps}
              onSetBeatDuration={setBeatDuration}
              onToggleBeatFlag={toggleBeatFlag}
              onSetBeatTuplet={setBeatTuplet}
              onSetBeatDynamicMark={setBeatDynamicMark}
              onSetBeatDynamicChange={setBeatDynamicChange}
              onSetBeatTempoMarking={setBeatTempoMarking}
              onUpdateBeatProps={updateCurrentBeatProps}
              onSetBeatBrush={(dir) => {
                mutateActiveProject((proj) => {
                  const beat =
                    proj.tracks[cursor.trackIndex]?.measures[cursor.measureIndex]?.beats[
                      cursor.beatIndex
                    ];
                  if (beat) beat.brush = dir;
                  return proj;
                });
                const updatedProj = projectsRef.current.find((p) => p.id === activeProject?.id);
                const updatedTrk = updatedProj?.tracks[cursor.trackIndex];
                const updatedBeat = updatedTrk?.measures[cursor.measureIndex]?.beats[cursor.beatIndex];
                if (updatedTrk && updatedBeat && updatedBeat.notes.length > 0 && !updatedBeat.isRest) {
                  audioEngine.auditionBeat(updatedTrk, updatedBeat);
                }
              }}
              onSetBeatChord={setCurrentBeatChord}
              onInsertBeat={insertBeatAtCursor}
              onDeleteBeat={() => deleteCurrentBeat('stay')}
              onSetMeasureTimeSignature={setMeasureTimeSignature}
              onFitMeasureBeatsToTimeSig={fitMeasureBeatsToTimeSig}
              onSetMeasureTempo={setMeasureTempo}
              onSetMeasureStopSound={setMeasureStopSound}
              onUpdateMeasureMeta={updateMeasureMeta}
              onCopyMeasure={() => {
                const m = activeTrack.measures[cursor.measureIndex];
                if (m) setCopiedMeasure(structuredClone(m));
              }}
              onPasteMeasure={pasteCopiedMeasure}
              onDuplicateMeasure={duplicateCurrentMeasure}
              onInsertMeasure={insertMeasureAt}
              onClearMeasure={clearCurrentMeasure}
              onDeleteMeasure={deleteCurrentMeasure}
              onTransposeMeasure={transposeMeasure}
              soundBanks={soundBanks}
              onUpdateTrackMeta={(patch) => {
                mutateActiveProject((proj) => {
                  const trk = proj.tracks[cursor.trackIndex];
                  if (!trk) return proj;
                  if (patch.instrument && patch.instrument !== trk.instrument) {
                    const nextInst = patch.instrument;
                    const nextIsDrum = nextInst === 'drums';
                    const nextIsBass = nextInst === 'bass_finger' || nextInst === 'bass_slap';
                    const prevIsDrum = trk.instrument === 'drums';
                    const prevIsBass =
                      trk.instrument === 'bass_finger' || trk.instrument === 'bass_slap';
                    if (nextIsDrum) {
                      trk.tuning = [...DRUM_TUNING];
                      trk.strings = DRUM_TUNING.length;
                    } else if (nextIsBass && !prevIsBass) {
                      trk.tuning = [43, 38, 33, 28];
                      trk.strings = 4;
                    } else if (!nextIsBass && (prevIsDrum || prevIsBass)) {
                      trk.tuning = [64, 59, 55, 50, 45, 40];
                      trk.strings = 6;
                    }
                    trk.tone = structuredClone(DEFAULT_TONES[nextInst]);
                  }
                  Object.assign(trk, patch);
                  return proj;
                });
                if (
                  patch.instrument !== undefined ||
                  patch.soundBankId !== undefined ||
                  patch.soundBankPreset !== undefined
                ) {
                  const updatedProj = projectsRef.current.find((p) => p.id === activeProject?.id);
                  const updatedTrk = updatedProj?.tracks[cursor.trackIndex];
                  if (updatedTrk) {
                    setTimeout(() => audioEngine.auditionTonePreview(updatedTrk), 50);
                  }
                }
              }}
              onChangeTrackTuningPreset={(presetId) => {
                const preset = TUNING_PRESETS.find((tp) => tp.id === presetId);
                if (!preset) return;
                mutateActiveProject((proj) => {
                  const trk = proj.tracks[cursor.trackIndex];
                  if (trk) {
                    trk.tuning = [...preset.tuning];
                    trk.strings = preset.strings;
                  }
                  return proj;
                });
              }}
              onAdjustStringTuning={(sIdx, delta) =>
                mutateActiveProject((proj) => {
                  const trk = proj.tracks[cursor.trackIndex];
                  if (trk && trk.tuning[sIdx] !== undefined) {
                    trk.tuning[sIdx] = Math.max(20, Math.min(88, trk.tuning[sIdx] + delta));
                  }
                  return proj;
                })
              }
              onSetTrackStringsCount={(count) =>
                mutateActiveProject((proj) => {
                  const trk = proj.tracks[cursor.trackIndex];
                  if (!trk) return proj;
                  const nextTuning = [...trk.tuning];
                  while (nextTuning.length < count) {
                    nextTuning.push(Math.max(24, (nextTuning[nextTuning.length - 1] ?? 40) - 5));
                  }
                  trk.tuning = nextTuning.slice(0, count);
                  trk.strings = count;
                  return proj;
                })
              }
              onAddManualTrack={addManualTrack}
              onDuplicateTrack={() => {
                const src = activeTrack;
                const copy: TabTrack = {
                  ...structuredClone(src),
                  id: createId('trk'),
                  name: `${src.name} (2)`,
                  measures: src.measures.map((m) => ({
                    ...structuredClone(m),
                    id: createId('m'),
                    beats: m.beats.map((b) => ({ ...structuredClone(b), id: createId('b') })),
                  })),
                };
                mutateActiveProject((proj) => {
                  proj.tracks.push(copy);
                  return proj;
                });
              }}
              onDeleteTrack={() => {
                if (activeProject.tracks.length <= 1) return;
                mutateActiveProject((proj) => {
                  proj.tracks.splice(cursor.trackIndex, 1);
                  return proj;
                });
                setCursor((c) => ({
                  ...c,
                  trackIndex: Math.max(0, c.trackIndex - 1),
                  stringIndex: 0,
                }));
              }}
              onTransposeTrack={transposeTrack}
              onUpdateProjectMeta={(patch) =>
                mutateActiveProject((proj) => ({ ...proj, ...patch }))
              }
              onSimplifyAllMeasures={simplifyAllMeasuresInProject}
            />
          </div>

          {/* Desktop Fretboard Dock */}
          {showFretboardDock && (
            <div className="hidden md:block shrink-0">
              <FretboardView
                track={activeTrack}
                cursor={cursor}
                activeNotes={activePlaybackNotes}
                keySignature={activeProject.keySignature}
                onSelectFret={(sIdx, fret) =>
                  setNoteAt(cursor.measureIndex, cursor.beatIndex, sIdx, fret)
                }
                onAuditionNote={(sIdx, fret) => audioEngine.auditionNote(activeTrack, sIdx, fret)}
              />
            </div>
          )}
        </div>
      )}

      {view === 'fretboard' && (
        <div className="flex-1 overflow-y-auto bg-[#0D111A] flex flex-col justify-between">
          <div className="p-4 sm:p-6 space-y-3">
            <h2 className="text-base font-semibold text-white">
              Diapasón Táctil — {activeTrack.name}
            </h2>
            <p className="text-xs text-slate-400">
              Pulsa o desliza sobre los trastes para escuchar en tiempo real y escribir directamente en el compás {cursor.measureIndex + 1}, pulso {cursor.beatIndex + 1}.
            </p>
          </div>
          <FretboardView
            track={activeTrack}
            cursor={cursor}
            activeNotes={activePlaybackNotes}
            keySignature={activeProject.keySignature}
            onSelectFret={(sIdx, fret) =>
              setNoteAt(cursor.measureIndex, cursor.beatIndex, sIdx, fret)
            }
            onAuditionNote={(sIdx, fret) => audioEngine.auditionNote(activeTrack, sIdx, fret)}
          />
        </div>
      )}

      {view === 'mixer' && (
        <TrackMixerPanel
          tracks={activeProject.tracks}
          activeTrackIndex={cursor.trackIndex}
          unisonMixEnabled={Boolean(activeProject.unisonMixEnabled)}
          soundBanks={soundBanks}
          onSelectTrack={selectTrack}
          onUpdateTrack={(idx, updater) =>
            mutateActiveProject((proj) => {
              if (proj.tracks[idx]) proj.tracks[idx] = updater(proj.tracks[idx]);
              return proj;
            }, false)
          }
          onEqualizeVolumes={handleEqualizeTrackVolumes}
          onToggleUnisonMix={handleToggleUnisonMix}
          onOpenAiTrackModal={() => setIsAiTrackOpen(true)}
          onApplyAiTone={handleApplyAiTone}
          onHumanizeTrack={handleHumanizeTrack}
          onImportSoundBanks={handleImportSoundBanks}
          onDeleteSoundBank={handleDeleteSoundBank}
        />
      )}

      {view === 'library' && (
        <ProjectLibraryDrawer
          projects={projects}
          activeProjectId={activeProject.id}
          isSignedIn={Boolean(user)}
          isOnline={isOnline}
          onSelectProject={(id) => {
            audioEngine.stop(true);
            setActiveProjectId(id);
            setHasUnsavedChanges(false);
            setCursor({ trackIndex: 0, measureIndex: 0, beatIndex: 0, stringIndex: 0 });
            setView('editor');
          }}
          onCreateNewProject={handleCreateNewProject}
          onSaveCurrentProject={() => void handleSaveProject()}
          onOpenSaveAs={() => setIsSaveAsOpen(true)}
          onDuplicateProject={(proj) => {
            const copy: TabProject = {
              ...structuredClone(proj),
              id: createId('proj'),
              title: `${proj.title} (Copia)`,
              updatedAtMs: Date.now(),
              syncStatus: user ? 'pending' : 'local',
            };
            setProjects((prev) => [copy, ...prev]);
            setActiveProjectId(copy.id);
            setHasUnsavedChanges(false);
          }}
          onDeleteProject={(id) => {
            setProjects((prev) => {
              const filtered = prev.filter((p) => p.id !== id);
              if (activeProjectId === id && filtered[0]) {
                setActiveProjectId(filtered[0].id);
              }
              return filtered;
            });
            if (user) void deleteCloudProject(user, id);
          }}
          onImportProject={(imported) => {
            setProjects((prev) => [imported, ...prev]);
            setActiveProjectId(imported.id);
            setHasUnsavedChanges(false);
            setCursor({ trackIndex: 0, measureIndex: 0, beatIndex: 0, stringIndex: 0 });
            setView('editor');
          }}
          onSignIn={() => void handleSignIn()}
          onSyncNow={() => {
            void handleSaveProject();
          }}
        />
      )}

      {/* Mobile Bottom Thumb-Zone Navigation Dock */}
      <nav className="md:hidden shrink-0 min-h-[56px] h-auto pt-1 pb-safe bg-[#0B0E14]/95 backdrop-blur-md border-t border-slate-800 grid grid-cols-4 items-center">
        {[
          { id: 'editor' as const, label: 'Tablatura', icon: Music2 },
          { id: 'fretboard' as const, label: 'Diapasón', icon: Guitar },
          { id: 'mixer' as const, label: 'Sonido IA', icon: Sliders },
          { id: 'library' as const, label: 'Proyectos', icon: Layers },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = view === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setView(tab.id)}
              className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 transition-colors ${
                active ? 'text-amber-400' : 'text-slate-400'
              }`}
            >
              <Icon className="w-5 h-5" />
              <span className="text-[10px] font-medium tracking-tight">{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Modals */}
      <SaveAsModal
        isOpen={isSaveAsOpen}
        project={activeProject}
        isSignedIn={Boolean(user)}
        onClose={() => setIsSaveAsOpen(false)}
        onSaveAsProject={handleSaveAsProject}
        onOpenExport={() => setIsExportOpen(true)}
      />

      <ExportModal
        isOpen={isExportOpen}
        project={activeProject}
        onClose={() => setIsExportOpen(false)}
      />

      <AiTrackModal
        isOpen={isAiTrackOpen}
        defaultMeasureCount={activeProject.tracks[0]?.measures.length || 4}
        existingTrackCount={activeProject.tracks.length}
        keySignature={activeProject.keySignature}
        bpm={activeProject.bpm}
        onClose={() => setIsAiTrackOpen(false)}
        onGenerate={handleGenerateAiTrack}
      />
    </div>
  );
}
