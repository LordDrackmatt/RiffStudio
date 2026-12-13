import React, { useRef, useState } from 'react';
import {
  BookmarkPlus,
  Cpu,
  Disc3,
  Equal,
  FolderPlus,
  Play,
  RotateCcw,
  Sliders,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
  Wand2,
} from 'lucide-react';
import { audioEngine } from '../audio/AudioEngine';
import { SoundBankRecord } from '../audio/soundBanks';
import { DEFAULT_TONES, DRUM_TUNING, INSTRUMENT_LABELS, TUNING_PRESETS } from '../data/presets';
import {
  AiToneMode,
  CustomSynthEngine,
  DspToneConfig,
  InstrumentType,
  SavedAiSoundPreset,
  TabTrack,
  TrackProminence,
  createId,
} from '../types/music';
import { loadSavedAiSounds, persistSavedAiSounds } from '../utils/aiSoundLibrary';
import { TouchRotaryKnob } from './TouchRotaryKnob';

const SYNTH_ENGINE_LABELS: Record<CustomSynthEngine, string> = {
  plucked_waveguide: 'Cuerda Física IA',
  hybrid_layered: 'Híbrido Multicapa',
  analog_osc: 'Sintetizador Analógico',
  fm_bell_pad: 'FM Campana / Etéreo',
  bowed_string: 'Cuerda Frotada',
};

interface TrackMixerPanelProps {
  tracks: TabTrack[];
  activeTrackIndex: number;
  unisonMixEnabled: boolean;
  soundBanks: SoundBankRecord[];
  onSelectTrack: (idx: number) => void;
  onUpdateTrack: (idx: number, updater: (prev: TabTrack) => TabTrack) => void;
  onEqualizeVolumes: () => void;
  onToggleUnisonMix: () => void;
  onOpenAiTrackModal: () => void;
  onApplyAiTone: (trackIdx: number, prompt: string, mode: AiToneMode) => Promise<void>;
  onHumanizeTrack: (trackIdx: number) => Promise<void>;
  onImportSoundBanks: (files: FileList) => Promise<void>;
  onDeleteSoundBank: (bankId: string) => Promise<void>;
}

