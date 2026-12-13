import React, { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ClipboardCopy,
  ClipboardPaste,
  CopyPlus,
  Minus,
  Music,
  Plus,
  Repeat,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { CHORD_LIBRARY, INSTRUMENT_LABELS, TUNING_PRESETS } from '../data/presets';
import { SoundBankRecord } from '../audio/soundBanks';
import {
  ALL_NOTE_DURATIONS,
  ALL_TUPLET_OPTIONS,
  DYNAMIC_CHANGE_OPTIONS,
  DYNAMIC_MARK_OPTIONS,
  DURATION_NAMES_ES,
  NoteFigureIcon,
  RestFigureIcon,
  TEMPO_MARKING_OPTIONS,
  TupletFigureIcon,
} from './NotationIcons';
import { BufferedNumberInput } from './BufferedNumberInput';
import {
  CursorPosition,
  DynamicChange,
  DynamicMark,
  InstrumentType,
  NoteDuration,
  TabBeat,
  TabMeasure,
  TabNote,
  TabProject,
  TabTrack,
  TempoMarking,
  TimeSignature,
  TrackProminence,
  TupletSpec,
  beatDurationToQuarterBeats,
  getEffectiveTuplet,
  midiToNoteName,
} from '../types/music';

export type InspectorTab = 'note' | 'measure' | 'track';
export type TimeSigScope = 'single' | 'count' | 'forward' | 'all';
export type TempoScope = 'until_next' | 'to_end';

interface ScoreInspectorProps {
  isOpen: boolean;
  activeTab: InspectorTab;
  onChangeTab: (tab: InspectorTab) => void;
  onClose: () => void;
  project: TabProject;
  track: TabTrack;
  measure: TabMeasure;
  beat: TabBeat | undefined;
  note: TabNote | undefined;
  cursor: CursorPosition;
  hasCopiedMeasure: boolean;
  onSelectString: (sIdx: number) => void;
  onSetNoteFret: (fret: number) => void;
  onClearNote: () => void;
  onToggleTie: () => void;
  onUpdateNoteProps: (patch: Partial<TabNote>) => void;
  onSetBeatDuration: (duration: NoteDuration) => void;
  onToggleBeatFlag: (flag: 'dotted' | 'doubleDotted' | 'triplet' | 'isRest') => void;
  onSetBeatTuplet: (tuplet: TupletSpec | null) => void;
  onSetBeatDynamicMark: (mark: DynamicMark | null) => void;
  onSetBeatDynamicChange: (change: DynamicChange | null) => void;
  onSetBeatTempoMarking: (marking: TempoMarking | null) => void;
  onUpdateBeatProps: (patch: Partial<TabBeat>) => void;
  onSetBeatBrush: (brush: 'up' | 'down' | null) => void;
  onSetBeatChord: (chordName: string | undefined) => void;
  onInsertBeat: (where: 'before' | 'after') => void;
  onDeleteBeat: () => void;
  onSetMeasureTimeSignature: (ts: TimeSignature, scope: TimeSigScope, measureCount?: number) => void;
  onFitMeasureBeatsToTimeSig: () => void;
  onSetMeasureTempo: (tempo: number, scope: TempoScope) => void;
  onSetMeasureStopSound: (measureIndex: number, enabled: boolean, allTracks: boolean) => void;
  onUpdateMeasureMeta: (patch: Partial<TabMeasure>) => void;
  onCopyMeasure: () => void;
  onPasteMeasure: () => void;
  onDuplicateMeasure: () => void;
  onInsertMeasure: (where: 'before' | 'after') => void;
  onClearMeasure: () => void;
  onDeleteMeasure: () => void;
  onTransposeMeasure: (semitones: number) => void;
  soundBanks?: SoundBankRecord[];
  onUpdateTrackMeta: (patch: Partial<TabTrack>) => void;
  onChangeTrackTuningPreset: (presetId: string) => void;
  onAdjustStringTuning: (sIdx: number, delta: number) => void;
  onSetTrackStringsCount: (count: number) => void;
  onAddManualTrack: (instrument: InstrumentType) => void;
  onDuplicateTrack: () => void;
  onDeleteTrack: () => void;
  onTransposeTrack: (semitones: number) => void;
  onUpdateProjectMeta: (patch: Partial<TabProject>) => void;
  onSimplifyAllMeasures: () => void;
}

const TIME_SIG_PRESETS: TimeSignature[] = [
  { numerator: 4, denominator: 4 },
  { numerator: 3, denominator: 4 },
  { numerator: 6, denominator: 8 },
  { numerator: 2, denominator: 4 },
  { numerator: 5, denominator: 4 },
  { numerator: 7, denominator: 8 },
  { numerator: 9, denominator: 8 },
  { numerator: 12, denominator: 8 },
];

const KEY_SIGNATURES = [
  'C', 'Am', 'G', 'Em', 'D', 'Bm', 'A', 'F#m', 'E', 'C#m',
  'F', 'Dm', 'Bb', 'Gm', 'Eb', 'Cm', 'Ab', 'Fm',
];

const SECTION_SUGGESTIONS = ['Intro', 'Estrofa', 'Pre-Coro', 'Estribillo', 'Puente', 'Solo', 'Outro'];

const DRUM_PIECES = [
  { midi: 36, label: 'Bombo (Kick)', short: 'KD' },
  { midi: 38, label: 'Caja (Snare)', short: 'SN' },
  { midi: 37, label: 'Aro (Rimshot)', short: 'RM' },
  { midi: 42, label: 'Hi-Hat Cerrado', short: 'HH' },
  { midi: 44, label: 'Hi-Hat Pedal', short: 'HP' },
  { midi: 46, label: 'Hi-Hat Abierto', short: 'OH' },
  { midi: 49, label: 'Crash 1', short: 'CR' },
  { midi: 57, label: 'Crash 2', short: 'C2' },
  { midi: 51, label: 'Ride', short: 'RD' },
  { midi: 48, label: 'Tom Agudo', short: 'T1' },
  { midi: 45, label: 'Tom Medio', short: 'T2' },
  { midi: 41, label: 'Tom Base', short: 'T3' },
];

export const ScoreInspector: React.FC<ScoreInspectorProps> = ({
  isOpen,
  activeTab,
  onChangeTab,
  onClose,
  project,
  track,
  measure,
  beat,
  note,
  cursor,
  hasCopiedMeasure,
  onSelectString,
  onSetNoteFret,
  onClearNote,
  onToggleTie,
  onUpdateNoteProps,
  onSetBeatDuration,
  onToggleBeatFlag,
  onSetBeatTuplet,
  onSetBeatDynamicMark,
  onSetBeatDynamicChange,
  onSetBeatTempoMarking,
  onUpdateBeatProps,
  onSetBeatBrush,
  onSetBeatChord,
  onInsertBeat,
  onDeleteBeat,
  onSetMeasureTimeSignature,
  onFitMeasureBeatsToTimeSig,
  onSetMeasureTempo,
  onSetMeasureStopSound,
  onUpdateMeasureMeta,
  onCopyMeasure,
  onPasteMeasure,
  onDuplicateMeasure,
  onInsertMeasure,
  onClearMeasure,
  onDeleteMeasure,
  onTransposeMeasure,
  soundBanks = [],
  onUpdateTrackMeta,
  onChangeTrackTuningPreset,
  onAdjustStringTuning,
  onSetTrackStringsCount,
  onAddManualTrack,
  onDuplicateTrack,
  onDeleteTrack,
  onTransposeTrack,
  onUpdateProjectMeta,
  onSimplifyAllMeasures,
}) => {
  const [timeSigScope, setTimeSigScope] = useState<TimeSigScope>('single');
  const [timeSigCount, setTimeSigCount] = useState<number>(4);
  const [tempoScope, setTempoScope] = useState<TempoScope>('until_next');
  const [tempoDraft, setTempoDraft] = useState<string>('');
  const [baseBpmDraft, setBaseBpmDraft] = useState<string>(String(project.bpm));
  const [newTrackInstrument, setNewTrackInstrument] = useState<InstrumentType>('electric_crunch');

  const effectiveMeasureTempo = React.useMemo(() => {
    let active = project.bpm || 120;
    for (let i = 0; i <= cursor.measureIndex; i++) {
      const mTempo = track.measures[i]?.tempo;
      if (mTempo && mTempo > 0) active = mTempo;
    }
    return active;
  }, [cursor.measureIndex, project.bpm, track.measures]);

  useEffect(() => {
    setTempoDraft(measure.tempo !== undefined ? String(measure.tempo) : '');
  }, [cursor.measureIndex, measure.tempo]);

  useEffect(() => {
    setBaseBpmDraft(String(project.bpm));
  }, [project.bpm]);

  if (!isOpen) return null;

  const isDrum = track.instrument === 'drums';
  const curTs = measure.timeSignature || project.timeSignature;
  const expectedQuarters = curTs.numerator * (4 / curTs.denominator);
  const actualQuarters = measure.beats.reduce((sum, b) => sum + beatDurationToQuarterBeats(b), 0);
  const fillRatio = Math.min(1.5, actualQuarters / Math.max(0.25, expectedQuarters));
  const isBarMatched = Math.abs(actualQuarters - expectedQuarters) < 0.01;
  const activeBeatTuplet = beat ? getEffectiveTuplet(beat) : null;

  const activeTuningPresetId =
    TUNING_PRESETS.find((tp) => tp.tuning.join(',') === track.tuning.join(','))?.id || 'custom';

  return (
    <aside
      className="fixed inset-y-0 right-0 z-40 w-full max-w-[360px] lg:static lg:w-[340px] lg:shrink-0 bg-[#101522] border-l border-slate-800 flex flex-col shadow-2xl lg:shadow-none"
      aria-label="Inspector Guitar Pro"
    >
      {/* Inspector Header */}
      <div className="shrink-0 px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2 bg-[#0C101A]">
        <div className="flex items-center gap-2 min-w-0">
          <SlidersHorizontal className="w-4 h-4 text-amber-400 shrink-0" />
          <h2 className="text-sm font-semibold text-white truncate">Inspector de Partitura</h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="min-w-[36px] min-h-[36px] rounded-lg border border-slate-800 text-slate-400 hover:text-white flex items-center justify-center"
          aria-label="Cerrar inspector"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Tab Switcher */}
      <div className="shrink-0 grid grid-cols-3 gap-1 p-1.5 bg-[#0B0E14] border-b border-slate-800">
        {(
          [
            { id: 'note', label: 'Nota / Pulso' },
            { id: 'measure', label: 'Compás' },
            { id: 'track', label: 'Pista / Obra' },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => onChangeTab(t.id)}
            className={`min-h-[38px] rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
              activeTab === t.id
                ? 'bg-amber-500 text-slate-950'
                : 'text-slate-400 hover:text-white hover:bg-slate-800/50'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Inspector Scrollable Body */}
      <div className="flex-1 overflow-y-auto p-4 pb-20 lg:pb-4 space-y-5 text-xs">
        {activeTab === 'note' && (
          <>
            {/* Position summary & String Switcher */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between text-slate-400">
                <span>
                  Compás {measure.number} · Pulso {cursor.beatIndex + 1}/{measure.beats.length}
                </span>
                <span className="font-mono text-amber-400">
                  Cuerda {cursor.stringIndex + 1}
                </span>
              </div>

              <div className="grid grid-cols-6 gap-1">
                {Array.from({ length: track.strings }, (_, sIdx) => {
                  const hasNote = beat?.notes.some((n) => n.string === sIdx);
                  return (
                    <button
                      key={sIdx}
                      type="button"
                      onClick={() => onSelectString(sIdx)}
                      className={`min-h-[38px] rounded-lg border font-mono font-semibold transition-colors ${
                        cursor.stringIndex === sIdx
                          ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300'
                          : hasNote
                          ? 'bg-[#171E30] border-amber-500/40 text-amber-200'
                          : 'bg-[#0B0E14] border-slate-800 text-slate-400 hover:text-white'
                      }`}
                    >
                      {isDrum ? `L${sIdx + 1}` : midiToNoteName((track.tuning[sIdx] ?? 64) + (track.capo || 0)).replace(/[0-9]/g, '')}
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Pitch / Fret OR Drum Kit Piece Picker */}
            <section className="space-y-2.5 pt-3 border-t border-slate-800/80">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold text-slate-200">
                  {isDrum ? 'Pieza de Batería' : 'Traste y Altura'}
                </h3>
                {note ? (
                  <button
                    type="button"
                    onClick={onClearNote}
                    className="text-rose-400 hover:text-rose-300 font-medium"
                  >
                    Borrar nota
                  </button>
                ) : beat?.isRest || !beat?.notes.length ? (
                  <button
                    type="button"
                    onClick={onDeleteBeat}
                    disabled={measure.beats.length <= 1}
                    className="text-rose-400 hover:text-rose-300 disabled:opacity-35 font-medium"
                    title={
                      measure.beats.length <= 1
                        ? 'El compás necesita al menos 1 pulso'
                        : 'Eliminar este silencio del compás'
                    }
                  >
                    Borrar silencio
                  </button>
                ) : null}
              </div>

              {isDrum ? (
                <div className="grid grid-cols-2 gap-1.5">
                  {DRUM_PIECES.map((dp) => (
                    <button
                      key={dp.midi}
                      type="button"
                      onClick={() => onSetNoteFret(dp.midi)}
                      className={`min-h-[38px] px-2.5 rounded-lg border text-left flex items-center justify-between transition-colors ${
                        note?.fret === dp.midi
                          ? 'bg-amber-500/20 border-amber-500 text-amber-200'
                          : 'bg-[#0B0E14] border-slate-800 text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      <span className="truncate">{dp.label}</span>
                      <span className="font-mono text-[10px] text-slate-500">{dp.short}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onSetNoteFret(Math.max(0, (note?.fret ?? 1) - 1))}
                      className="min-w-[44px] min-h-[42px] rounded-lg bg-[#0B0E14] border border-slate-700 hover:border-slate-500 text-white flex items-center justify-center"
                      aria-label="Bajar un traste"
                    >
                      <Minus className="w-4 h-4" />
                    </button>
                    <input
                      type="number"
                      min={0}
                      max={24}
                      value={note ? note.fret : ''}
                      placeholder="—"
                      onChange={(e) => {
                        const val = parseInt(e.target.value, 10);
                        if (!Number.isNaN(val)) onSetNoteFret(Math.max(0, Math.min(24, val)));
                      }}
                      className="flex-1 min-h-[42px] rounded-lg bg-[#0B0E14] border border-slate-700 focus:border-amber-500 text-center font-mono text-base font-bold text-amber-400 outline-none"
                      aria-label="Número de traste"
                    />
                    <button
                      type="button"
                      onClick={() => onSetNoteFret(Math.min(24, (note?.fret ?? -1) + 1))}
                      className="min-w-[44px] min-h-[42px] rounded-lg bg-[#0B0E14] border border-slate-700 hover:border-slate-500 text-white flex items-center justify-center"
                      aria-label="Subir un traste"
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                  </div>
                  {note && (
                    <p className="text-[11px] text-slate-400">
                      Nota resultante:{' '}
                      <span className="font-mono font-semibold text-slate-200">
                        {midiToNoteName((track.tuning[cursor.stringIndex] ?? 64) + (track.capo || 0) + note.fret)}
                      </span>
                    </p>
                  )}
                </div>
              )}
            </section>

            {/* Duration & Rhythm */}
            <section className="space-y-2.5 pt-3 border-t border-slate-800/80">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold text-slate-200">Figura Rítmica y Pulso</h3>
                <span className="text-[11px] text-amber-300 font-medium">
                  {DURATION_NAMES_ES[beat?.duration || '4']}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1">
                {ALL_NOTE_DURATIONS.map((dur) => (
                  <button
                    key={dur}
                    type="button"
                    onClick={() => onSetBeatDuration(dur)}
                    className={`min-h-[38px] rounded-lg border flex items-center gap-1.5 px-2 transition-colors ${
                      beat?.duration === dur
                        ? 'bg-amber-500 text-slate-950 border-amber-400 font-semibold'
                        : 'bg-[#0B0E14] border-slate-800 text-slate-200 hover:border-slate-600'
                    }`}
                    title={DURATION_NAMES_ES[dur]}
                    aria-label={DURATION_NAMES_ES[dur]}
                  >
                    <NoteFigureIcon duration={dur} className="w-4 h-4 shrink-0" />
                    <span className="text-[10px] truncate">{DURATION_NAMES_ES[dur]}</span>
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-5 gap-1">
                <button
                  type="button"
                  onClick={() => onToggleBeatFlag('dotted')}
                  className={`min-h-[36px] rounded-lg border font-mono font-semibold text-[11px] ${
                    beat?.dotted
                      ? 'bg-amber-500/20 border-amber-500 text-amber-300'
                      : 'bg-[#0B0E14] border-slate-800 text-slate-300'
                  }`}
                  title="Puntillo simple (×1.5)"
                >
                  Punt. .
                </button>
                <button
                  type="button"
                  onClick={() => onToggleBeatFlag('doubleDotted')}
                  className={`min-h-[36px] rounded-lg border font-mono font-semibold text-[11px] ${
                    beat?.doubleDotted
                      ? 'bg-amber-500/20 border-amber-500 text-amber-300'
                      : 'bg-[#0B0E14] border-slate-800 text-slate-300'
                  }`}
                  title="Doble puntillo (×1.75)"
                >
                  Doble ..
                </button>
                <button
                  type="button"
                  onClick={() => onToggleBeatFlag('isRest')}
                  className={`min-h-[36px] rounded-lg border font-medium flex items-center justify-center gap-1 ${
                    beat?.isRest
                      ? 'bg-slate-700 border-slate-500 text-white'
                      : 'bg-[#0B0E14] border-slate-800 text-slate-300'
                  }`}
                  title="Silencio"
                >
                  <RestFigureIcon className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onSetBeatBrush(beat?.brush === 'down' ? null : 'down')}
                  className={`min-h-[36px] rounded-lg border font-semibold flex items-center justify-center gap-1 ${
                    beat?.brush === 'down'
                      ? 'bg-amber-500/20 border-amber-500 text-amber-300'
                      : 'bg-[#0B0E14] border-slate-800 text-slate-300'
                  }`}
                  title="Rasgueo abajo"
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onSetBeatBrush(beat?.brush === 'up' ? null : 'up')}
                  className={`min-h-[36px] rounded-lg border font-semibold flex items-center justify-center gap-1 ${
                    beat?.brush === 'up'
                      ? 'bg-amber-500/20 border-amber-500 text-amber-300'
                      : 'bg-[#0B0E14] border-slate-800 text-slate-300'
                  }`}
                  title="Rasgueo arriba"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Tuplet / Division Selector */}
              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-400">División irregular (Tuplets)</span>
                  {activeBeatTuplet && (
                    <span className="font-mono text-sky-400 font-semibold">
                      {activeBeatTuplet.actual}:{activeBeatTuplet.normal}
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-4 gap-1">
                  {ALL_TUPLET_OPTIONS.map((opt) => {
                    const isMatch =
                      (!opt.tuplet && !activeBeatTuplet) ||
                      (opt.tuplet &&
                        activeBeatTuplet &&
                        opt.tuplet.actual === activeBeatTuplet.actual &&
                        opt.tuplet.normal === activeBeatTuplet.normal);
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onSetBeatTuplet(opt.tuplet)}
                        className={`min-h-[34px] px-1.5 rounded-lg border flex items-center justify-center gap-1 text-[10px] font-medium transition-colors ${
                          isMatch
                            ? 'bg-sky-500/20 border-sky-500 text-sky-200 font-semibold'
                            : 'bg-[#0B0E14] border-slate-800 text-slate-300 hover:border-slate-600'
                        }`}
                        title={opt.label}
                      >
                        {opt.tuplet ? (
                          <>
                            <TupletFigureIcon number={opt.tuplet.actual} className="w-4 h-3.5 shrink-0" />
                            <span className="truncate">{opt.label.split(' ')[0]}</span>
                          </>
                        ) : (
                          <span>Normal</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-3 gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() => onInsertBeat('before')}
                  className="min-h-[36px] rounded-lg bg-[#0B0E14] border border-slate-800 hover:border-slate-600 text-slate-200 font-medium"
                >
                  + Pulso antes
                </button>
                <button
                  type="button"
                  onClick={() => onInsertBeat('after')}
                  className="min-h-[36px] rounded-lg bg-[#0B0E14] border border-slate-800 hover:border-slate-600 text-slate-200 font-medium"
                >
                  + Pulso después
                </button>
                <button
                  type="button"
                  onClick={onDeleteBeat}
                  disabled={measure.beats.length <= 1}
                  className="min-h-[36px] rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-300 disabled:opacity-35 font-medium"
                  title={
                    measure.beats.length <= 1
                      ? 'El compás necesita al menos 1 pulso'
                      : 'Eliminar este silencio o pulso del compás'
                  }
                >
                  {beat?.isRest || !beat?.notes.length ? 'Quitar silencio' : 'Quitar pulso'}
                </button>
              </div>
            </section>

            {/* Dynamics & Expression */}
            <section className="space-y-2.5 pt-3 border-t border-slate-800/80">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold text-slate-200">Dinámica, Expresión y Técnicas</h3>
                <span className="font-mono text-slate-400">Vel: {note?.velocity ?? 94}</span>
              </div>

              <div className="grid grid-cols-5 gap-1">
                {DYNAMIC_MARK_OPTIONS.map((d) => {
                  const active =
                    beat?.dynamicMark === d.mark ||
                    (!beat?.dynamicMark && note && Math.abs((note.velocity ?? 92) - d.velocity) <= 7);
                  return (
                    <button
                      key={d.mark}
                      type="button"
                      onClick={() =>
                        onSetBeatDynamicMark(beat?.dynamicMark === d.mark ? null : d.mark)
                      }
                      className={`min-h-[32px] rounded border font-mono italic text-[11px] font-bold ${
                        active
                          ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300'
                          : 'bg-[#0B0E14] border-slate-800 text-slate-300 hover:text-white'
                      }`}
                      title={d.label}
                    >
                      {d.mark}
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                {DYNAMIC_CHANGE_OPTIONS.map((dc) => {
                  const active = beat?.dynamicChange === dc.change;
                  return (
                    <button
                      key={dc.change}
                      type="button"
                      onClick={() => {
                        if (active) {
                          onSetBeatDynamicChange(null);
                        } else {
                          onUpdateBeatProps({
                            dynamicChange: dc.change,
                            dynamicChangeBeats: beat?.dynamicChangeBeats || 4,
                            dynamicTargetMark:
                              beat?.dynamicTargetMark ?? (dc.change === 'crescendo' ? 'ff' : 'pp'),
                            dynamicTargetVelocity:
                              beat?.dynamicTargetVelocity ?? (dc.change === 'crescendo' ? 116 : 38),
                          });
                        }
                      }}
                      className={`min-h-[32px] px-2 rounded-lg border text-[11px] font-medium ${
                        active
                          ? 'bg-amber-500/20 border-amber-500 text-amber-200'
                          : 'bg-[#0B0E14] border-slate-800 text-slate-300 hover:border-slate-600'
                      }`}
                      title={dc.label}
                    >
                      {dc.symbol}
                    </button>
                  );
                })}
              </div>

              {beat?.dynamicChange && (
                <div className="p-2.5 rounded-lg bg-[#0B0E14] border border-amber-500/35 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-amber-300 font-medium">
                      {beat.dynamicChange === 'crescendo' ? 'Crescendo' : 'Diminuendo'} — Parámetros
                    </span>
                    <span className="font-mono text-[10px] text-slate-400">
                      {beat.dynamicChangeBeats || 4} pulsos → {beat.dynamicTargetMark || `${beat.dynamicTargetVelocity ?? 104}`}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-1">
                      <span className="text-[10px] text-slate-400 block">Durante (notas/pulsos)</span>
                      <BufferedNumberInput
                        value={beat.dynamicChangeBeats || 4}
                        min={1}
                        max={32}
                        maxDigits={2}
                        fallback={4}
                        ariaLabel="Duración del regulador en notas o pulsos"
                        onCommit={(val) => onUpdateBeatProps({ dynamicChangeBeats: val })}
                        className="w-full min-h-[34px] px-2 rounded bg-[#121723] border border-slate-700 focus:border-amber-500 font-mono text-center text-white outline-none"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[10px] text-slate-400 block">
                        Volumen destino ({beat.dynamicTargetVelocity ?? (beat.dynamicChange === 'crescendo' ? 116 : 38)})
                      </span>
                      <BufferedNumberInput
                        value={beat.dynamicTargetVelocity ?? (beat.dynamicChange === 'crescendo' ? 116 : 38)}
                        min={20}
                        max={127}
                        step={4}
                        maxDigits={3}
                        fallback={beat.dynamicChange === 'crescendo' ? 116 : 38}
                        ariaLabel="Volumen destino entre 20 y 127"
                        onCommit={(val) =>
                          onUpdateBeatProps({
                            dynamicTargetVelocity: val,
                            dynamicTargetMark: null,
                          })
                        }
                        className="w-full min-h-[34px] px-2 rounded bg-[#121723] border border-slate-700 focus:border-amber-500 font-mono text-center text-amber-300 outline-none"
                      />
                    </label>
                  </div>
                  <div className="grid grid-cols-4 gap-1">
                    {DYNAMIC_MARK_OPTIONS.slice(0, 8).map((dm) => (
                      <button
                        key={dm.mark}
                        type="button"
                        onClick={() =>
                          onUpdateBeatProps({
                            dynamicTargetMark: dm.mark,
                            dynamicTargetVelocity: dm.velocity,
                          })
                        }
                        className={`min-h-[26px] rounded border font-mono italic text-[10px] font-bold ${
                          beat.dynamicTargetMark === dm.mark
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

              <div className="grid grid-cols-2 gap-1.5">
                {TEMPO_MARKING_OPTIONS.map((tm) => {
                  const active = beat?.tempoMarking === tm.marking;
                  return (
                    <button
                      key={tm.marking}
                      type="button"
                      onClick={() => {
                        if (active) {
                          onSetBeatTempoMarking(null);
                        } else if (tm.marking === 'accelerando' || tm.marking === 'ritardando') {
                          const defaultBpm =
                            tm.marking === 'accelerando'
                              ? Math.min(300, effectiveMeasureTempo + 30)
                              : Math.max(30, effectiveMeasureTempo - 25);
                          onUpdateBeatProps({
                            tempoMarking: tm.marking,
                            tempoChangeBeats: beat?.tempoChangeBeats || 4,
                            tempoTargetBpm: beat?.tempoTargetBpm || defaultBpm,
                          });
                        } else {
                          onSetBeatTempoMarking(tm.marking);
                        }
                      }}
                      className={`min-h-[32px] px-2 rounded-lg border text-[11px] font-medium ${
                        active
                          ? 'bg-sky-500/20 border-sky-500 text-sky-200'
                          : 'bg-[#0B0E14] border-slate-800 text-slate-300 hover:border-slate-600'
                      }`}
                      title={tm.label}
                    >
                      {tm.label.split(' ')[0]} ({tm.symbol})
                    </button>
                  );
                })}
              </div>

              {(beat?.tempoMarking === 'accelerando' || beat?.tempoMarking === 'ritardando') && (
                <div className="p-2.5 rounded-lg bg-[#0B0E14] border border-sky-500/35 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-sky-300 font-medium">
                      {beat.tempoMarking === 'accelerando' ? 'Accelerando' : 'Ritardando'} — Parámetros
                    </span>
                    <span className="font-mono text-[10px] text-slate-400">
                      {beat.tempoChangeBeats || 4} pulsos → {beat.tempoTargetBpm || effectiveMeasureTempo} BPM
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-1">
                      <span className="text-[10px] text-slate-400 block">Durante (notas/pulsos)</span>
                      <BufferedNumberInput
                        value={beat.tempoChangeBeats || 4}
                        min={1}
                        max={32}
                        maxDigits={2}
                        fallback={4}
                        ariaLabel="Duración del cambio de tempo en notas o pulsos"
                        onCommit={(val) => onUpdateBeatProps({ tempoChangeBeats: val })}
                        className="w-full min-h-[34px] px-2 rounded bg-[#121723] border border-slate-700 focus:border-sky-500 font-mono text-center text-white outline-none"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[10px] text-slate-400 block">Tempo destino (BPM)</span>
                      <BufferedNumberInput
                        value={beat.tempoTargetBpm || effectiveMeasureTempo}
                        min={30}
                        max={300}
                        step={5}
                        maxDigits={3}
                        fallback={effectiveMeasureTempo}
                        ariaLabel="Tempo destino en BPM"
                        onCommit={(val) => onUpdateBeatProps({ tempoTargetBpm: val })}
                        className="w-full min-h-[34px] px-2 rounded bg-[#121723] border border-slate-700 focus:border-sky-500 font-mono text-center text-sky-300 outline-none"
                      />
                    </label>
                  </div>
                </div>
              )}

              <input
                type="range"
                min={20}
                max={127}
                disabled={!note}
                value={note?.velocity ?? 94}
                onChange={(e) => onUpdateNoteProps({ velocity: Number(e.target.value) })}
                className="w-full accent-emerald-500 disabled:opacity-35"
                aria-label="Velocidad de la nota"
              />

              {/* Full Articulations & Techniques */}
              <div className="grid grid-cols-3 gap-1.5">
                {[
                  { key: 'tie' as const, label: '⌒ Ligar nota' },
                  { key: 'hammerOn' as const, label: 'H Hammer-On' },
                  { key: 'pullOff' as const, label: 'P Pull-Off' },
                  { key: 'slide' as const, label: '/ Slide' },
                  { key: 'slideIn' as const, label: '↗ Slide In' },
                  { key: 'slideOut' as const, label: '↘ Slide Out' },
                  { key: 'vibrato' as const, label: '~ Vibrato' },
                  { key: 'wideVibrato' as const, label: '≈ Vib. Ancho' },
                  { key: 'harmonic' as const, label: '‹› Armónico' },
                  { key: 'pinchHarmonic' as const, label: 'A.H. Pinch' },
                  { key: 'tap' as const, label: 'T Tapping' },
                  { key: 'letRing' as const, label: 'L.R. Let Ring' },
                  { key: 'palmMute' as const, label: 'P.M. Mute' },
                  { key: 'staccato' as const, label: '• Staccato' },
                  { key: 'accent' as const, label: '> Acento' },
                  { key: 'heavyAccent' as const, label: '^ Marcato' },
                  { key: 'trill' as const, label: 'tr Trino' },
                  { key: 'tremolo' as const, label: '/// Trémolo' },
                  { key: 'fadeIn' as const, label: '< Fade In' },
                  { key: 'whammy' as const, label: 'w/ Whammy' },
                  { key: 'slap' as const, label: 'SL Slap' },
                  { key: 'pop' as const, label: 'PO Pop' },
                  { key: 'dead' as const, label: 'x Muerta' },
                  { key: 'ghost' as const, label: '() Fantasma' },
                ].map((tech) => {
                  const active = Boolean(note?.[tech.key]);
                  const isTie = tech.key === 'tie';
                  const disabled = isTie ? isDrum : !note;
                  return (
                    <button
                      key={tech.key}
                      type="button"
                      disabled={disabled}
                      onClick={() => {
                        if (isTie) {
                          onToggleTie();
                        } else {
                          onUpdateNoteProps({ [tech.key]: !active });
                        }
                      }}
                      className={`min-h-[34px] px-1.5 rounded-lg border font-mono text-[10px] font-medium truncate disabled:opacity-35 transition-colors ${
                        active
                          ? 'bg-amber-500 text-slate-950 border-amber-400 font-bold shadow-sm'
                          : 'bg-[#0B0E14] border-slate-800 text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      {tech.label}
                    </button>
                  );
                })}
              </div>

              {/* Pick Stroke selector */}
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={!note || isDrum}
                  onClick={() =>
                    onUpdateNoteProps({ pickStroke: note?.pickStroke === 'down' ? null : 'down' })
                  }
                  className={`min-h-[32px] rounded-lg border font-mono text-[11px] disabled:opacity-35 transition-colors ${
                    note?.pickStroke === 'down'
                      ? 'bg-amber-500 text-slate-950 border-amber-400 font-bold shadow-sm'
                      : 'bg-[#0B0E14] border-slate-800 text-slate-300'
                  }`}
                >
                  Π Púa Abajo
                </button>
                <button
                  type="button"
                  disabled={!note || isDrum}
                  onClick={() =>
                    onUpdateNoteProps({ pickStroke: note?.pickStroke === 'up' ? null : 'up' })
                  }
                  className={`min-h-[32px] rounded-lg border font-mono text-[11px] disabled:opacity-35 transition-colors ${
                    note?.pickStroke === 'up'
                      ? 'bg-amber-500 text-slate-950 border-amber-400 font-bold shadow-sm'
                      : 'bg-[#0B0E14] border-slate-800 text-slate-300'
                  }`}
                >
                  V Púa Arriba
                </button>
              </div>

              {/* Bend selector */}
              <div className="space-y-1.5">
                <span className="text-[11px] text-slate-400 block">Bend (Estiramiento de cuerda)</span>
                <div className="grid grid-cols-6 gap-1">
                  {[
                    { label: 'Sin', val: undefined },
                    { label: '¼', val: 0.5 },
                    { label: '½', val: 1 },
                    { label: '1T', val: 2 },
                    { label: '1½', val: 3 },
                    { label: '2T', val: 4 },
                  ].map((b) => (
                    <button
                      key={b.label}
                      type="button"
                      disabled={!note || isDrum}
                      onClick={() => onUpdateNoteProps({ bend: b.val })}
                      className={`min-h-[34px] rounded-lg border font-mono text-[11px] disabled:opacity-35 transition-colors ${
                        (note?.bend ?? undefined) === b.val
                          ? 'bg-amber-500 text-slate-950 border-amber-400 font-bold shadow-sm'
                          : 'bg-[#0B0E14] border-slate-800 text-slate-300'
                      }`}
                    >
                      {b.label}
                    </button>
                  ))}
                </div>
              </div>
            </section>

            {/* Custom Chord Label */}
            <section className="space-y-2 pt-3 border-t border-slate-800/80">
              <h3 className="font-semibold text-slate-200">Cifrado / Acorde del Pulso</h3>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={beat?.chordName || ''}
                  onChange={(e) => onSetBeatChord(e.target.value ? e.target.value.slice(0, 16) : undefined)}
                  placeholder="Ej. F#m7b5, Cadd9..."
                  className="flex-1 min-h-[38px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-700 focus:border-amber-500 text-slate-100 outline-none"
                />
                {beat?.chordName && (
                  <button
                    type="button"
                    onClick={() => onSetBeatChord(undefined)}
                    className="min-h-[38px] px-2.5 rounded-lg bg-slate-800 text-slate-300 hover:text-white"
                  >
                    Quitar
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-1">
                {CHORD_LIBRARY.slice(0, 8).map((c) => (
                  <button
                    key={c.name}
                    type="button"
                    onClick={() => onSetBeatChord(c.name)}
                    className="px-2 py-1 rounded bg-[#0B0E14] border border-slate-800 hover:border-amber-500/60 font-mono text-[11px] text-slate-300"
                  >
                    {c.name}
                  </button>
                ))}
              </div>
            </section>
          </>
        )}

        {activeTab === 'measure' && (
          <>
            {/* Time Signature Editor */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold text-slate-200">Tipo de Compás (Métrica)</h3>
                <span className="font-mono font-bold text-amber-400">
                  {curTs.numerator}/{curTs.denominator}
                </span>
              </div>

              {/* Scope */}
              <div className="grid grid-cols-2 gap-1.5">
                {[
                  { id: 'single' as const, label: 'Solo este compás' },
                  { id: 'count' as const, label: 'Elegir cuántos compases' },
                  { id: 'forward' as const, label: 'Hasta el final' },
                  { id: 'all' as const, label: 'Toda la obra' },
                ].map((sc) => (
                  <button
                    key={sc.id}
                    type="button"
                    onClick={() => setTimeSigScope(sc.id)}
                    className={`min-h-[36px] px-2 rounded-lg border text-[11px] font-medium transition-colors ${
                      timeSigScope === sc.id
                        ? 'bg-amber-500/20 border-amber-500 text-amber-200'
                        : 'bg-[#0B0E14] border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {sc.label}
                  </button>
                ))}
              </div>

              {timeSigScope === 'count' && (
                <div className="p-2.5 rounded-lg bg-[#0B0E14] border border-amber-500/40 flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-300">
                    Desde compás {measure.number}, aplicar a:
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <input
                      type="number"
                      min={1}
                      max={Math.max(1, track.measures.length - cursor.measureIndex)}
                      value={timeSigCount}
                      onChange={(e) =>
                        setTimeSigCount(
                          Math.max(
                            1,
                            Math.min(
                              Math.max(1, track.measures.length - cursor.measureIndex),
                              Number(e.target.value) || 1
                            )
                          )
                        )
                      }
                      className="w-14 min-h-[32px] px-2 rounded bg-[#131722] border border-slate-700 font-mono text-center text-xs text-amber-300 outline-none"
                    />
                    <span className="text-[11px] text-slate-400">comp.</span>
                    <button
                      type="button"
                      onClick={() => onSetMeasureTimeSignature(curTs, 'count', timeSigCount)}
                      className="min-h-[32px] px-2.5 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 text-[11px] font-semibold"
                    >
                      Aplicar
                    </button>
                  </div>
                </div>
              )}

              {/* Quick Time Signatures */}
              <div className="grid grid-cols-4 gap-1.5">
                {TIME_SIG_PRESETS.map((ts) => {
                  const active = curTs.numerator === ts.numerator && curTs.denominator === ts.denominator;
                  return (
                    <button
                      key={`${ts.numerator}/${ts.denominator}`}
                      type="button"
                      onClick={() => onSetMeasureTimeSignature(ts, timeSigScope, timeSigCount)}
                      className={`min-h-[38px] rounded-lg border font-mono font-bold ${
                        active
                          ? 'bg-amber-500 text-slate-950 border-amber-400'
                          : 'bg-[#0B0E14] border-slate-800 text-slate-200 hover:border-slate-600'
                      }`}
                    >
                      {ts.numerator}/{ts.denominator}
                    </button>
                  );
                })}
              </div>

              {/* Custom Numerator / Denominator */}
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400 block">Numerador (1–16)</span>
                  <input
                    type="number"
                    min={1}
                    max={16}
                    value={curTs.numerator}
                    onChange={(e) => {
                      const n = Math.max(1, Math.min(16, Number(e.target.value) || 4));
                      onSetMeasureTimeSignature({ ...curTs, numerator: n }, timeSigScope, timeSigCount);
                    }}
                    className="w-full min-h-[38px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-700 font-mono text-white outline-none"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400 block">Denominador</span>
                  <select
                    value={curTs.denominator}
                    onChange={(e) =>
                      onSetMeasureTimeSignature(
                        { ...curTs, denominator: Number(e.target.value) as 2 | 4 | 8 | 16 },
                        timeSigScope,
                        timeSigCount
                      )
                    }
                    className="w-full min-h-[38px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-700 font-mono text-white outline-none"
                  >
                    <option value={2}>2 (Blanca)</option>
                    <option value={4}>4 (Negra)</option>
                    <option value={8}>8 (Corchea)</option>
                    <option value={16}>16 (Semicorchea)</option>
                  </select>
                </label>
              </div>

              {/* Bar Fill Meter */}
              <div className="p-2.5 rounded-lg bg-[#0B0E14] border border-slate-800 space-y-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-400">Duración actual del compás</span>
                  <span
                    className={`font-mono font-semibold ${
                      isBarMatched
                        ? 'text-emerald-400'
                        : actualQuarters > expectedQuarters
                        ? 'text-rose-400'
                        : 'text-amber-400'
                    }`}
                  >
                    {actualQuarters.toFixed(2).replace(/\.00$/, '')} / {expectedQuarters} negras
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full transition-all ${
                      isBarMatched
                        ? 'bg-emerald-500'
                        : actualQuarters > expectedQuarters
                        ? 'bg-rose-500'
                        : 'bg-amber-500'
                    }`}
                    style={{ width: `${Math.min(100, Math.round(fillRatio * 100))}%` }}
                  />
                </div>
                {!isBarMatched && (
                  <button
                    type="button"
                    onClick={onFitMeasureBeatsToTimeSig}
                    className="w-full min-h-[34px] rounded-md bg-amber-500/20 border border-amber-500/50 hover:bg-amber-500/30 text-amber-200 font-medium text-xs transition-colors"
                  >
                    Ajustar pulsos automáticamente al compás
                  </button>
                )}
              </div>
            </section>

            {/* Section, Measure Tempo, Repeats */}
            <section className="space-y-3 pt-3 border-t border-slate-800/80">
              <h3 className="font-semibold text-slate-200">Sección, Tempo y Repeticiones</h3>

              <div className="space-y-1.5">
                <span className="text-[11px] text-slate-400 block">Marcador de Sección</span>
                <input
                  type="text"
                  value={measure.section || ''}
                  onChange={(e) =>
                    onUpdateMeasureMeta({
                      section: e.target.value ? e.target.value.slice(0, 32) : undefined,
                    })
                  }
                  placeholder="Ej. Intro, Estribillo, Solo..."
                  className="w-full min-h-[38px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-700 text-white outline-none"
                />
                <div className="flex flex-wrap gap-1">
                  {SECTION_SUGGESTIONS.map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      onClick={() => onUpdateMeasureMeta({ section: sec })}
                      className="px-2 py-1 rounded bg-[#0B0E14] border border-slate-800 hover:border-amber-500/60 text-[11px] text-slate-300"
                    >
                      {sec}
                    </button>
                  ))}
                </div>
              </div>

              <div className="p-2.5 rounded-lg bg-[#0B0E14] border border-slate-800 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-300 font-medium">
                    Tempo desde compás #{measure.number}
                  </span>
                  <span className="font-mono text-[11px] text-sky-400">
                    Activo: {effectiveMeasureTempo} BPM
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-1.5">
                  {[
                    { id: 'until_next' as const, label: 'Hasta la siguiente marca' },
                    { id: 'to_end' as const, label: 'Hasta el final' },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setTempoScope(opt.id)}
                      className={`min-h-[34px] px-2 rounded-lg border text-[11px] font-medium transition-colors ${
                        tempoScope === opt.id
                          ? 'bg-sky-500/20 border-sky-500 text-sky-200'
                          : 'bg-[#121723] border-slate-800 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      const next = Math.max(30, effectiveMeasureTempo - 5);
                      setTempoDraft(String(next));
                      onSetMeasureTempo(next, tempoScope);
                    }}
                    className="min-w-[34px] min-h-[38px] rounded-lg bg-[#121723] border border-slate-700 text-slate-200 font-mono text-xs"
                  >
                    -5
                  </button>
                  <input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={tempoDraft}
                    placeholder={`${effectiveMeasureTempo}`}
                    onChange={(e) => {
                      const digits = e.target.value.replace(/[^0-9]/g, '').slice(0, 3);
                      setTempoDraft(digits);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        const parsed = parseInt(tempoDraft, 10);
                        if (!Number.isNaN(parsed)) {
                          const clamped = Math.max(30, Math.min(300, parsed));
                          setTempoDraft(String(clamped));
                          onSetMeasureTempo(clamped, tempoScope);
                        }
                        e.currentTarget.blur();
                      }
                    }}
                    className="flex-1 min-w-0 min-h-[38px] px-2.5 rounded-lg bg-[#121723] border border-slate-700 focus:border-sky-500 font-mono text-center text-white outline-none"
                    aria-label="Tempo del compás en BPM"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const next = Math.min(300, effectiveMeasureTempo + 5);
                      setTempoDraft(String(next));
                      onSetMeasureTempo(next, tempoScope);
                    }}
                    className="min-w-[34px] min-h-[38px] rounded-lg bg-[#121723] border border-slate-700 text-slate-200 font-mono text-xs"
                  >
                    +5
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const parsed = parseInt(tempoDraft, 10);
                      const clamped = Math.max(
                        30,
                        Math.min(300, Number.isNaN(parsed) ? effectiveMeasureTempo : parsed)
                      );
                      setTempoDraft(String(clamped));
                      onSetMeasureTempo(clamped, tempoScope);
                    }}
                    className="min-h-[38px] px-3 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs whitespace-nowrap"
                  >
                    Aplicar
                  </button>
                </div>

                {measure.tempo !== undefined && (
                  <button
                    type="button"
                    onClick={() => {
                      setTempoDraft('');
                      onUpdateMeasureMeta({ tempo: undefined });
                    }}
                    className="w-full min-h-[32px] rounded-md bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px]"
                  >
                    Quitar marca de tempo de este compás
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => onUpdateMeasureMeta({ repeatStart: !measure.repeatStart })}
                  className={`min-h-[38px] px-2.5 rounded-lg border flex items-center justify-center gap-1.5 font-medium ${
                    measure.repeatStart
                      ? 'bg-amber-500/20 border-amber-500 text-amber-200'
                      : 'bg-[#0B0E14] border-slate-800 text-slate-300'
                  }`}
                >
                  <Repeat className="w-3.5 h-3.5" />
                  Inicio |:
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateMeasureMeta({ repeatEnd: measure.repeatEnd ? undefined : 2 })
                  }
                  className={`min-h-[38px] px-2.5 rounded-lg border flex items-center justify-center gap-1.5 font-medium ${
                    measure.repeatEnd
                      ? 'bg-amber-500/20 border-amber-500 text-amber-200'
                      : 'bg-[#0B0E14] border-slate-800 text-slate-300'
                  }`}
                >
                  <Repeat className="w-3.5 h-3.5" />
                  Fin :| {measure.repeatEnd ? `x${measure.repeatEnd}` : ''}
                </button>
              </div>
              {measure.repeatEnd && (
                <label className="flex items-center justify-between gap-2 bg-[#0B0E14] border border-slate-800 rounded-lg px-3 py-2">
                  <span className="text-slate-300">Número de repeticiones:</span>
                  <input
                    type="number"
                    min={2}
                    max={8}
                    value={measure.repeatEnd}
                    onChange={(e) =>
                      onUpdateMeasureMeta({
                        repeatEnd: Math.max(2, Math.min(8, Number(e.target.value) || 2)),
                      })
                    }
                    className="w-16 text-center font-mono bg-slate-900 border border-slate-700 rounded py-1 text-white"
                  />
                </label>
              )}
              <div className="p-2.5 rounded-lg bg-[#0B0E14] border border-slate-800 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-slate-200">
                    Apagar sonido al finalizar compás #{measure.number}
                  </span>
                  <span
                    className={`font-mono text-[10px] font-semibold ${
                      measure.stopSoundAtEnd ? 'text-rose-400' : 'text-slate-500'
                    }`}
                  >
                    {measure.stopSoundAtEnd ? 'Activo' : 'Normal'}
                  </span>
                </div>
                <p className="text-[10px] text-slate-400 leading-relaxed">
                  Corta las colas y silencia el audio exactamente al terminar este compás.
                </p>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      onSetMeasureStopSound(
                        cursor.measureIndex,
                        !(measure.stopSoundAtEnd && measure.stopSoundAllTracks),
                        true
                      )
                    }
                    className={`min-h-[34px] px-2 rounded-lg border text-[11px] font-medium transition-colors ${
                      measure.stopSoundAtEnd && measure.stopSoundAllTracks
                        ? 'bg-rose-500/20 border-rose-500 text-rose-200'
                        : 'bg-[#121723] border-slate-800 text-slate-300 hover:border-slate-600'
                    }`}
                  >
                    🔇 Toda la obra
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onSetMeasureStopSound(
                        cursor.measureIndex,
                        !(measure.stopSoundAtEnd && !measure.stopSoundAllTracks),
                        false
                      )
                    }
                    className={`min-h-[34px] px-2 rounded-lg border text-[11px] font-medium transition-colors ${
                      measure.stopSoundAtEnd && !measure.stopSoundAllTracks
                        ? 'bg-rose-500/20 border-rose-500 text-rose-200'
                        : 'bg-[#121723] border-slate-800 text-slate-300 hover:border-slate-600'
                    }`}
                  >
                    🔇 Solo esta pista
                  </button>
                </div>
              </div>
            </section>

            {/* Measure Edit Tools */}
            <section className="space-y-2 pt-3 border-t border-slate-800/80">
              <h3 className="font-semibold text-slate-200">Edición de Compás</h3>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={onCopyMeasure}
                  className="min-h-[38px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-800 hover:border-slate-600 text-slate-200 flex items-center justify-center gap-1.5"
                >
                  <ClipboardCopy className="w-3.5 h-3.5" />
                  Copiar
                </button>
                <button
                  type="button"
                  disabled={!hasCopiedMeasure}
                  onClick={onPasteMeasure}
                  className="min-h-[38px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-800 hover:border-slate-600 text-slate-200 disabled:opacity-35 flex items-center justify-center gap-1.5"
                >
                  <ClipboardPaste className="w-3.5 h-3.5" />
                  Pegar
                </button>
                <button
                  type="button"
                  onClick={() => onInsertMeasure('before')}
                  className="min-h-[38px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-800 hover:border-slate-600 text-slate-200"
                >
                  + Compás antes
                </button>
                <button
                  type="button"
                  onClick={() => onInsertMeasure('after')}
                  className="min-h-[38px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-800 hover:border-slate-600 text-slate-200"
                >
                  + Compás después
                </button>
                <button
                  type="button"
                  onClick={onDuplicateMeasure}
                  className="min-h-[38px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-800 hover:border-slate-600 text-slate-200 flex items-center justify-center gap-1.5"
                >
                  <CopyPlus className="w-3.5 h-3.5" />
                  Duplicar
                </button>
                <button
                  type="button"
                  onClick={onClearMeasure}
                  className="min-h-[38px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-800 hover:border-amber-500/50 text-slate-200"
                >
                  Limpiar notas
                </button>
                <button
                  type="button"
                  disabled={isDrum}
                  onClick={() => onTransposeMeasure(-1)}
                  className="min-h-[38px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-800 hover:border-slate-600 text-slate-200 disabled:opacity-35"
                >
                  Transponer -1
                </button>
                <button
                  type="button"
                  disabled={isDrum}
                  onClick={() => onTransposeMeasure(1)}
                  className="min-h-[38px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-800 hover:border-slate-600 text-slate-200 disabled:opacity-35"
                >
                  Transponer +1
                </button>
              </div>
              <button
                type="button"
                disabled={track.measures.length <= 1}
                onClick={onDeleteMeasure}
                className="w-full min-h-[38px] rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-300 disabled:opacity-35 flex items-center justify-center gap-1.5 font-medium"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Eliminar compás actual
              </button>
            </section>
          </>
        )}

        {activeTab === 'track' && (
          <>
            {/* Active Track Settings */}
            <section className="space-y-3">
              <h3 className="font-semibold text-slate-200">Pista Activa</h3>
              <label className="space-y-1 block">
                <span className="text-[11px] text-slate-400 block">Nombre de la pista</span>
                <input
                  type="text"
                  value={track.name}
                  onChange={(e) => onUpdateTrackMeta({ name: e.target.value.slice(0, 48) })}
                  className="w-full min-h-[38px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-700 text-white outline-none"
                />
              </label>

              <label className="space-y-1 block">
                <span className="text-[11px] text-slate-400 block">Instrumento</span>
                <select
                  value={track.instrument}
                  onChange={(e) =>
                    onUpdateTrackMeta({ instrument: e.target.value as InstrumentType })
                  }
                  className="w-full min-h-[38px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-700 text-white outline-none"
                >
                  {Object.entries(INSTRUMENT_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>

              {soundBanks.length > 0 && (() => {
                const selectedBankId = track.soundBankId || soundBanks[0]?.id || 'builtin_studio_hd';
                const selectedBank = soundBanks.find((b) => b.id === selectedBankId) || soundBanks[0];
                return (
                  <div className="space-y-2">
                    <label className="space-y-1 block">
                      <span className="text-[11px] text-slate-400 block">Banco de Sonido</span>
                      <select
                        value={selectedBankId}
                        onChange={(e) => {
                          const nextBank = soundBanks.find((b) => b.id === e.target.value);
                          onUpdateTrackMeta({
                            soundBankId: e.target.value,
                            soundBankPreset: nextBank?.defaultPresetIndex ?? 0,
                          });
                        }}
                        className="w-full min-h-[38px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-700 text-white outline-none"
                      >
                        {soundBanks.map((bank) => (
                          <option key={bank.id} value={bank.id}>
                            {bank.isBuiltin ? bank.name : `★ ${bank.name}`}
                          </option>
                        ))}
                      </select>
                    </label>
                    {selectedBank && selectedBank.presets.length > 1 && (
                      <label className="space-y-1 block">
                        <span className="text-[11px] text-slate-400 block">Preset del Banco (.sf2)</span>
                        <select
                          value={track.soundBankPreset ?? selectedBank.defaultPresetIndex ?? 0}
                          onChange={(e) =>
                            onUpdateTrackMeta({ soundBankPreset: Number(e.target.value) })
                          }
                          className="w-full min-h-[36px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-700 text-amber-200 outline-none"
                        >
                          {selectedBank.presets.map((pr) => (
                            <option key={pr.presetIndex} value={pr.presetIndex}>
                              B{pr.bank}:P{pr.program} — {pr.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                  </div>
                );
              })()}

              <div className="space-y-1.5">
                <span className="text-[11px] text-slate-400 block">Presencia en mezcla (Unísono / Destacar)</span>
                <div className="grid grid-cols-4 gap-1">
                  {(
                    [
                      { id: 'background', label: 'Fondo' },
                      { id: 'normal', label: 'Unísono' },
                      { id: 'featured', label: 'Destacar +' },
                      { id: 'lead', label: 'Solista ++' },
                    ] as { id: TrackProminence; label: string }[]
                  ).map((opt) => {
                    const active = (track.prominence || 'normal') === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onUpdateTrackMeta({ prominence: opt.id })}
                        className={`min-h-[32px] px-1.5 rounded-lg border text-[10px] font-semibold transition-colors ${
                          active
                            ? 'bg-amber-500/25 border-amber-500 text-amber-200'
                            : 'bg-[#0B0E14] border-slate-800 text-slate-300 hover:border-slate-600'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {!isDrum && (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-1">
                      <span className="text-[11px] text-slate-400 block">Cuerdas</span>
                      <select
                        value={track.strings}
                        onChange={(e) => onSetTrackStringsCount(Number(e.target.value))}
                        className="w-full min-h-[38px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-700 font-mono text-white outline-none"
                      >
                        {[4, 5, 6, 7, 8].map((n) => (
                          <option key={n} value={n}>
                            {n} cuerdas
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="text-[11px] text-slate-400 block">Capotraste</span>
                      <select
                        value={track.capo || 0}
                        onChange={(e) => onUpdateTrackMeta({ capo: Number(e.target.value) })}
                        className="w-full min-h-[38px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-700 font-mono text-white outline-none"
                      >
                        {Array.from({ length: 13 }, (_, c) => (
                          <option key={c} value={c}>
                            {c === 0 ? 'Sin capo' : `Traste ${c}`}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <label className="space-y-1 block">
                    <span className="text-[11px] text-slate-400 block">Preset de Afinación</span>
                    <select
                      value={activeTuningPresetId}
                      onChange={(e) => onChangeTrackTuningPreset(e.target.value)}
                      className="w-full min-h-[38px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-700 text-white outline-none"
                    >
                      {TUNING_PRESETS.map((tp) => (
                        <option key={tp.id} value={tp.id}>
                          {tp.label}
                        </option>
                      ))}
                      <option value="custom">Personalizada</option>
                    </select>
                  </label>

                  {/* Per-String Tuning Editor */}
                  <div className="space-y-1.5">
                    <span className="text-[11px] text-slate-400 block">
                      Afinación cuerda por cuerda
                    </span>
                    <div className="space-y-1">
                      {Array.from({ length: track.strings }, (_, sIdx) => (
                        <div
                          key={sIdx}
                          className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-[#0B0E14] border border-slate-800"
                        >
                          <span className="text-slate-400">Cuerda {sIdx + 1}</span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => onAdjustStringTuning(sIdx, -1)}
                              className="w-7 h-7 rounded bg-slate-800 hover:bg-slate-700 text-white font-mono"
                            >
                              -
                            </button>
                            <span className="font-mono font-bold text-amber-400 w-10 text-center">
                              {midiToNoteName(track.tuning[sIdx] ?? 64)}
                            </span>
                            <button
                              type="button"
                              onClick={() => onAdjustStringTuning(sIdx, 1)}
                              className="w-7 h-7 rounded bg-slate-800 hover:bg-slate-700 text-white font-mono"
                            >
                              +
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => onTransposeTrack(-1)}
                      className="min-h-[36px] rounded-lg bg-[#0B0E14] border border-slate-800 hover:border-slate-600 text-slate-200"
                    >
                      Transponer pista -1
                    </button>
                    <button
                      type="button"
                      onClick={() => onTransposeTrack(1)}
                      className="min-h-[36px] rounded-lg bg-[#0B0E14] border border-slate-800 hover:border-slate-600 text-slate-200"
                    >
                      Transponer pista +1
                    </button>
                  </div>
                </>
              )}

              <div className="grid grid-cols-2 gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={onDuplicateTrack}
                  className="min-h-[38px] rounded-lg bg-[#0B0E14] border border-slate-800 hover:border-slate-600 text-slate-200"
                >
                  Duplicar pista
                </button>
                <button
                  type="button"
                  disabled={project.tracks.length <= 1}
                  onClick={onDeleteTrack}
                  className="min-h-[38px] rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-300 disabled:opacity-35"
                >
                  Eliminar pista
                </button>
              </div>
            </section>

            {/* Add Manual Track */}
            <section className="space-y-2.5 pt-3 border-t border-slate-800/80">
              <h3 className="font-semibold text-slate-200">Añadir Nueva Pista Manual</h3>
              <div className="flex gap-1.5">
                <select
                  value={newTrackInstrument}
                  onChange={(e) => setNewTrackInstrument(e.target.value as InstrumentType)}
                  className="flex-1 min-h-[38px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-700 text-white outline-none"
                >
                  {Object.entries(INSTRUMENT_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => onAddManualTrack(newTrackInstrument)}
                  className="min-h-[38px] px-3 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold flex items-center gap-1 whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Añadir
                </button>
              </div>
            </section>

            {/* Project Global Metadata */}
            <section className="space-y-2.5 pt-3 border-t border-slate-800/80">
              <h3 className="font-semibold text-slate-200 flex items-center gap-1.5">
                <Music className="w-3.5 h-3.5 text-amber-400" />
                Propiedades de la Obra
              </h3>
              <label className="space-y-1 block">
                <span className="text-[11px] text-slate-400 block">Título</span>
                <input
                  type="text"
                  value={project.title}
                  onChange={(e) => onUpdateProjectMeta({ title: e.target.value.slice(0, 120) })}
                  className="w-full min-h-[38px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-700 text-white outline-none"
                />
              </label>
              <label className="space-y-1 block">
                <span className="text-[11px] text-slate-400 block">Artista / Compositor</span>
                <input
                  type="text"
                  value={project.artist}
                  onChange={(e) => onUpdateProjectMeta({ artist: e.target.value.slice(0, 80) })}
                  className="w-full min-h-[38px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-700 text-white outline-none"
                />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400 block">Tonalidad</span>
                  <select
                    value={project.keySignature}
                    onChange={(e) => onUpdateProjectMeta({ keySignature: e.target.value })}
                    className="w-full min-h-[38px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-700 font-mono text-white outline-none"
                  >
                    {KEY_SIGNATURES.map((ks) => (
                      <option key={ks} value={ks}>
                        {ks}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400 block">Tempo Inicial (BPM)</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={baseBpmDraft}
                    onChange={(e) => {
                      const digits = e.target.value.replace(/[^0-9]/g, '').slice(0, 3);
                      setBaseBpmDraft(digits);
                    }}
                    onBlur={() => {
                      const parsed = parseInt(baseBpmDraft, 10);
                      const clamped = Math.max(30, Math.min(300, Number.isNaN(parsed) ? project.bpm : parsed));
                      setBaseBpmDraft(String(clamped));
                      onUpdateProjectMeta({ bpm: clamped });
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        const parsed = parseInt(baseBpmDraft, 10);
                        const clamped = Math.max(30, Math.min(300, Number.isNaN(parsed) ? project.bpm : parsed));
                        setBaseBpmDraft(String(clamped));
                        onUpdateProjectMeta({ bpm: clamped });
                        e.currentTarget.blur();
                      }
                    }}
                    className="w-full min-h-[38px] px-2.5 rounded-lg bg-[#0B0E14] border border-slate-700 font-mono text-white outline-none"
                  />
                </label>
              </div>
              <div className="pt-2 border-t border-slate-800/70 space-y-1.5">
                <button
                  type="button"
                  onClick={onSimplifyAllMeasures}
                  className="w-full min-h-[38px] px-3 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/45 text-amber-200 font-semibold text-xs transition-colors"
                >
                  Simplificar compases de toda la obra
                </button>
                <p className="text-[11px] text-slate-400 leading-snug">
                  Simplifica silencios redundantes y ajusta la métrica de todos los compases en todas las pistas de la obra.
                </p>
              </div>
            </section>
          </>
        )}
      </div>
    </aside>
  );
};