export const TrackMixerPanel: React.FC<TrackMixerPanelProps> = ({
  tracks,
  activeTrackIndex,
  unisonMixEnabled,
  soundBanks,
  onSelectTrack,
  onUpdateTrack,
  onEqualizeVolumes,
  onToggleUnisonMix,
  onOpenAiTrackModal,
  onApplyAiTone,
  onHumanizeTrack,
  onImportSoundBanks,
  onDeleteSoundBank,
}) => {
  const [tonePrompt, setTonePrompt] = useState('');
  const [toneMode, setToneMode] = useState<AiToneMode>('create_new');
  const [isDesigningTone, setIsDesigningTone] = useState(false);
  const [isHumanizing, setIsHumanizing] = useState(false);
  const [isImportingBank, setIsImportingBank] = useState(false);
  const [saveSoundName, setSaveSoundName] = useState('');
  const [savedSounds, setSavedSounds] = useState<SavedAiSoundPreset[]>(() => loadSavedAiSounds());
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const promptInputRef = useRef<HTMLInputElement>(null);
  const bankFileInputRef = useRef<HTMLInputElement>(null);

  const activeTrack = tracks[activeTrackIndex];
  if (!activeTrack) return null;

  const activeBankId = activeTrack.soundBankId || soundBanks[0]?.id || 'builtin_studio_hd';
  const activeBank = soundBanks.find((b) => b.id === activeBankId) || soundBanks[0];

  const handleAssignSoundBank = (trackIdx: number, bankId: string, presetIdx?: number) => {
    const bank = soundBanks.find((b) => b.id === bankId);
    const resolvedPreset = presetIdx ?? bank?.defaultPresetIndex ?? 0;
    const trk = tracks[trackIdx];
    onUpdateTrack(trackIdx, (prev) => ({
      ...prev,
      soundBankId: bankId,
      soundBankPreset: resolvedPreset,
    }));
    if (trk) {
      const previewTrack: TabTrack = {
        ...trk,
        soundBankId: bankId,
        soundBankPreset: resolvedPreset,
      };
      setTimeout(() => audioEngine.auditionTonePreview(previewTrack), 50);
    }
  };

  const handleBankFilesSelected = async (files: FileList | null) => {
    if (!files || files.length === 0 || isImportingBank) return;
    setIsImportingBank(true);
    setFeedback(null);
    try {
      await onImportSoundBanks(files);
      setFeedback({
        type: 'success',
        text: `Banco de sonido importado y asignado a ${activeTrack.name}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo importar el banco de sonido.',
      });
    } finally {
      setIsImportingBank(false);
    }
  };

  const updateTone = (key: keyof DspToneConfig, value: number | string) => {
    onUpdateTrack(activeTrackIndex, (prev) => ({
      ...prev,
      tone: {
        ...prev.tone,
        [key]: value,
      },
    }));
  };

  const handleToneSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tonePrompt.trim() || isDesigningTone) return;
    setIsDesigningTone(true);
    setFeedback(null);
    try {
      await onApplyAiTone(activeTrackIndex, tonePrompt.trim(), toneMode);
      setFeedback({
        type: 'success',
        text:
          toneMode === 'create_new'
            ? 'Sonido totalmente nuevo sintetizado con IA.'
            : 'Parámetros DSP calibrados manteniendo el sonido actual.',
      });
      setTonePrompt('');
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo diseñar el sonido.',
      });
    } finally {
      setIsDesigningTone(false);
    }
  };

  const handleHumanize = async () => {
    if (isHumanizing) return;
    setIsHumanizing(true);
    setFeedback(null);
    try {
      await onHumanizeTrack(activeTrackIndex);
      setFeedback({ type: 'success', text: 'Dinámica humana y articulaciones aplicadas.' });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo humanizar la pista.',
      });
    } finally {
      setIsHumanizing(false);
    }
  };

  const handleSaveCurrentAiSound = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = (saveSoundName.trim() || activeTrack.tone.toneLabel || 'Mi Sonido IA').slice(0, 60);
    const now = Date.now();
    const existingIdx = savedSounds.findIndex((s) => s.name.toLowerCase() === cleanName.toLowerCase());
    const entry: SavedAiSoundPreset = {
      id: existingIdx >= 0 ? savedSounds[existingIdx].id : createId('aisnd'),
      name: cleanName,
      instrumentHint: activeTrack.instrument,
      promptHistory:
        activeTrack.tone.customSynth?.description ? [activeTrack.tone.customSynth.description] : [],
      tone: structuredClone({ ...activeTrack.tone, toneLabel: cleanName }),
      createdAtMs: existingIdx >= 0 ? savedSounds[existingIdx].createdAtMs : now,
      updatedAtMs: now,
    };
    const next =
      existingIdx >= 0
        ? savedSounds.map((s, idx) => (idx === existingIdx ? entry : s))
        : [entry, ...savedSounds];
    setSavedSounds(next);
    persistSavedAiSounds(next);
    setSaveSoundName('');
    setFeedback({
      type: 'success',
      text: `Sonido "${cleanName}" guardado en tu biblioteca para usarlo en cualquier canción.`,
    });
  };

  const handleApplySavedSound = (preset: SavedAiSoundPreset) => {
    const appliedTone = structuredClone(preset.tone);
    onUpdateTrack(activeTrackIndex, (prev) => ({
      ...prev,
      tone: appliedTone,
    }));
    const previewTrack: TabTrack = { ...activeTrack, tone: appliedTone };
    setTimeout(() => audioEngine.auditionTonePreview(previewTrack), 50);
    setFeedback({
      type: 'success',
      text: `Sonido "${preset.name}" aplicado a ${activeTrack.name}. Puedes modificarlo abajo diciendo qué cambiar.`,
    });
  };

  const handleDeleteSavedSound = (id: string) => {
    const next = savedSounds.filter((s) => s.id !== id);
    setSavedSounds(next);
    persistSavedAiSounds(next);
  };

  const quickTonePrompts =
    toneMode === 'create_new'
      ? [
          'Campana oscura con cuerdas tétricas, eco profundo y reverb cavernosa',
          'Sintetizador metal épico con sub-graves, ataque agresivo y tintes power metal',
          'Arpa cristalina espacial con shimmer +8va, chorus suave y delay largo',
          'Violonchelo eléctrico distorsionado atmosférico con cuerpo resonante',
        ]
      : [
          'Dale un poco más de delay y eco envolvente',
          'Más reverb cavernosa y suavizar agudos',
          'Más saturación tight high-gain y ataque de púa definido',
          'Refuerza sub-graves y compresión para mayor pegada',
        ];

  return (
    <div className="flex-1 overflow-y-auto bg-[#0D111A] p-4 sm:p-6 space-y-6">
      {/* Multi-track Mixer Strip */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-white">Consola Multipista</h2>
            <p className="text-xs text-slate-400">
              Ajusta volúmenes, iguala todas las pistas al unísono o elige cuáles quieres que sobresalgan.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onEqualizeVolumes();
                setFeedback({
                  type: 'success',
                  text: 'Volúmenes igualados al unísono. Usa "Destacar +" o "Solista ++" en las pistas que quieras resaltar.',
                });
              }}
              className={`flex items-center gap-1.5 px-3.5 py-2.5 min-h-[42px] rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap ${
                unisonMixEnabled
                  ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300 hover:bg-emerald-500/30'
                  : 'bg-[#161C2B] border-slate-700 hover:border-emerald-500/60 text-slate-100'
              }`}
              title="Nivela automáticamente todos los instrumentos al mismo volumen percibido"
            >
              <Equal className="w-4 h-4 text-emerald-400" />
              <span>Equalizar al unísono</span>
            </button>
            {unisonMixEnabled && (
              <button
                type="button"
                onClick={onToggleUnisonMix}
                className="px-2.5 py-2 min-h-[42px] rounded-lg border border-slate-700 bg-[#121723] hover:border-slate-500 text-[11px] font-medium text-slate-300 whitespace-nowrap"
                title="Desactivar compensación automática de sonoridad por instrumento"
              >
                Auto-nivel: ON
              </button>
            )}
            <button
              type="button"
              onClick={onOpenAiTrackModal}
              className="flex items-center gap-2 px-4 py-2.5 min-h-[42px] rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold transition-colors whitespace-nowrap"
            >
              <Sparkles className="w-4 h-4" />
              Agregar pista con IA
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
          {tracks.map((trk, idx) => {
            const isSelected = idx === activeTrackIndex;
            return (
              <div
                key={trk.id}
                onClick={() => onSelectTrack(idx)}
                className={`rounded-xl border p-4 cursor-pointer transition-colors space-y-3 ${
                  isSelected
                    ? 'bg-[#161C2B] border-amber-500/70'
                    : 'bg-[#121723] border-slate-800/80 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className="w-2.5 h-2.5 rounded-sm shrink-0"
                        style={{ backgroundColor: trk.color }}
                      />
                      <span className="text-sm font-semibold text-white truncate">{trk.name}</span>
                    </div>
                    <p className="text-[11px] text-slate-400 truncate mt-0.5">
                      {INSTRUMENT_LABELS[trk.instrument]}
                      {trk.isAiGenerated ? ' · Pista IA' : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onUpdateTrack(idx, (p) => ({ ...p, muted: !p.muted }));
                      }}
                      className={`min-w-[34px] min-h-[34px] px-2 rounded-md text-xs font-mono font-bold border transition-colors ${
                        trk.muted
                          ? 'bg-rose-500/20 border-rose-500/70 text-rose-300'
                          : 'bg-slate-800/70 border-slate-700 text-slate-300 hover:text-white'
                      }`}
                      title="Silenciar pista"
                    >
                      {trk.muted ? <VolumeX className="w-3.5 h-3.5 mx-auto" /> : 'M'}
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onUpdateTrack(idx, (p) => ({ ...p, solo: !p.solo }));
                      }}
                      className={`min-w-[34px] min-h-[34px] px-2 rounded-md text-xs font-mono font-bold border transition-colors ${
                        trk.solo
                          ? 'bg-amber-500/25 border-amber-500 text-amber-300'
                          : 'bg-slate-800/70 border-slate-700 text-slate-300 hover:text-white'
                      }`}
                      title="Solo pista"
                    >
                      S
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-around pt-1">
                  <TouchRotaryKnob
                    label="Volumen"
                    value={trk.volume}
                    min={0}
                    max={100}
                    defaultValue={82}
                    unit="%"
                    accentColor={trk.color}
                    size={52}
                    onChange={(v) => onUpdateTrack(idx, (p) => ({ ...p, volume: v }))}
                  />
                  <TouchRotaryKnob
                    label="Pan"
                    value={trk.pan}
                    min={-100}
                    max={100}
                    defaultValue={0}
                    accentColor="#38BDF8"
                    size={52}
                    onChange={(v) => onUpdateTrack(idx, (p) => ({ ...p, pan: v }))}
                  />
                  <TouchRotaryKnob
                    label="Realismo IA"
                    value={trk.tone.aiRealism}
                    min={0}
                    max={100}
                    defaultValue={84}
                    unit="%"
                    accentColor="#10B981"
                    size={52}
                    onChange={(v) =>
                      onUpdateTrack(idx, (p) => ({ ...p, tone: { ...p.tone, aiRealism: v } }))
                    }
                  />
                </div>

                <div
                  className="pt-2 border-t border-slate-800/80 space-y-1"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center justify-between text-[10px] text-slate-400">
                    <span>Protagonismo</span>
                    <span className="font-mono text-slate-300">
                      {trk.prominence === 'lead'
                        ? 'Sobresalir (++5 dB)'
                        : trk.prominence === 'featured'
                        ? 'Destacar (+3 dB)'
                        : trk.prominence === 'background'
                        ? 'Fondo (-3.6 dB)'
                        : 'Al unísono (0 dB)'}
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1">
                    {(
                      [
                        { id: 'background', label: 'Fondo' },
                        { id: 'normal', label: 'Unísono' },
                        { id: 'featured', label: 'Destacar +' },
                        { id: 'lead', label: 'Solista ++' },
                      ] as { id: TrackProminence; label: string }[]
                    ).map((opt) => {
                      const active = (trk.prominence || 'normal') === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => onUpdateTrack(idx, (p) => ({ ...p, prominence: opt.id }))}
                          className={`min-h-[28px] px-1 rounded-md border text-[10px] font-semibold transition-colors ${
                            active
                              ? opt.id === 'lead' || opt.id === 'featured'
                                ? 'bg-amber-500/25 border-amber-500 text-amber-200'
                                : opt.id === 'normal'
                                ? 'bg-emerald-500/20 border-emerald-500 text-emerald-200'
                                : 'bg-slate-700/60 border-slate-500 text-slate-200'
                              : 'bg-[#0B0E14] border-slate-800 text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {soundBanks.length > 0 && (() => {
                  const trackBankId = trk.soundBankId || soundBanks[0]?.id || 'builtin_studio_hd';
                  const trackBank = soundBanks.find((b) => b.id === trackBankId) || soundBanks[0];
                  return (
                    <div
                      className="pt-2 border-t border-slate-800/80 space-y-1.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="flex items-center justify-between text-[10px] text-slate-400">
                        <span>Banco de Sonido</span>
                        <span className="text-sky-300 font-mono truncate max-w-[130px]">
                          {trackBank?.kind === 'sf2' ? '.SF2' : trackBank?.kind === 'audio_sample' ? 'Muestra' : 'Estudio'}
                        </span>
                      </div>
                      <select
                        value={trackBankId}
                        onChange={(e) => handleAssignSoundBank(idx, e.target.value)}
                        className="w-full min-h-[32px] px-2 rounded-md bg-[#0B0E14] border border-slate-700 text-[11px] text-slate-100 outline-none"
                        aria-label={`Banco de sonido de ${trk.name}`}
                      >
                        {soundBanks.map((bank) => (
                          <option key={bank.id} value={bank.id}>
                            {bank.isBuiltin ? bank.name : `★ ${bank.name}`}
                          </option>
                        ))}
                      </select>
                      {trackBank && trackBank.presets.length > 1 && (
                        <select
                          value={trk.soundBankPreset ?? trackBank.defaultPresetIndex ?? 0}
                          onChange={(e) =>
                            handleAssignSoundBank(idx, trackBankId, Number(e.target.value))
                          }
                          className="w-full min-h-[30px] px-2 rounded-md bg-[#0B0E14] border border-slate-700 text-[10px] text-amber-200 outline-none"
                          aria-label={`Preset del banco de ${trk.name}`}
                        >
                          {trackBank.presets.map((pr) => (
                            <option key={pr.presetIndex} value={pr.presetIndex}>
                              B{pr.bank}:P{pr.program} — {pr.name}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  );
                })()}
              </div>
            );
          })}
        </div>
      </section>

      {/* Active Track Sound & AI DSP Rig */}
      <section className="rounded-xl bg-[#121723] border border-slate-800/90 p-4 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <h3 className="text-base font-semibold text-white">
              Motor DSP y Tono IA — {activeTrack.name}
            </h3>
            <p className="text-xs text-slate-400">
              Perfil actual: {activeTrack.tone.toneLabel} ·{' '}
              {activeTrack.tone.customSynth
                ? `Síntesis IA Original (${SYNTH_ENGINE_LABELS[activeTrack.tone.customSynth.synthEngine]})`
                : `Base: ${INSTRUMENT_LABELS[activeTrack.instrument]}`}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={activeTrack.instrument}
              onChange={(e) => {
                const nextInst = e.target.value as InstrumentType;
                const nextIsDrum = nextInst === 'drums';
                const nextIsBass = nextInst === 'bass_finger' || nextInst === 'bass_slap';
                const prevIsDrum = activeTrack.instrument === 'drums';
                const prevIsBass =
                  activeTrack.instrument === 'bass_finger' ||
                  activeTrack.instrument === 'bass_slap';
                let nextTuning = activeTrack.tuning;
                let nextStrings = activeTrack.strings;
                if (nextIsDrum) {
                  nextTuning = [...DRUM_TUNING];
                  nextStrings = DRUM_TUNING.length;
                } else if (nextIsBass && !prevIsBass) {
                  nextTuning = [43, 38, 33, 28];
                  nextStrings = 4;
                } else if (!nextIsBass && (prevIsDrum || prevIsBass)) {
                  nextTuning = [64, 59, 55, 50, 45, 40];
                  nextStrings = 6;
                }
                const nextTone = structuredClone(DEFAULT_TONES[nextInst]);
                const previewTrack: TabTrack = {
                  ...activeTrack,
                  instrument: nextInst,
                  tuning: nextTuning,
                  strings: nextStrings,
                  tone: nextTone,
                };
                onUpdateTrack(activeTrackIndex, (p) => ({
                  ...p,
                  instrument: nextInst,
                  tuning: nextTuning,
                  strings: nextStrings,
                  tone: structuredClone(DEFAULT_TONES[nextInst]),
                }));
                setTimeout(() => audioEngine.auditionTonePreview(previewTrack), 50);
              }}
              className="bg-[#0B0E14] border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 min-h-[40px]"
              aria-label="Instrumento de la pista"
            >
              {Object.entries(INSTRUMENT_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>

            {soundBanks.length > 0 && (
              <select
                value={activeBankId}
                onChange={(e) => handleAssignSoundBank(activeTrackIndex, e.target.value)}
                className="bg-[#0B0E14] border border-sky-500/50 rounded-lg px-3 py-2 text-xs text-sky-200 min-h-[40px]"
                aria-label="Banco de sonido de la pista activa"
              >
                {soundBanks.map((bank) => (
                  <option key={bank.id} value={bank.id}>
                    {bank.isBuiltin ? bank.name : `★ ${bank.name}`}
                  </option>
                ))}
              </select>
            )}

            {activeBank && activeBank.presets.length > 1 && (
              <select
                value={activeTrack.soundBankPreset ?? activeBank.defaultPresetIndex ?? 0}
                onChange={(e) =>
                  handleAssignSoundBank(activeTrackIndex, activeBankId, Number(e.target.value))
                }
                className="bg-[#0B0E14] border border-amber-500/50 rounded-lg px-3 py-2 text-xs text-amber-200 min-h-[40px]"
                aria-label="Preset del banco de sonido"
              >
                {activeBank.presets.map((pr) => (
                  <option key={pr.presetIndex} value={pr.presetIndex}>
                    B{pr.bank}:P{pr.program} — {pr.name}
                  </option>
                ))}
              </select>
            )}

            {activeTrack.instrument !== 'drums' && (
              <select
                value={
                  TUNING_PRESETS.find((tp) => tp.tuning.join(',') === activeTrack.tuning.join(','))?.id ||
                  'custom'
                }
                onChange={(e) => {
                  const preset = TUNING_PRESETS.find((tp) => tp.id === e.target.value);
                  if (!preset) return;
                  onUpdateTrack(activeTrackIndex, (p) => ({
                    ...p,
                    tuning: [...preset.tuning],
                    strings: preset.strings,
                  }));
                }}
                className="bg-[#0B0E14] border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 min-h-[40px]"
                aria-label="Afinación de la pista"
              >
                {TUNING_PRESETS.map((tp) => (
                  <option key={tp.id} value={tp.id}>
                    {tp.label}
                  </option>
                ))}
                <option value="custom">Personalizada</option>
              </select>
            )}

            <button
              type="button"
              onClick={() => void handleHumanize()}
              disabled={isHumanizing}
              className="flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] rounded-lg border border-emerald-500/50 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-xs font-medium transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              <Wand2 className="w-3.5 h-3.5" />
              {isHumanizing ? 'Humanizando...' : 'Humanizar interpretación IA'}
            </button>
          </div>
        </div>

        {/* Active Custom AI Synth DNA Banner */}
        {activeTrack.tone.customSynth && (
          <div className="rounded-lg border border-amber-500/35 bg-amber-500/8 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-amber-300">
                <Cpu className="w-3.5 h-3.5 shrink-0" />
                <span>
                  Sonido Original IA · {SYNTH_ENGINE_LABELS[activeTrack.tone.customSynth.synthEngine]} (
                  {activeTrack.tone.customSynth.waveform})
                </span>
              </div>
              <p className="text-[11px] text-slate-300 truncate">
                {activeTrack.tone.customSynth.description}
              </p>
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] font-mono text-slate-400">
                <span>Ataque: {Math.round(activeTrack.tone.customSynth.attackMs)}ms</span>
                <span>Sub -8va: {Math.round(activeTrack.tone.customSynth.subOctaveMix)}%</span>
                <span>Shimmer +8va: {Math.round(activeTrack.tone.customSynth.shimmerOctaveMix)}%</span>
                <span>Formante: {Math.round(activeTrack.tone.customSynth.formantHz)}Hz</span>
                <span>Desafinación: {Math.round(activeTrack.tone.customSynth.detuneCents)}c</span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                const resetTone: DspToneConfig = {
                  ...structuredClone(DEFAULT_TONES[activeTrack.instrument]),
                };
                const previewTrack: TabTrack = {
                  ...activeTrack,
                  tone: resetTone,
                };
                onUpdateTrack(activeTrackIndex, (p) => ({
                  ...p,
                  tone: { ...structuredClone(DEFAULT_TONES[p.instrument]) },
                }));
                setTimeout(() => audioEngine.auditionTonePreview(previewTrack), 50);
              }}
              className="flex items-center gap-1.5 px-3 py-1.5 min-h-[34px] rounded-md border border-slate-700 bg-[#0B0E14] hover:border-slate-500 text-[11px] text-slate-300 hover:text-white transition-colors shrink-0"
              title="Desactivar síntesis IA personalizada y volver al sonido base del instrumento"
            >
              <RotateCcw className="w-3 h-3" />
              Volver a base
            </button>
          </div>
        )}

        {/* AI Sound Designer Mode + Prompt */}
        <form onSubmit={handleToneSubmit} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setToneMode('create_new')}
              className={`flex items-start gap-2.5 text-left px-3.5 py-2.5 rounded-lg border transition-colors ${
                toneMode === 'create_new'
                  ? 'bg-amber-500/15 border-amber-500/80 text-white'
                  : 'bg-[#0B0E14] border-slate-800 text-slate-400 hover:border-slate-700'
              }`}
            >
              <Cpu className={`w-4 h-4 mt-0.5 shrink-0 ${toneMode === 'create_new' ? 'text-amber-400' : 'text-slate-500'}`} />
              <div>
                <div className="text-xs font-semibold">Crear sonido totalmente nuevo (IA)</div>
                <div className="text-[11px] text-slate-400 leading-snug mt-0.5">
                  Sintetiza un timbre original desde cero (ondas, armónicos, formantes y efectos) sin usar el sonido MIDI base.
                </div>
              </div>
            </button>
            <button
              type="button"
              onClick={() => setToneMode('tweak_params')}
              className={`flex items-start gap-2.5 text-left px-3.5 py-2.5 rounded-lg border transition-colors ${
                toneMode === 'tweak_params'
                  ? 'bg-sky-500/15 border-sky-500/80 text-white'
                  : 'bg-[#0B0E14] border-slate-800 text-slate-400 hover:border-slate-700'
              }`}
            >
              <Sliders className={`w-4 h-4 mt-0.5 shrink-0 ${toneMode === 'tweak_params' ? 'text-sky-400' : 'text-slate-500'}`} />
              <div>
                <div className="text-xs font-semibold">Modificar solo parámetros actuales</div>
                <div className="text-[11px] text-slate-400 leading-snug mt-0.5">
                  Conserva tu sonido actual ({activeTrack.tone.customSynth ? 'Síntesis IA' : INSTRUMENT_LABELS[activeTrack.instrument]}) y ajusta solo EQ, ganancia y efectos.
                </div>
              </div>
            </button>
          </div>

          <div className="flex flex-col sm:flex-row gap-2.5">
            <input
              ref={promptInputRef}
              type="text"
              value={tonePrompt}
              onChange={(e) => setTonePrompt(e.target.value)}
              placeholder={
                toneMode === 'create_new'
                  ? 'Describe el sonido nuevo a inventar (ej. distorsión potente con tinte oscuro y echo)...'
                  : 'Dile qué modificar de este sonido (ej. dale un poco más de delay, menos agudos)...'
              }
              className="flex-1 bg-[#0B0E14] border border-slate-700 focus:border-amber-500 rounded-lg px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 outline-none min-h-[44px]"
            />
            <button
              type="button"
              onClick={() => audioEngine.auditionTonePreview(activeTrack)}
              className="flex items-center justify-center gap-1.5 px-4 py-2.5 min-h-[44px] rounded-lg border border-slate-700 bg-[#0B0E14] hover:border-amber-500/60 text-slate-200 hover:text-amber-300 text-xs font-medium transition-colors whitespace-nowrap"
              title="Escuchar una muestra con el sonido actual"
            >
              <Play className="w-3.5 h-3.5" />
              <span>Probar sonido</span>
            </button>
            <button
              type="submit"
              disabled={isDesigningTone || !tonePrompt.trim()}
              className="flex items-center justify-center gap-2 px-5 py-2.5 min-h-[44px] rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 text-xs font-semibold transition-colors whitespace-nowrap"
            >
              <Volume2 className="w-4 h-4" />
              {isDesigningTone
                ? toneMode === 'create_new'
                  ? 'Sintetizando timbre...'
                  : 'Calibrando parámetros...'
                : toneMode === 'create_new'
                ? 'Crear sonido nuevo IA'
                : 'Ajustar parámetros IA'}
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {quickTonePrompts.map((qp) => (
              <button
                key={qp}
                type="button"
                onClick={() => setTonePrompt(qp)}
                className="text-[11px] text-slate-400 hover:text-amber-300 border border-slate-800 hover:border-slate-600 rounded-md px-2.5 py-1 transition-colors"
              >
                {qp}
              </button>
            ))}
          </div>
          {feedback && (
            <p
              className={`text-xs rounded-lg px-3 py-2 border ${
                feedback.type === 'error'
                  ? 'text-rose-300 bg-rose-500/10 border-rose-500/30'
                  : 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30'
              }`}
            >
              {feedback.text}
            </p>
          )}
        </form>

        {/* Save Current Sound With Custom Name + Reusable Library Across All Songs */}
        <div className="rounded-xl bg-[#0B0E14] border border-slate-800/90 p-3.5 sm:p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-semibold text-white">
                Guardar sonido con nombre y reutilizar en otras canciones
              </h4>
              <p className="text-[11px] text-slate-400">
                Guarda cualquier sonido IA o ajuste para cargarlo y seguir modificándolo en cualquier proyecto.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setToneMode('tweak_params');
                promptInputRef.current?.focus();
              }}
              className="px-3 py-1.5 min-h-[34px] rounded-lg border border-sky-500/40 bg-sky-500/10 hover:bg-sky-500/20 text-sky-300 text-[11px] font-semibold transition-colors"
            >
              Modificar este sonido con IA
            </button>
          </div>

          <form onSubmit={handleSaveCurrentAiSound} className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={saveSoundName}
              onChange={(e) => setSaveSoundName(e.target.value)}
              placeholder={`Nombre (ej. ${activeTrack.tone.toneLabel || 'Distorsión Power Delay'})`}
              maxLength={60}
              className="flex-1 bg-[#131722] border border-slate-700 focus:border-amber-500 rounded-lg px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 outline-none min-h-[40px]"
            />
            <button
              type="submit"
              className="flex items-center justify-center gap-1.5 px-4 py-2 min-h-[40px] rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold transition-colors whitespace-nowrap"
            >
              <BookmarkPlus className="w-3.5 h-3.5" />
              <span>Guardar en Mis Sonidos IA</span>
            </button>
          </form>

          {savedSounds.length > 0 && (
            <div className="space-y-1.5 pt-1">
              <div className="text-[11px] font-medium text-slate-400">
                Mis sonidos guardados ({savedSounds.length}) — pulsa para usar en {activeTrack.name}:
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {savedSounds.map((preset) => (
                  <div
                    key={preset.id}
                    className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-[#131722] border border-slate-800 hover:border-amber-500/50 transition-colors"
                  >
                    <button
                      type="button"
                      onClick={() => handleApplySavedSound(preset)}
                      className="flex-1 min-w-0 text-left"
                    >
                      <div className="text-xs font-semibold text-white truncate">{preset.name}</div>
                      <div className="text-[10px] text-slate-400 truncate">
                        {preset.tone.customSynth
                          ? SYNTH_ENGINE_LABELS[preset.tone.customSynth.synthEngine]
                          : INSTRUMENT_LABELS[preset.instrumentHint]}{' '}
                        · Delay {Math.round(preset.tone.delayMix)}% · Rev {Math.round(preset.tone.reverbMix)}%
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteSavedSound(preset.id)}
                      className="p-1.5 rounded text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 shrink-0"
                      title="Eliminar sonido guardado"
                      aria-label={`Eliminar ${preset.name}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Tactile Rotary Knobs Rack */}
        <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-12 gap-4 pt-2 border-t border-slate-800/70">
          <TouchRotaryKnob
            label="Ganancia"
            value={activeTrack.tone.gain}
            defaultValue={55}
            accentColor="#F59E0B"
            onChange={(v) => updateTone('gain', v)}
          />
          <TouchRotaryKnob
            label="Saturación"
            value={activeTrack.tone.drive}
            defaultValue={20}
            accentColor="#F43F5E"
            onChange={(v) => updateTone('drive', v)}
          />
          <TouchRotaryKnob
            label="Graves"
            value={activeTrack.tone.bass}
            defaultValue={55}
            accentColor="#94A3B8"
            onChange={(v) => updateTone('bass', v)}
          />
          <TouchRotaryKnob
            label="Medios"
            value={activeTrack.tone.mid}
            defaultValue={50}
            accentColor="#94A3B8"
            onChange={(v) => updateTone('mid', v)}
          />
          <TouchRotaryKnob
            label="Agudos"
            value={activeTrack.tone.treble}
            defaultValue={60}
            accentColor="#94A3B8"
            onChange={(v) => updateTone('treble', v)}
          />
          <TouchRotaryKnob
            label="Brillo Cuerda"
            value={activeTrack.tone.brightness}
            defaultValue={65}
            accentColor="#FBBF24"
            onChange={(v) => updateTone('brightness', v)}
          />
          <TouchRotaryKnob
            label="Resonancia"
            value={activeTrack.tone.bodyResonance}
            defaultValue={60}
            accentColor="#FBBF24"
            onChange={(v) => updateTone('bodyResonance', v)}
          />
          <TouchRotaryKnob
            label="Ataque Púa"
            value={activeTrack.tone.pickAttack}
            defaultValue={65}
            accentColor="#10B981"
            onChange={(v) => updateTone('pickAttack', v)}
          />
          <TouchRotaryKnob
            label="Reverb"
            value={activeTrack.tone.reverbMix}
            defaultValue={25}
            unit="%"
            accentColor="#38BDF8"
            onChange={(v) => updateTone('reverbMix', v)}
          />
          <TouchRotaryKnob
            label="Echo / Delay"
            value={activeTrack.tone.delayMix}
            defaultValue={15}
            unit="%"
            accentColor="#38BDF8"
            onChange={(v) => updateTone('delayMix', v)}
          />
          <TouchRotaryKnob
            label="Chorus"
            value={activeTrack.tone.chorusMix}
            defaultValue={10}
            unit="%"
            accentColor="#38BDF8"
            onChange={(v) => updateTone('chorusMix', v)}
          />
          <TouchRotaryKnob
            label="Compresor"
            value={activeTrack.tone.compression}
            defaultValue={40}
            unit="%"
            accentColor="#A78BFA"
            onChange={(v) => updateTone('compression', v)}
          />
        </div>
      </section>

      {/* Sound Banks Manager (.sf2 / Audio Samples / Built-in Studio Rigs) */}
      <section className="rounded-xl bg-[#121723] border border-slate-800/90 p-4 sm:p-6 space-y-4">
        <input
          ref={bankFileInputRef}
          type="file"
          multiple
          accept=".sf2,.wav,.mp3,.ogg,.flac,.m4a"
          className="hidden"
          onChange={(e) => {
            void handleBankFilesSelected(e.target.files);
            e.target.value = '';
          }}
        />
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
          <div className="flex items-start gap-2.5">
            <Disc3 className="w-5 h-5 text-sky-400 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-base font-semibold text-white">
                Bancos de Sonido (.sf2 SoundFont y Muestras Audio)
              </h3>
              <p className="text-xs text-slate-400">
                Añade bancos SoundFont 2 (.sf2) o muestras (.wav, .mp3, .ogg) para elegir un timbre distinto en cada pista.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isImportingBank}
            onClick={() => bankFileInputRef.current?.click()}
            className="flex items-center gap-2 px-4 py-2.5 min-h-[42px] rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 text-xs font-semibold transition-colors whitespace-nowrap"
          >
            <FolderPlus className="w-4 h-4" />
            <span>{isImportingBank ? 'Importando banco...' : 'Añadir banco (.sf2 / audio)'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
          {soundBanks.map((bank) => {
            const isAssigned = activeBankId === bank.id;
            return (
              <div
                key={bank.id}
                className={`rounded-xl border p-3 flex items-center justify-between gap-2 transition-colors ${
                  isAssigned
                    ? 'bg-sky-500/12 border-sky-500 text-white'
                    : 'bg-[#0B0E14] border-slate-800 text-slate-200 hover:border-slate-700'
                }`}
              >
                <button
                  type="button"
                  onClick={() => handleAssignSoundBank(activeTrackIndex, bank.id)}
                  className="flex-1 min-w-0 text-left space-y-0.5"
                >
                  <div className="text-xs font-semibold truncate flex items-center gap-1.5">
                    <span className="truncate">{bank.name}</span>
                    {isAssigned && (
                      <span className="text-[10px] font-mono text-sky-300 shrink-0">· Activo</span>
                    )}
                  </div>
                  <div className="text-[10px] text-slate-400 truncate">
                    {bank.kind === 'sf2'
                      ? `SoundFont 2 · ${bank.presets.length} ${bank.presets.length === 1 ? 'preset' : 'presets'}`
                      : bank.kind === 'audio_sample'
                      ? bank.presets[0]?.name || 'Muestra audio personalizada'
                      : `Banco integrado · ${bank.presets[0]?.name || 'Estudio HD'}`}
                  </div>
                </button>
                {!bank.isBuiltin && (
                  <button
                    type="button"
                    onClick={() => void onDeleteSoundBank(bank.id)}
                    className="p-2 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 shrink-0"
                    title="Eliminar banco personalizado"
                    aria-label={`Eliminar banco ${bank.name}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
};
