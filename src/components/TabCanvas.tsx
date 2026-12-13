import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { DRUM_ROW_LABELS, DRUM_TUNING } from '../data/presets';
import {
  CursorPosition,
  DisplayNotationMode,
  NoteDuration,
  PlaybackHead,
  TabBeat,
  TabMeasure,
  TabNote,
  TabTrack,
  TimeSignature,
  beatDurationToQuarterBeats,
  computeMetricBeamGroups,
  getBeamLevelCount,
  getEffectiveTuplet,
  isBeamableDuration,
  midiToPitchClass,
} from '../types/music';

interface TabCanvasProps {
  track: TabTrack;
  trackIndex: number;
  cursor: CursorPosition;
  playbackHead: PlaybackHead | null;
  zoom: number;
  displayMode: DisplayNotationMode;
  isPlaying: boolean;
  scrollToStartToken?: number;
  onChangeZoom?: (nextZoom: number) => void;
  onSelectCell: (measureIndex: number, beatIndex: number, stringIndex: number) => void;
  onSetNoteFret: (measureIndex: number, beatIndex: number, stringIndex: number, fret: number) => void;
  onToggleDrumCell: (measureIndex: number, beatIndex: number, stringIndex: number, defaultMidi: number) => void;
  onAddMeasure: () => void;
  onAddBeatToMeasure: (measureIndex: number) => void;
  onInspectMeasure: (measureIndex: number) => void;
  onInspectNote: (measureIndex: number, beatIndex: number, stringIndex: number) => void;
}

const BEAT_WIDTH_MAP: Record<NoteDuration, number> = {
  '0': 74,
  '1': 64,
  '2': 48,
  '4': 34,
  '8': 26,
  '16': 22,
  '32': 19,
  '64': 18,
  '128': 17,
};

const REST_GLYPH_MAP: Record<NoteDuration, string> = {
  '0': '𝄺',
  '1': '𝄻',
  '2': '𝄼',
  '4': '𝄽',
  '8': '𝄾',
  '16': '𝄿',
  '32': '𝅀',
  '64': '𝅁',
  '128': '𝅂',
};

const DIATONIC_PITCH_TABLE: Array<{ step: number; sharp: boolean }> = [
  { step: 0, sharp: false }, // C
  { step: 0, sharp: true }, // C#
  { step: 1, sharp: false }, // D
  { step: 1, sharp: true }, // D#
  { step: 2, sharp: false }, // E
  { step: 3, sharp: false }, // F
  { step: 3, sharp: true }, // F#
  { step: 4, sharp: false }, // G
  { step: 4, sharp: true }, // G#
  { step: 5, sharp: false }, // A
  { step: 5, sharp: true }, // A#
  { step: 6, sharp: false }, // B
];

function midiToWrittenDiatonic(midi: number, isBassClef: boolean): { stepFromBottomLine: number; sharp: boolean } {
  // Guitar & Bass standard notation sounds an octave lower than written (+12 semitones written)
  const writtenMidi = Math.max(24, Math.min(108, midi + 12));
  const pc = ((writtenMidi % 12) + 12) % 12;
  const octave = Math.floor(writtenMidi / 12) - 1;
  const info = DIATONIC_PITCH_TABLE[pc];
  const absStep = octave * 7 + info.step;
  // Treble bottom line = E4 (4*7 + 2 = 30), Bass bottom line = G2 (2*7 + 4 = 18)
  const bottomLineStep = isBassClef ? 18 : 30;
  return {
    stepFromBottomLine: absStep - bottomLineStep,
    sharp: info.sharp,
  };
}

function renderNoteLabel(note: TabNote, isDrum: boolean): string {
  if (note.dead) return 'x';
  if (isDrum) {
    return note.fret === 35
      ? 'B₂'
      : note.fret === 36
      ? 'B'
      : note.fret === 38 || note.fret === 40
      ? 'S'
      : note.fret === 37
      ? '×r'
      : note.fret === 42 || note.fret === 44
      ? '×'
      : note.fret === 46 || note.fret === 51
      ? '○'
      : note.fret === 49 || note.fret === 52 || note.fret === 55 || note.fret === 57
      ? '⊕'
      : 'T';
  }
  const base = note.harmonic || note.pinchHarmonic ? `‹${note.fret}›` : String(note.fret);
  return note.ghost ? `(${base})` : base;
}

function renderTechniqueBadges(beat: TabBeat): string[] {
  const tags: string[] = [];
  if (beat.notes.some((n) => n.palmMute)) tags.push('P.M.');
  const bendNote = beat.notes.find((n) => n.bend && n.bend > 0);
  if (bendNote?.bend) {
    tags.push(
      bendNote.bend <= 0.5
        ? 'B¼'
        : bendNote.bend === 1
        ? 'B½'
        : bendNote.bend === 2
        ? 'B1'
        : bendNote.bend === 3
        ? 'B1½'
        : 'B2'
    );
  }
  if (beat.notes.some((n) => n.wideVibrato)) tags.push('≈');
  else if (beat.notes.some((n) => n.vibrato)) tags.push('~');
  if (beat.notes.some((n) => n.hammerOn)) tags.push('H');
  if (beat.notes.some((n) => n.pullOff)) tags.push('P');
  if (beat.notes.some((n) => n.slide)) tags.push('/');
  if (beat.notes.some((n) => n.slideIn)) tags.push('↗');
  if (beat.notes.some((n) => n.slideOut)) tags.push('↘');
  if (beat.notes.some((n) => n.pinchHarmonic)) tags.push('A.H.');
  else if (beat.notes.some((n) => n.harmonic)) tags.push('‹›');
  if (beat.notes.some((n) => n.tap)) tags.push('T');
  if (beat.notes.some((n) => n.letRing)) tags.push('L.R.');
  if (beat.notes.some((n) => n.staccato)) tags.push('•');
  if (beat.notes.some((n) => n.heavyAccent)) tags.push('^');
  else if (beat.notes.some((n) => n.accent)) tags.push('>');
  if (beat.notes.some((n) => n.trill)) tags.push('tr');
  if (beat.notes.some((n) => n.tremolo)) tags.push('///');
  if (beat.notes.some((n) => n.fadeIn)) tags.push('<');
  if (beat.notes.some((n) => n.whammy)) tags.push('w/');
  if (beat.notes.some((n) => n.slap)) tags.push('SL');
  if (beat.notes.some((n) => n.pop)) tags.push('PO');
  if (beat.notes.some((n) => n.pickStroke === 'down')) tags.push('Π');
  else if (beat.notes.some((n) => n.pickStroke === 'up')) tags.push('V');
  if (beat.brush === 'down') tags.push('↓');
  if (beat.brush === 'up') tags.push('↑');
  return tags;
}

interface MeasureBlockProps {
  measure: TabMeasure;
  nextMeasure?: TabMeasure;
  mIdx: number;
  stringsCount: number;
  tuning: number[];
  capo: number;
  isDrum: boolean;
  isBass: boolean;
  scale: number;
  stringSpacing: number;
  staffHeight: number;
  showTimeSig: boolean;
  timeSig: TimeSignature | undefined;
  displayMode: DisplayNotationMode;
  playingBeatIndex: number;
  cursorBeatIndex: number;
  cursorStringIndex: number;
  registerMeasureRef: (mIdx: number, el: HTMLDivElement | null) => void;
  onCellPointerDown: (
    e: React.PointerEvent<HTMLDivElement>,
    mIdx: number,
    bIdx: number,
    sIdx: number,
    existingNote: TabNote | undefined
  ) => void;
  onCellPointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
  onCellPointerUp: (e: React.PointerEvent<HTMLDivElement>) => void;
  onInspectMeasure: (mIdx: number) => void;
  onInspectNote: (mIdx: number, bIdx: number, sIdx: number) => void;
  onSelectCell: (measureIndex: number, beatIndex: number, stringIndex: number) => void;
  onAddBeatToMeasure: (mIdx: number) => void;
}

const MeasureBlock: React.FC<MeasureBlockProps> = React.memo(
  ({
    measure,
    nextMeasure,
    mIdx,
    stringsCount,
    tuning,
    capo,
    isDrum,
    isBass,
    scale,
    stringSpacing,
    staffHeight,
    showTimeSig,
    timeSig,
    displayMode,
    playingBeatIndex,
    cursorBeatIndex,
    cursorStringIndex,
    registerMeasureRef,
    onCellPointerDown,
    onCellPointerMove,
    onCellPointerUp,
    onInspectMeasure,
    onInspectNote,
    onSelectCell,
    onAddBeatToMeasure,
  }) => {
    const isMeasurePlaying = playingBeatIndex >= 0;
    const isCursorMeasure = cursorBeatIndex >= 0;

    const expectedQ = timeSig ? timeSig.numerator * (4 / timeSig.denominator) : 4;
    const actualQ = measure.beats.reduce((sum, b) => sum + beatDurationToQuarterBeats(b), 0);
    const diffQ = actualQ - expectedQ;
    const isUnderfilled = diffQ < -0.025;
    const isOverfilled = diffQ > 0.025;

    const beatWidths = useMemo(
      () => measure.beats.map((b) => Math.max(15, Math.round((BEAT_WIDTH_MAP[b.duration] ?? 32) * scale))),
      [measure.beats, scale]
    );

    const { totalWidth, beatCenters } = useMemo(() => {
      let x = 0;
      const centers: number[] = [];
      for (const w of beatWidths) {
        centers.push(x + w / 2);
        x += w;
      }
      return { totalWidth: Math.max(24, x), beatCenters: centers };
    }, [beatWidths]);

    const beamGroups = useMemo(
      () => computeMetricBeamGroups(measure.beats, timeSig),
      [measure.beats, timeSig]
    );

    // Precompute tie segments (intra-measure, incoming from previous bar, outgoing to next bar)
    const tieArcs = useMemo(() => {
      const arcs: Array<{
        key: string;
        stringIndex: number;
        x1: number;
        x2: number;
        kind: 'full' | 'incoming' | 'outgoing';
        fromBeatIdx: number;
      }> = [];

      // Intra-measure & incoming ties
      for (let bIdx = 0; bIdx < measure.beats.length; bIdx++) {
        const beat = measure.beats[bIdx];
        if (!beat || beat.isRest) continue;
        for (const note of beat.notes) {
          if (!note.tie) continue;
          let prevLocalIdx = -1;
          for (let p = bIdx - 1; p >= 0; p--) {
            const pb = measure.beats[p];
            if (!pb || pb.isRest) continue;
            if (pb.notes.some((pn) => pn.string === note.string)) {
              prevLocalIdx = p;
              break;
            }
          }
          if (prevLocalIdx >= 0) {
            arcs.push({
              key: `tie_${mIdx}_${bIdx}_${note.string}`,
              stringIndex: note.string,
              x1: beatCenters[prevLocalIdx],
              x2: beatCenters[bIdx],
              kind: 'full',
              fromBeatIdx: prevLocalIdx,
            });
          } else {
            arcs.push({
              key: `tie_in_${mIdx}_${bIdx}_${note.string}`,
              stringIndex: note.string,
              x1: 0,
              x2: beatCenters[bIdx],
              kind: 'incoming',
              fromBeatIdx: bIdx,
            });
          }
        }
      }

      // Outgoing ties to next measure
      if (nextMeasure) {
        const tiedStringsNext = new Set<number>();
        for (const nb of nextMeasure.beats) {
          if (!nb || nb.isRest) continue;
          for (const nn of nb.notes) {
            if (nn.tie) tiedStringsNext.add(nn.string);
          }
          if (nb.notes.length > 0) break;
        }
        tiedStringsNext.forEach((sIdx) => {
          for (let bIdx = measure.beats.length - 1; bIdx >= 0; bIdx--) {
            const b = measure.beats[bIdx];
            if (!b || b.isRest) continue;
            if (b.notes.some((n) => n.string === sIdx)) {
              arcs.push({
                key: `tie_out_${mIdx}_${bIdx}_${sIdx}`,
                stringIndex: sIdx,
                x1: beatCenters[bIdx],
                x2: totalWidth,
                kind: 'outgoing',
                fromBeatIdx: bIdx,
              });
              break;
            }
          }
        });
      }

      return arcs;
    }, [beatCenters, mIdx, measure.beats, nextMeasure, totalWidth]);

    const rowYForString = useCallback(
      (sIdx: number) => (sIdx + 0.5) * stringSpacing,
      [stringSpacing]
    );

    const showScore = displayMode === 'score' || displayMode === 'both';
    const showTab = displayMode === 'tab' || displayMode === 'both';

    const hasTuplets = beamGroups.some((g) => g.tupletActual !== null);

    // Compact left-gutter widths shared across header, score & tab so columns align at any zoom
    const repeatBarWidth = Math.max(4, Math.round(5 * scale));
    const clefColWidth = Math.max(18, Math.round(24 * scale));
    const timeSigColWidth = Math.max(14, Math.round(18 * scale));

    // Standard notation SVG layout constants (scaled proportionally with zoom)
    const scoreLineGap = 5.5 * scale; // 5 lines: step 8 = top, step 4 = middle, step 0 = bottom
    const scoreStaffTop = (hasTuplets ? 21 : 17) * scale;
    const scoreHeight = (hasTuplets ? 68 : 60) * scale;

    const stepToScoreY = useCallback(
      (stepFromBottomLine: number) => scoreStaffTop + 4 * scoreLineGap - stepFromBottomLine * (scoreLineGap / 2),
      [scoreLineGap, scoreStaffTop]
    );

    const scoreNoteStepsByBeat = useMemo(() => {
      return measure.beats.map((beat) => {
        if (beat.isRest || beat.notes.length === 0) return [];
        return beat.notes.map((n) => {
          if (isDrum) {
            const drumSteps = [8, 7, 5, 3, 1, -1];
            return {
              note: n,
              step: drumSteps[Math.min(drumSteps.length - 1, Math.max(0, n.string))] ?? 4,
              sharp: false,
              isCross: n.fret === 42 || n.fret === 44 || n.fret === 46 || n.fret === 49 || n.fret === 51 || n.fret === 57 || n.fret === 37,
            };
          }
          const openMidi = tuning[n.string] ?? 52;
          const midi = openMidi + capo + n.fret;
          const mapped = midiToWrittenDiatonic(midi, isBass);
          return {
            note: n,
            step: mapped.stepFromBottomLine,
            sharp: mapped.sharp,
            isCross: Boolean(n.dead),
          };
        });
      });
    }, [capo, isBass, isDrum, measure.beats, tuning]);

    const getScoreGroupStemConfig = useCallback(
      (grpStart: number, grpEnd: number) => {
        const allSteps: number[] = [];
        for (let i = grpStart; i <= grpEnd; i++) {
          for (const e of scoreNoteStepsByBeat[i] || []) {
            allSteps.push(e.step);
          }
        }
        const gMin = allSteps.length > 0 ? Math.min(...allSteps) : 4;
        const gMax = allSteps.length > 0 ? Math.max(...allSteps) : 4;
        const gAvg = allSteps.length > 0 ? allSteps.reduce((a, b) => a + b, 0) / allSteps.length : 4;
        const distLow = Math.abs(4 - gMin);
        const distHigh = Math.abs(gMax - 4);
        const stemUp = distLow > distHigh ? true : distHigh > distLow ? false : gAvg < 4;
        const railY = stemUp
          ? Math.max(4 * scale, Math.min(scoreStaffTop - 4 * scale, stepToScoreY(gMax) - 14 * scale))
          : Math.min(
              scoreHeight - 4 * scale,
              Math.max(scoreStaffTop + 4 * scoreLineGap + 12 * scale, stepToScoreY(gMin) + 14 * scale)
            );
        return { stemUp, railY };
      },
      [scale, scoreHeight, scoreLineGap, scoreNoteStepsByBeat, scoreStaffTop, stepToScoreY]
    );

    // Tablature staff proportions matched to standard notation pentagram density
    const midString = (stringsCount - 1) / 2;
    const tabTopPad = (hasTuplets ? 18 : 12) * scale;
    const tabBottomPad = (hasTuplets ? 18 : 12) * scale;
    const tabFullHeight = tabTopPad + staffHeight + tabBottomPad;
    const tabTopRailY = (hasTuplets ? 10 : 4) * scale;
    const tabBottomRailY = tabFullHeight - (hasTuplets ? 10 : 4) * scale;
    const tabHalfBadge = 4.2 * scale;
    const tabSingleStemLen = 12 * scale;

    const getTabGroupStemConfig = useCallback(
      (grpStart: number, grpEnd: number) => {
        const strs: number[] = [];
        let maxLevels = 1;
        for (let i = grpStart; i <= grpEnd; i++) {
          const b = measure.beats[i];
          if (!b) continue;
          maxLevels = Math.max(maxLevels, getBeamLevelCount(b.duration));
          for (const n of b.notes || []) {
            strs.push(n.string);
          }
        }
        if (strs.length === 0) {
          return { stemUp: false, railY: tabBottomRailY };
        }
        const gMin = Math.min(...strs);
        const gMax = Math.max(...strs);
        const gAvg = strs.reduce((a, b) => a + b, 0) / strs.length;
        const distBottom = gMax - midString;
        const distTop = midString - gMin;
        const stemUp = distBottom > distTop + 0.05 ? true : distTop > distBottom + 0.05 ? false : gAvg >= midString;
        const levelExtra = Math.max(0, maxLevels - 1) * 2.6 * scale;
        const stemReach = 10.5 * scale + levelExtra;
        const railY = stemUp
          ? Math.max(tabTopRailY, tabTopPad + rowYForString(gMin) - tabHalfBadge - stemReach)
          : Math.min(tabBottomRailY, tabTopPad + rowYForString(gMax) + tabHalfBadge + stemReach);
        return { stemUp, railY };
      },
      [measure.beats, midString, rowYForString, scale, tabBottomRailY, tabHalfBadge, tabTopPad, tabTopRailY]
    );

    const renderBeamLevelSegments = (
      groupStart: number,
      groupEnd: number,
      stemTopY: number,
      beamYDirection: 1 | -1, // 1 = stack levels downward, -1 = stack levels upward
      color: string,
      maxLevelFilter = 5,
      stemXOffset = 0
    ) => {
      const elements: React.ReactNode[] = [];
      const groupSlice = measure.beats.slice(groupStart, groupEnd + 1);
      if (
        groupSlice.length < 2 ||
        !groupSlice.every((gb) => !gb.isRest && gb.notes.length > 0 && isBeamableDuration(gb.duration))
      ) {
        return elements;
      }

      const levelGap = 2.8 * scale;
      const primaryWidth = Math.max(1.2, 1.8 * scale);
      const subWidth = Math.max(1.0, 1.4 * scale);

      for (let lvl = 1; lvl <= maxLevelFilter; lvl++) {
        const barY = stemTopY + (lvl - 1) * levelGap * beamYDirection;
        if (lvl === 1) {
          elements.push(
            <line
              key={`beam_g_${groupStart}_lvl1`}
              x1={beatCenters[groupStart] + stemXOffset}
              y1={barY}
              x2={beatCenters[groupEnd] + stemXOffset}
              y2={barY}
              stroke={color}
              strokeWidth={primaryWidth}
              strokeLinecap="butt"
            />
          );
          continue;
        }

        let i = groupStart;
        while (i <= groupEnd) {
          if (getBeamLevelCount(measure.beats[i].duration) < lvl) {
            i++;
            continue;
          }
          const runStart = i;
          while (i <= groupEnd && getBeamLevelCount(measure.beats[i].duration) >= lvl) {
            i++;
          }
          const runEnd = i - 1;
          if (runEnd > runStart) {
            elements.push(
              <line
                key={`beam_g_${groupStart}_l${lvl}_${runStart}`}
                x1={beatCenters[runStart] + stemXOffset}
                y1={barY}
                x2={beatCenters[runEnd] + stemXOffset}
                y2={barY}
                stroke={color}
                strokeWidth={subWidth}
                strokeLinecap="butt"
              />
            );
          } else {
            // Partial hook beamlet pointing toward neighbor inside group
            const x = beatCenters[runStart] + stemXOffset;
            const dir = runStart < groupEnd ? 1 : -1;
            const stub = Math.min(6 * scale, (beatWidths[runStart] || 20 * scale) * 0.34);
            elements.push(
              <line
                key={`beam_g_${groupStart}_l${lvl}_hook_${runStart}`}
                x1={x}
                y1={barY}
                x2={x + dir * stub}
                y2={barY}
                stroke={color}
                strokeWidth={subWidth}
                strokeLinecap="butt"
              />
            );
          }
        }
      }
      return elements;
    };

    return (
      <div
        ref={(el) => registerMeasureRef(mIdx, el)}
        className={`relative flex flex-col transition-colors ${
          measure.stopSoundAtEnd
            ? 'border-r-2 border-r-rose-500'
            : isOverfilled
            ? 'border-r border-r-rose-500/70'
            : isUnderfilled
            ? 'border-r border-r-orange-500/70'
            : 'border-r border-r-slate-700/90'
        } ${mIdx === 0 ? 'border-l border-l-slate-600' : ''} ${
          isMeasurePlaying ? 'bg-amber-500/[0.04]' : isCursorMeasure ? 'bg-slate-800/15' : ''
        }`}
      >
        {/* Top Measure Header */}
        <div className="flex items-center justify-between px-1.5 h-5 text-[10px] gap-1.5">
          <button
            type="button"
            onClick={() => onInspectMeasure(mIdx)}
            className="flex items-center gap-1 hover:text-amber-300 transition-colors text-left"
            title="Editar compás, métrica, tempo, repeticiones y sección"
          >
            <span
              className={`font-mono font-semibold ${
                isOverfilled
                  ? 'text-rose-400'
                  : isUnderfilled
                  ? 'text-orange-400'
                  : 'text-slate-400'
              }`}
            >
              {measure.number}
            </span>
            {isOverfilled && <span className="font-mono text-[9px] text-rose-400">Exced.</span>}
            {isUnderfilled && <span className="font-mono text-[9px] text-orange-400">Incomp.</span>}
            {measure.tempo && <span className="font-mono text-[9px] text-sky-400">♩={measure.tempo}</span>}
            {measure.section && (
              <span className="text-[10px] font-semibold text-amber-400 truncate max-w-[90px]">
                {measure.section}
              </span>
            )}
            {measure.repeatEnd && (
              <span className="font-mono text-[9px] text-emerald-400">:|×{measure.repeatEnd}</span>
            )}
            {measure.stopSoundAtEnd && (
              <span
                className="px-1 rounded bg-rose-500/20 border border-rose-500/40 font-mono text-[8px] font-semibold text-rose-300"
                title={
                  measure.stopSoundAllTracks
                    ? 'Apaga todo el sonido al finalizar este compás'
                    : 'Apaga el sonido de esta pista al finalizar este compás'
                }
              >
                🔇{measure.stopSoundAllTracks ? 'Fin' : 'Mute'}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => onAddBeatToMeasure(mIdx)}
            className="opacity-55 hover:opacity-100 text-slate-400 hover:text-amber-300 px-1 rounded text-[9px] transition-opacity"
            title="Añadir pulso al compás"
          >
            +pulso
          </button>
        </div>

        {/* Chord, Dynamics & Articulation Header Row */}
        <div className="flex items-end min-h-[18px]">
          {measure.repeatStart && <div className="shrink-0 mr-0.5" style={{ width: repeatBarWidth }} />}
          {mIdx === 0 && <div className="shrink-0" style={{ width: clefColWidth }} />}
          {showTimeSig && <div className="shrink-0" style={{ width: timeSigColWidth }} />}
          {measure.beats.map((beat, bIdx) => {
            const width = beatWidths[bIdx];
            const techs = renderTechniqueBadges(beat);
            const exprParts: string[] = [];
            if (beat.dynamicMark) exprParts.push(beat.dynamicMark);
            if (beat.dynamicChange === 'crescendo') {
              const targetLbl = beat.dynamicTargetMark || (beat.dynamicTargetVelocity ? `${beat.dynamicTargetVelocity}` : '');
              const spanLbl = beat.dynamicChangeBeats ? `${beat.dynamicChangeBeats}` : '';
              exprParts.push(spanLbl || targetLbl ? `cresc.(${spanLbl}${targetLbl ? `→${targetLbl}` : ''})` : 'cresc.');
            } else if (beat.dynamicChange === 'diminuendo') {
              const targetLbl = beat.dynamicTargetMark || (beat.dynamicTargetVelocity ? `${beat.dynamicTargetVelocity}` : '');
              const spanLbl = beat.dynamicChangeBeats ? `${beat.dynamicChangeBeats}` : '';
              exprParts.push(spanLbl || targetLbl ? `dim.(${spanLbl}${targetLbl ? `→${targetLbl}` : ''})` : 'dim.');
            }
            if (beat.tempoMarking === 'accelerando') {
              const spanLbl = beat.tempoChangeBeats ? `${beat.tempoChangeBeats}` : '';
              const targetLbl = beat.tempoTargetBpm ? `${beat.tempoTargetBpm}` : '';
              exprParts.push(spanLbl || targetLbl ? `accel.(${spanLbl}${targetLbl ? `→${targetLbl}` : ''})` : 'accel.');
            } else if (beat.tempoMarking === 'ritardando') {
              const spanLbl = beat.tempoChangeBeats ? `${beat.tempoChangeBeats}` : '';
              const targetLbl = beat.tempoTargetBpm ? `${beat.tempoTargetBpm}` : '';
              exprParts.push(spanLbl || targetLbl ? `rit.(${spanLbl}${targetLbl ? `→${targetLbl}` : ''})` : 'rit.');
            } else if (beat.tempoMarking === 'a_tempo') exprParts.push('a tempo');
            else if (beat.tempoMarking === 'fermata') exprParts.push('𝄐');

            return (
              <div
                key={beat.id}
                style={{ width }}
                className="flex flex-col items-center justify-end overflow-hidden"
              >
                {exprParts.length > 0 && (
                  <span className="font-mono italic text-[8.5px] font-bold text-amber-300/90 leading-none truncate max-w-full">
                    {exprParts.join(' ')}
                  </span>
                )}
                {beat.chordName && (
                  <span className="text-[9.5px] font-bold text-amber-300 leading-tight truncate max-w-full">
                    {beat.chordName}
                  </span>
                )}
                {techs.length > 0 && (
                  <span className="font-mono text-[8px] text-sky-400 leading-none truncate max-w-full">
                    {techs.join(' ')}
                  </span>
                )}
              </div>
            );
          })}
        </div>

        {/* Standard Notation Staff (Partitura) */}
        {showScore && (
          <div className="flex items-stretch relative select-none" style={{ height: scoreHeight }}>
            {measure.repeatStart && (
              <div
                className="shrink-0 bg-amber-400/75 border-r border-slate-900 mr-0.5"
                style={{ width: repeatBarWidth }}
              />
            )}
            {mIdx === 0 && (
              <div
                className="shrink-0 flex items-center justify-center border-r border-slate-700/80 bg-[#0B0E14]/60 text-slate-300 font-serif"
                style={{ width: clefColWidth, fontSize: Math.max(12, Math.round(16 * scale)) }}
              >
                {isDrum ? '𝄥' : isBass ? '𝄢' : '𝄞'}
              </div>
            )}
            {showTimeSig && timeSig && (
              <button
                type="button"
                onClick={() => onInspectMeasure(mIdx)}
                className="shrink-0 flex flex-col items-center justify-center font-mono font-bold text-slate-300 hover:text-amber-400 border-r border-slate-800/60 leading-none"
                style={{ width: timeSigColWidth, fontSize: Math.max(9, Math.round(11 * scale)) }}
                title="Cambiar tipo de compás"
              >
                <span>{timeSig.numerator}</span>
                <span>{timeSig.denominator}</span>
              </button>
            )}

            <div className="relative" style={{ width: totalWidth, height: scoreHeight }}>
              <svg
                width={totalWidth}
                height={scoreHeight}
                viewBox={`0 0 ${totalWidth} ${scoreHeight}`}
                className="block overflow-visible"
              >
                {/* Beat active/playhead background columns */}
                {measure.beats.map((beat, bIdx) => {
                  const x = beatCenters[bIdx] - beatWidths[bIdx] / 2;
                  const isCur = isCursorMeasure && cursorBeatIndex === bIdx;
                  const isPlay = isMeasurePlaying && playingBeatIndex === bIdx;
                  return (
                    <rect
                      key={`sc_bg_${beat.id}`}
                      x={x}
                      y={0}
                      width={beatWidths[bIdx]}
                      height={scoreHeight}
                      fill={isPlay ? 'rgba(245,158,11,0.16)' : isCur ? 'rgba(16,185,129,0.08)' : 'transparent'}
                      className="cursor-pointer"
                      onClick={() => onSelectCell(mIdx, bIdx, cursorStringIndex >= 0 ? cursorStringIndex : 0)}
                    />
                  );
                })}

                {/* 5 Standard Notation Staff Lines */}
                {[0, 1, 2, 3, 4].map((lineIdx) => {
                  const y = scoreStaffTop + lineIdx * scoreLineGap;
                  return (
                    <line
                      key={lineIdx}
                      x1={0}
                      y1={y}
                      x2={totalWidth}
                      y2={y}
                      stroke="#475569"
                      strokeOpacity={0.78}
                      strokeWidth={Math.max(0.7, 0.85 * scale)}
                    />
                  );
                })}

                {/* Playhead line */}
                {isMeasurePlaying && playingBeatIndex >= 0 && beatCenters[playingBeatIndex] !== undefined && (
                  <line
                    x1={beatCenters[playingBeatIndex]}
                    y1={0}
                    x2={beatCenters[playingBeatIndex]}
                    y2={scoreHeight}
                    stroke="#F59E0B"
                    strokeWidth={Math.max(1.2, 1.5 * scale)}
                  />
                )}

                {/* Score Notes, Rests, Ledger Lines & Stems */}
                {measure.beats.map((beat, bIdx) => {
                  const cx = beatCenters[bIdx];
                  const isCur = isCursorMeasure && cursorBeatIndex === bIdx;
                  const isPlay = isMeasurePlaying && playingBeatIndex === bIdx;
                  const noteColor = isPlay ? '#FBBF24' : isCur ? '#34D399' : '#E2E8F0';
                  const entries = scoreNoteStepsByBeat[bIdx];

                  if (beat.isRest || entries.length === 0) {
                    return (
                      <g
                        key={`sc_rest_${beat.id}`}
                        className="cursor-pointer"
                        onClick={() => onSelectCell(mIdx, bIdx, cursorStringIndex >= 0 ? cursorStringIndex : 0)}
                      >
                        <text
                          x={cx}
                          y={scoreStaffTop + 2.75 * scoreLineGap}
                          textAnchor="middle"
                          fontSize={12.5 * scale}
                          fill={noteColor}
                        >
                          {REST_GLYPH_MAP[beat.duration] || '𝄽'}
                        </text>
                        {(beat.dotted || beat.doubleDotted) && (
                          <circle
                            cx={cx + 6 * scale}
                            cy={scoreStaffTop + 2 * scoreLineGap}
                            r={1.2 * scale}
                            fill="#FBBF24"
                          />
                        )}
                      </g>
                    );
                  }

                  const minStep = Math.min(...entries.map((e) => e.step));
                  const maxStep = Math.max(...entries.map((e) => e.step));
                  const isHollow = beat.duration === '0' || beat.duration === '1' || beat.duration === '2';
                  const hasStem = beat.duration !== '0' && beat.duration !== '1';
                  const avgStep = (minStep + maxStep) / 2;

                  const beamGrp = beamGroups.find(
                    (g) => bIdx >= g.startIdx && bIdx <= g.endIdx && g.endIdx > g.startIdx
                  );
                  const inConnectedBeam = Boolean(
                    beamGrp &&
                      measure.beats
                        .slice(beamGrp.startIdx, beamGrp.endIdx + 1)
                        .every((gb) => !gb.isRest && gb.notes.length > 0 && isBeamableDuration(gb.duration))
                  );
                  const grpCfg = inConnectedBeam && beamGrp
                    ? getScoreGroupStemConfig(beamGrp.startIdx, beamGrp.endIdx)
                    : null;
                  const stemUp = grpCfg ? grpCfg.stemUp : avgStep < 4;
                  const beamsCount = getBeamLevelCount(beat.duration);

                  const ledgerSteps: number[] = [];
                  for (let ls = -2; ls >= minStep; ls -= 2) ledgerSteps.push(ls);
                  for (let ls = 10; ls <= maxStep; ls += 2) ledgerSteps.push(ls);

                  const stemOffset = 2.9 * scale;
                  const stemX = stemUp ? cx + stemOffset : cx - stemOffset;
                  const headTopY = stepToScoreY(maxStep);
                  const headBottomY = stepToScoreY(minStep);
                  const stemStartY = stemUp ? headBottomY : headTopY;
                  const stemTipY = grpCfg
                    ? grpCfg.railY
                    : stemUp
                    ? Math.max(3.5 * scale, Math.min(headTopY - 14 * scale, scoreStaffTop - 4 * scale))
                    : Math.min(
                        scoreHeight - 3.5 * scale,
                        Math.max(headBottomY + 14 * scale, scoreStaffTop + 4 * scoreLineGap + 10 * scale)
                      );

                  return (
                    <g
                      key={`sc_b_${beat.id}`}
                      className="cursor-pointer"
                      onClick={() => onSelectCell(mIdx, bIdx, entries[0]?.note.string ?? 0)}
                    >
                      {ledgerSteps.map((ls) => (
                        <line
                          key={`led_${ls}`}
                          x1={cx - 5.5 * scale}
                          y1={stepToScoreY(ls)}
                          x2={cx + 5.5 * scale}
                          y2={stepToScoreY(ls)}
                          stroke="#94A3B8"
                          strokeWidth={Math.max(0.8, 0.95 * scale)}
                        />
                      ))}

                      {entries.map((item, idx) => {
                        const ny = stepToScoreY(item.step);
                        return (
                          <g key={`nh_${idx}`}>
                            {item.sharp && (
                              <text
                                x={cx - 6.2 * scale}
                                y={ny + 2.3 * scale}
                                textAnchor="middle"
                                fontSize={8 * scale}
                                fontWeight="bold"
                                fill={noteColor}
                              >
                                ♯
                              </text>
                            )}
                            {item.isCross ? (
                              <g stroke={noteColor} strokeWidth={Math.max(1, 1.2 * scale)}>
                                <line x1={cx - 2.4 * scale} y1={ny - 2.4 * scale} x2={cx + 2.4 * scale} y2={ny + 2.4 * scale} />
                                <line x1={cx - 2.4 * scale} y1={ny + 2.4 * scale} x2={cx + 2.4 * scale} y2={ny - 2.4 * scale} />
                              </g>
                            ) : (
                              <>
                                {beat.duration === '0' && (
                                  <>
                                    <line
                                      x1={cx - 4.4 * scale}
                                      y1={ny - 2.8 * scale}
                                      x2={cx - 4.4 * scale}
                                      y2={ny + 2.8 * scale}
                                      stroke={noteColor}
                                      strokeWidth={Math.max(1, 1.1 * scale)}
                                    />
                                    <line
                                      x1={cx + 4.4 * scale}
                                      y1={ny - 2.8 * scale}
                                      x2={cx + 4.4 * scale}
                                      y2={ny + 2.8 * scale}
                                      stroke={noteColor}
                                      strokeWidth={Math.max(1, 1.1 * scale)}
                                    />
                                  </>
                                )}
                                <ellipse
                                  cx={cx}
                                  cy={ny}
                                  rx={3.2 * scale}
                                  ry={2.2 * scale}
                                  transform={isHollow && beat.duration !== '2' ? undefined : `rotate(-18 ${cx} ${ny})`}
                                  fill={isHollow ? '#0D111A' : noteColor}
                                  stroke={noteColor}
                                  strokeWidth={Math.max(1, 1.2 * scale)}
                                />
                              </>
                            )}
                            {(beat.dotted || beat.doubleDotted) && (
                              <circle cx={cx + 5.8 * scale} cy={ny - 0.5 * scale} r={1.15 * scale} fill="#FBBF24" />
                            )}
                            {beat.doubleDotted && (
                              <circle cx={cx + 8.6 * scale} cy={ny - 0.5 * scale} r={1.15 * scale} fill="#FBBF24" />
                            )}
                          </g>
                        );
                      })}

                      {hasStem && (
                        <>
                          <line
                            data-score-stem-dir={stemUp ? 'up' : 'down'}
                            x1={stemX}
                            y1={stemStartY}
                            x2={stemX}
                            y2={stemTipY}
                            stroke={noteColor}
                            strokeWidth={Math.max(0.9, 1.05 * scale)}
                          />
                          {!inConnectedBeam && beamsCount > 0 && (
                            <>
                              {Array.from({ length: Math.min(3, beamsCount) }, (_, fi) => {
                                const fy = stemUp ? stemTipY + fi * 2.8 * scale : stemTipY - fi * 2.8 * scale;
                                return (
                                  <path
                                    key={fi}
                                    d={
                                      stemUp
                                        ? `M ${stemX} ${fy} Q ${stemX + 4.5 * scale} ${fy + 2.2 * scale} ${stemX + 3.2 * scale} ${fy + 5.2 * scale}`
                                        : `M ${stemX} ${fy} Q ${stemX + 4.5 * scale} ${fy - 2.2 * scale} ${stemX + 3.2 * scale} ${fy - 5.2 * scale}`
                                    }
                                    fill="none"
                                    stroke={noteColor}
                                    strokeWidth={Math.max(0.95, 1.15 * scale)}
                                  />
                                );
                              })}
                            </>
                          )}
                        </>
                      )}
                    </g>
                  );
                })}

                {/* Metric Beams for Standard Notation (respecting group stem direction) */}
                {beamGroups.map((grp) => {
                  const groupBeats = measure.beats.slice(grp.startIdx, grp.endIdx + 1);
                  const canBeam =
                    groupBeats.length >= 2 &&
                    groupBeats.every(
                      (gb) => !gb.isRest && gb.notes.length > 0 && isBeamableDuration(gb.duration)
                    );
                  if (!canBeam) return null;
                  const { stemUp, railY } = getScoreGroupStemConfig(grp.startIdx, grp.endIdx);
                  return (
                    <g key={`sc_beam_${grp.startIdx}`}>
                      {renderBeamLevelSegments(
                        grp.startIdx,
                        grp.endIdx,
                        railY,
                        stemUp ? 1 : -1,
                        '#38BDF8',
                        4,
                        (stemUp ? 2.9 : -2.9) * scale
                      )}
                    </g>
                  );
                })}

                {/* Tie arcs on Standard Notation */}
                {tieArcs.map((arc) => {
                  const matchingEntry = scoreNoteStepsByBeat[arc.fromBeatIdx]?.find(
                    (e) => e.note.string === arc.stringIndex
                  );
                  const ny = stepToScoreY(matchingEntry?.step ?? 4);
                  const midX = (arc.x1 + arc.x2) / 2;
                  return (
                    <path
                      key={`sc_${arc.key}`}
                      d={`M ${arc.x1} ${ny + 3.5 * scale} Q ${midX} ${ny + 9 * scale} ${arc.x2} ${ny + 3.5 * scale}`}
                      fill="none"
                      stroke="#34D399"
                      strokeWidth={Math.max(1, 1.2 * scale)}
                    />
                  );
                })}
              </svg>
            </div>

            {measure.repeatEnd && (
              <div
                className="shrink-0 bg-amber-400/75 border-l border-slate-900 ml-0.5"
                style={{ width: repeatBarWidth }}
              />
            )}
          </div>
        )}

        {/* Main Tablature Staff Area (compact proportions matching pentagram) */}
        {showTab && (
          <div className="flex items-stretch relative" style={{ height: tabFullHeight }}>
            {measure.repeatStart && (
              <div
                className="shrink-0 bg-amber-400/75 border-r border-slate-900 mr-0.5"
                style={{ width: repeatBarWidth, marginTop: tabTopPad, height: staffHeight }}
                title="Inicio de repetición"
              />
            )}

            {mIdx === 0 && (
              <div
                className="shrink-0 flex flex-col pr-1 border-r border-slate-700/80 bg-[#0B0E14]/60"
                style={{ width: clefColWidth, marginTop: tabTopPad, height: staffHeight }}
              >
                {Array.from({ length: stringsCount }, (_, sIdx) => (
                  <span
                    key={sIdx}
                    className="font-mono font-semibold text-slate-400 text-right leading-none flex items-center justify-end"
                    style={{
                      height: stringSpacing,
                      fontSize: Math.max(7, Math.round(8.2 * scale * 10) / 10),
                    }}
                  >
                    {isDrum
                      ? DRUM_ROW_LABELS[sIdx] ?? `D${sIdx + 1}`
                      : midiToPitchClass((tuning[sIdx] ?? 64) + capo)}
                  </span>
                ))}
              </div>
            )}

            {showTimeSig && timeSig && (
              <button
                type="button"
                onClick={() => onInspectMeasure(mIdx)}
                className="shrink-0 flex flex-col items-center justify-center font-mono font-bold text-slate-300 hover:text-amber-400 border-r border-slate-800/60 select-none transition-colors leading-none"
                style={{
                  width: timeSigColWidth,
                  marginTop: tabTopPad,
                  height: staffHeight,
                  fontSize: Math.max(9, Math.round(11 * scale)),
                }}
                title="Cambiar tipo de compás"
              >
                <span>{timeSig.numerator}</span>
                <span>{timeSig.denominator}</span>
              </button>
            )}

            {/* String Wires + Integrated Stems/Beams SVG + Beat Columns + Technique Overlay */}
            <div className="relative flex items-stretch" style={{ width: totalWidth, height: tabFullHeight }}>
              {/* Horizontal String Wires */}
              <div
                className="pointer-events-none absolute inset-x-0 flex flex-col justify-between z-0"
                style={{ top: tabTopPad + stringSpacing / 2, bottom: tabBottomPad + stringSpacing / 2 }}
              >
                {Array.from({ length: stringsCount }, (_, sIdx) => (
                  <div key={sIdx} className="w-full h-[1px] bg-slate-700/80" />
                ))}
              </div>

              {/* Integrated Tab Stems, Flags, Beams, Tuplets & Rests SVG (z-[5] behind z-10 fret badges) */}
              <svg
                width={totalWidth}
                height={tabFullHeight}
                viewBox={`0 0 ${totalWidth} ${tabFullHeight}`}
                className="pointer-events-none absolute inset-0 z-[5] overflow-visible"
              >
                {measure.beats.map((beat, bIdx) => {
                  const cx = beatCenters[bIdx];
                  const isCursorBeat = isCursorMeasure && cursorBeatIndex === bIdx;
                  const isBeatPlaying = isMeasurePlaying && playingBeatIndex === bIdx;
                  const strokeColor = isBeatPlaying
                    ? '#F59E0B'
                    : isCursorBeat
                    ? '#10B981'
                    : getEffectiveTuplet(beat)
                    ? '#38BDF8'
                    : '#94A3B8';

                  if (beat.isRest || beat.notes.length === 0) {
                    const restCenterY = tabTopPad + staffHeight / 2;
                    return (
                      <g key={`tab_rest_${beat.id}`}>
                        <rect
                          x={cx - 5 * scale}
                          y={restCenterY - 5.5 * scale}
                          width={10 * scale}
                          height={11 * scale}
                          rx={2 * scale}
                          fill="#0D111A"
                          fillOpacity={0.92}
                        />
                        <text
                          x={cx}
                          y={restCenterY + 3.5 * scale}
                          textAnchor="middle"
                          fontSize={10 * scale}
                          fontWeight="bold"
                          fill={strokeColor}
                        >
                          {REST_GLYPH_MAP[beat.duration] || '𝄽'}
                        </text>
                        {beat.dotted && <circle cx={cx + 5.5 * scale} cy={restCenterY + 0.8 * scale} r={1.15 * scale} fill="#FBBF24" />}
                        {beat.doubleDotted && (
                          <>
                            <circle cx={cx + 5.5 * scale} cy={restCenterY + 0.8 * scale} r={1.15 * scale} fill="#FBBF24" />
                            <circle cx={cx + 8.4 * scale} cy={restCenterY + 0.8 * scale} r={1.15 * scale} fill="#FBBF24" />
                          </>
                        )}
                      </g>
                    );
                  }

                  const minStr = Math.min(...beat.notes.map((n) => n.string));
                  const maxStr = Math.max(...beat.notes.map((n) => n.string));
                  const avgStr = (minStr + maxStr) / 2;

                  const grp = beamGroups.find(
                    (g) => bIdx >= g.startIdx && bIdx <= g.endIdx && g.endIdx > g.startIdx
                  );
                  const inConnectedBeam = Boolean(
                    grp &&
                      measure.beats
                        .slice(grp.startIdx, grp.endIdx + 1)
                        .every((gb) => !gb.isRest && gb.notes.length > 0 && isBeamableDuration(gb.duration))
                  );
                  const grpCfg = inConnectedBeam && grp ? getTabGroupStemConfig(grp.startIdx, grp.endIdx) : null;
                  // Bottom-half notes (string >= midString) point UP; top-half notes (< midString) point DOWN
                  const stemUp = grpCfg ? grpCfg.stemUp : avgStr >= midString;

                  const topWireY = tabTopPad + rowYForString(minStr);
                  const bottomWireY = tabTopPad + rowYForString(maxStr);
                  const hasStem = beat.duration !== '0' && beat.duration !== '1';
                  const beamLevels = getBeamLevelCount(beat.duration);

                  if (!hasStem) {
                    const wholeY = stemUp
                      ? Math.max(tabTopRailY + 2.5 * scale, topWireY - 7.5 * scale)
                      : Math.min(tabBottomRailY - 2.5 * scale, bottomWireY + 7.5 * scale);
                    return (
                      <g key={`tab_whole_${beat.id}`}>
                        {beat.duration === '0' && (
                          <>
                            <line
                              x1={cx - 4.5 * scale}
                              y1={wholeY - 2.4 * scale}
                              x2={cx - 4.5 * scale}
                              y2={wholeY + 2.4 * scale}
                              stroke={strokeColor}
                              strokeWidth={Math.max(0.9, 1.05 * scale)}
                            />
                            <line
                              x1={cx + 4.5 * scale}
                              y1={wholeY - 2.4 * scale}
                              x2={cx + 4.5 * scale}
                              y2={wholeY + 2.4 * scale}
                              stroke={strokeColor}
                              strokeWidth={Math.max(0.9, 1.05 * scale)}
                            />
                          </>
                        )}
                        <ellipse
                          cx={cx}
                          cy={wholeY}
                          rx={3.2 * scale}
                          ry={2.0 * scale}
                          fill="#0D111A"
                          stroke={strokeColor}
                          strokeWidth={Math.max(0.95, 1.1 * scale)}
                        />
                        {beat.dotted && <circle cx={cx + 5 * scale} cy={wholeY} r={1.1 * scale} fill="#FBBF24" />}
                        {beat.doubleDotted && (
                          <>
                            <circle cx={cx + 5 * scale} cy={wholeY} r={1.1 * scale} fill="#FBBF24" />
                            <circle cx={cx + 7.8 * scale} cy={wholeY} r={1.1 * scale} fill="#FBBF24" />
                          </>
                        )}
                      </g>
                    );
                  }

                  // Start stem cleanly outside the outermost fret badge in the beat (never slashing across chord digits)
                  const stemY1 = stemUp ? topWireY - tabHalfBadge : bottomWireY + tabHalfBadge;
                  const stemY2 = grpCfg
                    ? grpCfg.railY
                    : stemUp
                    ? Math.max(tabTopRailY, stemY1 - (beat.duration === '2' ? 9.5 * scale : tabSingleStemLen))
                    : Math.min(tabBottomRailY, stemY1 + (beat.duration === '2' ? 9.5 * scale : tabSingleStemLen));

                  const hasTremolo = beat.notes.some((n) => n.tremolo);
                  const tremAnchorY = (stemY1 + stemY2) / 2;

                  return (
                    <g key={`tab_stem_${beat.id}`}>
                      <line
                        data-tab-stem-dir={stemUp ? 'up' : 'down'}
                        data-min-str={minStr}
                        data-max-str={maxStr}
                        x1={cx}
                        y1={stemY1}
                        x2={cx}
                        y2={stemY2}
                        stroke={strokeColor}
                        strokeWidth={Math.max(0.85, 1.05 * scale)}
                      />
                      {beat.duration === '2' && (
                        <circle
                          cx={cx}
                          cy={stemY2}
                          r={1.7 * scale}
                          fill="#0D111A"
                          stroke={strokeColor}
                          strokeWidth={Math.max(0.85, 1.05 * scale)}
                        />
                      )}
                      {hasTremolo &&
                        [-2.2 * scale, 0, 2.2 * scale].map((dy, ti) => (
                          <line
                            key={ti}
                            x1={cx - 2.8 * scale}
                            y1={tremAnchorY + dy + 1.1 * scale}
                            x2={cx + 2.8 * scale}
                            y2={tremAnchorY + dy - 1.1 * scale}
                            stroke="#38BDF8"
                            strokeWidth={Math.max(0.95, 1.15 * scale)}
                          />
                        ))}
                      {beamLevels > 0 &&
                        !inConnectedBeam &&
                        Array.from({ length: Math.min(4, beamLevels) }, (_, fi) => {
                          const fy = stemUp ? stemY2 + fi * 2.4 * scale : stemY2 - fi * 2.4 * scale;
                          return (
                            <path
                              key={fi}
                              d={
                                stemUp
                                  ? `M ${cx} ${fy} Q ${cx + 4.2 * scale} ${fy + 1.8 * scale} ${cx + 3.2 * scale} ${fy + 4.2 * scale}`
                                  : `M ${cx} ${fy} Q ${cx + 4.2 * scale} ${fy - 1.8 * scale} ${cx + 3.2 * scale} ${fy - 4.2 * scale}`
                              }
                              fill="none"
                              stroke={strokeColor}
                              strokeWidth={Math.max(0.9, 1.1 * scale)}
                            />
                          );
                        })}
                      {beat.dotted && (
                        <circle
                          cx={cx + 4.5 * scale}
                          cy={stemUp ? stemY2 + 3 * scale : stemY2 - 3 * scale}
                          r={1.1 * scale}
                          fill="#FBBF24"
                        />
                      )}
                      {beat.doubleDotted && (
                        <>
                          <circle
                            cx={cx + 4.5 * scale}
                            cy={stemUp ? stemY2 + 3 * scale : stemY2 - 3 * scale}
                            r={1.1 * scale}
                            fill="#FBBF24"
                          />
                          <circle
                            cx={cx + 7.2 * scale}
                            cy={stemUp ? stemY2 + 3 * scale : stemY2 - 3 * scale}
                            r={1.1 * scale}
                            fill="#FBBF24"
                          />
                        </>
                      )}
                    </g>
                  );
                })}

                {/* Connected Metric Beams & Tuplets on Integrated Tab Staff */}
                {beamGroups.map((grp) => {
                  const groupBeats = measure.beats.slice(grp.startIdx, grp.endIdx + 1);
                  const canBeam =
                    groupBeats.length >= 2 &&
                    groupBeats.every(
                      (gb) => !gb.isRest && gb.notes.length > 0 && isBeamableDuration(gb.duration)
                    );
                  const beamColor = grp.tupletActual !== null ? '#38BDF8' : '#94A3B8';
                  const { stemUp, railY } = getTabGroupStemConfig(grp.startIdx, grp.endIdx);
                  const xLeft = beatCenters[grp.startIdx] - (beatWidths[grp.startIdx] || 20 * scale) * 0.28;
                  const xRight = beatCenters[grp.endIdx] + (beatWidths[grp.endIdx] || 20 * scale) * 0.28;
                  const midX = (xLeft + xRight) / 2;

                  return (
                    <g key={`tab_grp_${grp.startIdx}`}>
                      {canBeam &&
                        renderBeamLevelSegments(
                          grp.startIdx,
                          grp.endIdx,
                          railY,
                          stemUp ? 1 : -1,
                          beamColor,
                          5
                        )}
                      {grp.tupletActual !== null &&
                        (stemUp ? (
                          <g>
                            <path
                              d={`M ${xLeft} ${7 * scale} L ${xLeft} ${3.5 * scale} L ${midX - 5 * scale} ${3.5 * scale} M ${midX + 5 * scale} ${3.5 * scale} L ${xRight} ${3.5 * scale} L ${xRight} ${7 * scale}`}
                              fill="none"
                              stroke="#38BDF8"
                              strokeWidth={Math.max(0.9, 1.05 * scale)}
                            />
                            <text
                              x={midX}
                              y={6.5 * scale}
                              textAnchor="middle"
                              fontSize={8 * scale}
                              fontWeight="bold"
                              fontFamily="monospace"
                              fill="#38BDF8"
                            >
                              {grp.tupletActual}
                            </text>
                          </g>
                        ) : (
                          <g>
                            <path
                              d={`M ${xLeft} ${tabFullHeight - 7 * scale} L ${xLeft} ${tabFullHeight - 3.5 * scale} L ${midX - 5 * scale} ${tabFullHeight - 3.5 * scale} M ${midX + 5 * scale} ${tabFullHeight - 3.5 * scale} L ${xRight} ${tabFullHeight - 3.5 * scale} L ${xRight} ${tabFullHeight - 7 * scale}`}
                              fill="none"
                              stroke="#38BDF8"
                              strokeWidth={Math.max(0.9, 1.05 * scale)}
                            />
                            <text
                              x={midX}
                              y={tabFullHeight - 1 * scale}
                              textAnchor="middle"
                              fontSize={8 * scale}
                              fontWeight="bold"
                              fontFamily="monospace"
                              fill="#38BDF8"
                            >
                              {grp.tupletActual}
                            </text>
                          </g>
                        ))}
                    </g>
                  );
                })}
              </svg>

              {/* Inline SVG Overlay for Ties, Hammer/Pull Slurs, Slides, Bends & Vibrato on Tab Staff */}
              <svg
                width={totalWidth}
                height={tabFullHeight}
                viewBox={`0 0 ${totalWidth} ${tabFullHeight}`}
                className="pointer-events-none absolute inset-0 z-20 overflow-visible"
              >
                {tieArcs.map((arc) => {
                  const y = tabTopPad + rowYForString(arc.stringIndex) + 3.5 * scale;
                  const midX = (arc.x1 + arc.x2) / 2;
                  return (
                    <path
                      key={arc.key}
                      d={`M ${arc.x1} ${y} Q ${midX} ${y + 5.5 * scale} ${arc.x2} ${y}`}
                      fill="none"
                      stroke="#34D399"
                      strokeWidth={Math.max(1, 1.25 * scale)}
                      strokeLinecap="round"
                    />
                  );
                })}

                {measure.beats.map((beat, bIdx) => {
                  if (beat.isRest || beat.notes.length === 0) return null;
                  const cx = beatCenters[bIdx];
                  return beat.notes.map((n) => {
                    const ny = tabTopPad + rowYForString(n.string);
                    let prevBeatIdx = -1;
                    let prevNote: TabNote | undefined;
                    for (let p = bIdx - 1; p >= 0; p--) {
                      const pb = measure.beats[p];
                      if (!pb || pb.isRest) continue;
                      const found = pb.notes.find((pn) => pn.string === n.string);
                      if (found) {
                        prevBeatIdx = p;
                        prevNote = found;
                        break;
                      }
                    }

                    const elements: React.ReactNode[] = [];
                    if ((n.hammerOn || n.pullOff) && !isDrum) {
                      const xStart = prevBeatIdx >= 0 ? beatCenters[prevBeatIdx] : Math.max(2, cx - 12 * scale);
                      const arcDir = n.string >= midString ? 1 : -1;
                      const yBase = ny + arcDir * 3.5 * scale;
                      const midX = (xStart + cx) / 2;
                      const ctrlY = yBase + arcDir * 6.5 * scale;
                      elements.push(
                        <g key={`hp_${beat.id}_${n.string}`}>
                          <path
                            d={`M ${xStart} ${yBase} Q ${midX} ${ctrlY} ${cx} ${yBase}`}
                            fill="none"
                            stroke="#38BDF8"
                            strokeWidth={Math.max(0.95, 1.15 * scale)}
                            strokeLinecap="round"
                          />
                          <text
                            x={midX}
                            y={arcDir > 0 ? ctrlY + 3.2 * scale : ctrlY - 0.8 * scale}
                            textAnchor="middle"
                            fontSize={6.5 * scale}
                            fontWeight="bold"
                            fontFamily="monospace"
                            fill="#38BDF8"
                          >
                            {n.hammerOn ? 'H' : 'P'}
                          </text>
                        </g>
                      );
                    }

                    if (n.slide && !isDrum) {
                      const xStart = prevBeatIdx >= 0 ? beatCenters[prevBeatIdx] + 4.5 * scale : Math.max(1, cx - 10 * scale);
                      const goingDown = prevNote !== undefined && n.fret < prevNote.fret;
                      elements.push(
                        <line
                          key={`sl_${beat.id}_${n.string}`}
                          x1={xStart}
                          y1={goingDown ? ny - 2.6 * scale : ny + 2.6 * scale}
                          x2={cx - 4.5 * scale}
                          y2={goingDown ? ny + 2.6 * scale : ny - 2.6 * scale}
                          stroke="#38BDF8"
                          strokeWidth={Math.max(0.95, 1.2 * scale)}
                          strokeLinecap="round"
                        />
                      );
                    }

                    if (n.slideIn && !isDrum) {
                      elements.push(
                        <line
                          key={`sli_${beat.id}_${n.string}`}
                          x1={cx - 9.5 * scale}
                          y1={ny + 3.2 * scale}
                          x2={cx - 4.2 * scale}
                          y2={ny - 2 * scale}
                          stroke="#38BDF8"
                          strokeWidth={Math.max(0.95, 1.15 * scale)}
                          strokeLinecap="round"
                        />
                      );
                    }

                    if (n.slideOut && !isDrum) {
                      elements.push(
                        <line
                          key={`slo_${beat.id}_${n.string}`}
                          x1={cx + 4.2 * scale}
                          y1={ny - 2 * scale}
                          x2={cx + 9.5 * scale}
                          y2={ny + 3.2 * scale}
                          stroke="#38BDF8"
                          strokeWidth={Math.max(0.95, 1.15 * scale)}
                          strokeLinecap="round"
                        />
                      );
                    }

                    if (n.bend && n.bend > 0 && !isDrum) {
                      const bx = cx + 4.5 * scale;
                      elements.push(
                        <g key={`bd_${beat.id}_${n.string}`}>
                          <path
                            d={`M ${bx} ${ny + 0.8 * scale} Q ${bx + 4 * scale} ${ny + 0.8 * scale} ${bx + 4 * scale} ${ny - 6 * scale}`}
                            fill="none"
                            stroke="#FBBF24"
                            strokeWidth={Math.max(0.95, 1.1 * scale)}
                            strokeLinecap="round"
                          />
                          <polygon
                            points={`${bx + 4 * scale},${ny - 8.5 * scale} ${bx + 2.2 * scale},${ny - 5.2 * scale} ${bx + 5.8 * scale},${ny - 5.2 * scale}`}
                            fill="#FBBF24"
                          />
                        </g>
                      );
                    }

                    if ((n.vibrato || n.wideVibrato) && !isDrum) {
                      const vx = cx - 4.5 * scale;
                      const vy = Math.max(3 * scale, tabTopPad - 4 * scale);
                      elements.push(
                        <path
                          key={`vb_${beat.id}_${n.string}`}
                          d={
                            n.wideVibrato
                              ? `M ${vx} ${vy} l ${2.2 * scale} ${-2.2 * scale} l ${2.2 * scale} ${4.4 * scale} l ${2.2 * scale} ${-4.4 * scale} l ${2.2 * scale} ${2.2 * scale}`
                              : `M ${vx + 0.8 * scale} ${vy} l ${1.9 * scale} ${-1.6 * scale} l ${1.9 * scale} ${3.2 * scale} l ${1.9 * scale} ${-3.2 * scale} l ${1.9 * scale} ${1.6 * scale}`
                          }
                          fill="none"
                          stroke="#38BDF8"
                          strokeWidth={Math.max(0.85, (n.wideVibrato ? 1.2 : 1.0) * scale)}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      );
                    }

                    return elements.length > 0 ? <g key={`tech_g_${beat.id}_${n.string}`}>{elements}</g> : null;
                  });
                })}
              </svg>

              {/* Beat Columns */}
              {measure.beats.map((beat, bIdx) => {
                const width = beatWidths[bIdx];
                const isCursorBeat = isCursorMeasure && cursorBeatIndex === bIdx;
                const isBeatPlaying = isMeasurePlaying && playingBeatIndex === bIdx;

                return (
                  <div
                    key={beat.id}
                    style={{ width, height: tabFullHeight }}
                    className={`relative flex flex-col justify-start transition-colors ${
                      isBeatPlaying
                        ? 'bg-amber-500/15'
                        : isCursorBeat
                        ? 'bg-emerald-500/[0.06]'
                        : ''
                    }`}
                  >
                    {isBeatPlaying && (
                      <div className="pointer-events-none absolute left-1/2 -translate-x-1/2 top-0 bottom-0 w-[2px] bg-amber-400 shadow-[0_0_8px_rgba(245,158,11,0.75)] z-20" />
                    )}

                    <div
                      className="flex flex-col"
                      style={{ marginTop: tabTopPad, height: staffHeight }}
                    >
                      {Array.from({ length: stringsCount }, (_, sIdx) => {
                        const note = beat.notes.find((n) => n.string === sIdx);
                        const isCellFocused = isCursorBeat && cursorStringIndex === sIdx;

                        return (
                          <div
                            key={sIdx}
                            onPointerDown={(e) => onCellPointerDown(e, mIdx, bIdx, sIdx, note)}
                            onPointerMove={onCellPointerMove}
                            onPointerUp={onCellPointerUp}
                            onPointerCancel={onCellPointerUp}
                            onDoubleClick={() => onInspectNote(mIdx, bIdx, sIdx)}
                            className={`${
                              note && !isDrum ? 'touch-none-control' : ''
                            } relative z-10 flex items-center justify-center cursor-pointer select-none ${
                              isCellFocused
                                ? 'ring-1 ring-emerald-400 bg-emerald-500/20 rounded-sm'
                                : 'hover:bg-slate-700/30 rounded-sm'
                            }`}
                            style={{ height: stringSpacing }}
                          >
                            {note ? (
                              <span
                                className={`rounded-sm font-mono font-bold leading-none ${
                                  isBeatPlaying
                                    ? 'bg-amber-400 text-slate-950'
                                    : isCellFocused
                                    ? isOverfilled
                                      ? 'bg-rose-500 text-white'
                                      : isUnderfilled
                                      ? 'bg-orange-400 text-slate-950'
                                      : 'bg-emerald-400 text-slate-950'
                                    : note.tie
                                    ? 'bg-[#0D111A] text-emerald-300'
                                    : isOverfilled
                                    ? 'bg-[#0D111A] text-rose-400 ring-1 ring-rose-500/45'
                                    : isUnderfilled
                                    ? 'bg-[#0D111A] text-orange-400 ring-1 ring-orange-500/45'
                                    : 'bg-[#0D111A] text-slate-100'
                                }`}
                                style={{
                                  fontSize: Math.max(7.5, Math.round(9 * scale * 10) / 10),
                                  padding: `${Math.max(0.5, 0.5 * scale)}px ${Math.max(1.5, 2 * scale)}px`,
                                }}
                              >
                                {renderNoteLabel(note, isDrum)}
                              </span>
                            ) : isCellFocused ? (
                              <span
                                className="rounded-sm bg-emerald-400/70"
                                style={{
                                  width: Math.max(5, Math.round(6 * scale)),
                                  height: Math.max(5, Math.round(6 * scale)),
                                }}
                              />
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>

            {measure.repeatEnd && (
              <div
                className="shrink-0 bg-amber-400/75 border-l border-slate-900 ml-0.5"
                style={{ width: repeatBarWidth, marginTop: tabTopPad, height: staffHeight }}
                title={`Fin de repetición (x${measure.repeatEnd})`}
              />
            )}
          </div>
        )}
      </div>
    );
  }
);

export const TabCanvas: React.FC<TabCanvasProps> = React.memo(
  ({
    track,
    trackIndex,
    cursor,
    playbackHead,
    zoom,
    displayMode,
    isPlaying,
    scrollToStartToken,
    onChangeZoom,
    onSelectCell,
    onSetNoteFret,
    onToggleDrumCell,
    onAddMeasure,
    onAddBeatToMeasure,
    onInspectMeasure,
    onInspectNote,
  }) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const measureRefs = useRef<Map<number, HTMLDivElement>>(new Map());
    const dragNoteRef = useRef<{
      measureIndex: number;
      beatIndex: number;
      stringIndex: number;
      startY: number;
      startFret: number;
      lastFret: number;
      hasExisting: boolean;
      moved: boolean;
    } | null>(null);
    const zoomRef = useRef(zoom);
    zoomRef.current = zoom;
    const onChangeZoomRef = useRef(onChangeZoom);
    onChangeZoomRef.current = onChangeZoom;
    const pinchStateRef = useRef<{
      active: boolean;
      startDist: number;
      startZoom: number;
      lastAppliedZoom: number;
      rafId: number | null;
      hidePreviewTimer: number | null;
    }>({
      active: false,
      startDist: 0,
      startZoom: zoom,
      lastAppliedZoom: zoom,
      rafId: null,
      hidePreviewTimer: null,
    });
    const [gesturePreview, setGesturePreview] = useState<{ label: string } | null>(null);

    const isDrum = track.instrument === 'drums';
    const isBass = track.instrument === 'bass_finger' || track.instrument === 'bass_slap';
    const scale = zoom / 100;
    const stringSpacing = Math.max(5.5, 9 * scale);
    const staffHeight = Math.max(24, track.strings * stringSpacing);
    const playingBeatForTrack = playbackHead
      ? playbackHead.beatByTrack?.[trackIndex] ?? playbackHead.beatIndex
      : -1;

    const prevTrackIndexRef = useRef<number>(trackIndex);
    const prevCursorMeasureRef = useRef<number>(cursor.measureIndex);

    useEffect(() => {
      const el = containerRef.current;
      if (!el) return;

      const touchDistance = (t1: Touch, t2: Touch) =>
        Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

      const handleTouchStart = (e: TouchEvent) => {
        if (e.touches.length === 2 && onChangeZoomRef.current) {
          const dist = touchDistance(e.touches[0], e.touches[1]);
          if (dist > 6) {
            e.preventDefault();
            dragNoteRef.current = null;
            if (pinchStateRef.current.hidePreviewTimer !== null) {
              window.clearTimeout(pinchStateRef.current.hidePreviewTimer);
              pinchStateRef.current.hidePreviewTimer = null;
            }
            pinchStateRef.current.active = true;
            pinchStateRef.current.startDist = dist;
            pinchStateRef.current.startZoom = zoomRef.current;
            pinchStateRef.current.lastAppliedZoom = zoomRef.current;
          }
        }
      };

      const handleTouchMove = (e: TouchEvent) => {
        const pinch = pinchStateRef.current;
        if (!pinch.active || e.touches.length !== 2 || !onChangeZoomRef.current) return;
        e.preventDefault();
        const dist = touchDistance(e.touches[0], e.touches[1]);
        if (pinch.startDist <= 0) return;
        const nextZoom = Math.round(Math.max(55, Math.min(240, pinch.startZoom * (dist / pinch.startDist))));
        setGesturePreview({ label: `Zoom ${nextZoom}%` });
        if (nextZoom !== pinch.lastAppliedZoom && pinch.rafId === null) {
          pinch.rafId = window.requestAnimationFrame(() => {
            pinch.rafId = null;
            if (!pinch.active) return;
            const target = Math.round(
              Math.max(55, Math.min(240, pinch.startZoom * (dist / pinch.startDist)))
            );
            if (target !== pinch.lastAppliedZoom) {
              pinch.lastAppliedZoom = target;
              onChangeZoomRef.current?.(target);
            }
          });
        }
      };

      const handleTouchEnd = (e: TouchEvent) => {
        const pinch = pinchStateRef.current;
        if (!pinch.active) return;
        if (e.touches.length < 2) {
          pinch.active = false;
          if (pinch.rafId !== null) {
            window.cancelAnimationFrame(pinch.rafId);
            pinch.rafId = null;
          }
          pinch.hidePreviewTimer = window.setTimeout(() => {
            pinch.hidePreviewTimer = null;
            if (!dragNoteRef.current) {
              setGesturePreview(null);
            }
          }, 450);
        }
      };

      const handleWheel = (e: WheelEvent) => {
        if ((e.ctrlKey || e.metaKey) && onChangeZoomRef.current) {
          e.preventDefault();
          const nextZoom = Math.round(Math.max(55, Math.min(240, zoomRef.current - e.deltaY * 0.25)));
          if (nextZoom !== zoomRef.current) {
            onChangeZoomRef.current(nextZoom);
            setGesturePreview({ label: `Zoom ${nextZoom}%` });
            if (pinchStateRef.current.hidePreviewTimer !== null) {
              window.clearTimeout(pinchStateRef.current.hidePreviewTimer);
            }
            pinchStateRef.current.hidePreviewTimer = window.setTimeout(() => {
              pinchStateRef.current.hidePreviewTimer = null;
              setGesturePreview(null);
            }, 600);
          }
        }
      };

      el.addEventListener('touchstart', handleTouchStart, { passive: false });
      el.addEventListener('touchmove', handleTouchMove, { passive: false });
      el.addEventListener('touchend', handleTouchEnd, { passive: true });
      el.addEventListener('touchcancel', handleTouchEnd, { passive: true });
      el.addEventListener('wheel', handleWheel, { passive: false });

      return () => {
        el.removeEventListener('touchstart', handleTouchStart);
        el.removeEventListener('touchmove', handleTouchMove);
        el.removeEventListener('touchend', handleTouchEnd);
        el.removeEventListener('touchcancel', handleTouchEnd);
        el.removeEventListener('wheel', handleWheel);
        if (pinchStateRef.current.rafId !== null) {
          window.cancelAnimationFrame(pinchStateRef.current.rafId);
          pinchStateRef.current.rafId = null;
        }
        if (pinchStateRef.current.hidePreviewTimer !== null) {
          window.clearTimeout(pinchStateRef.current.hidePreviewTimer);
          pinchStateRef.current.hidePreviewTimer = null;
        }
      };
    }, []);

    useEffect(() => {
      if (!scrollToStartToken) return;
      const raf = requestAnimationFrame(() => {
        containerRef.current?.scrollTo({ top: 0, left: 0, behavior: 'smooth' });
      });
      return () => cancelAnimationFrame(raf);
    }, [scrollToStartToken]);

    useEffect(() => {
      if (!isPlaying || !playbackHead) return;
      const container = containerRef.current;
      const el = measureRefs.current.get(playbackHead.measureIndex);
      if (!container || !el) return;
      const cRect = container.getBoundingClientRect();
      const eRect = el.getBoundingClientRect();
      if (eRect.top < cRect.top || eRect.bottom > cRect.bottom) {
        el.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'nearest' });
      }
    }, [isPlaying, playbackHead?.measureIndex]);

    useEffect(() => {
      const trackChanged = prevTrackIndexRef.current !== trackIndex;
      const measureChanged = prevCursorMeasureRef.current !== cursor.measureIndex;
      prevTrackIndexRef.current = trackIndex;
      prevCursorMeasureRef.current = cursor.measureIndex;

      if (!trackChanged && !measureChanged) return;
      if (isPlaying && !trackChanged) return;

      const raf = requestAnimationFrame(() => {
        const container = containerRef.current;
        const el = measureRefs.current.get(cursor.measureIndex);
        if (!container || !el) return;
        const cRect = container.getBoundingClientRect();
        const eRect = el.getBoundingClientRect();
        const outOfView =
          eRect.top < cRect.top + 8 ||
          eRect.bottom > cRect.bottom - 8 ||
          eRect.left < cRect.left ||
          eRect.right > cRect.right;
        if (trackChanged || outOfView) {
          el.scrollIntoView({
            behavior: 'smooth',
            block: trackChanged ? 'center' : 'nearest',
            inline: 'nearest',
          });
        }
      });

      return () => cancelAnimationFrame(raf);
    }, [trackIndex, cursor.measureIndex, isPlaying]);

    const registerMeasureRef = useCallback((mIdx: number, el: HTMLDivElement | null) => {
      if (el) measureRefs.current.set(mIdx, el);
      else measureRefs.current.delete(mIdx);
    }, []);

    const handleCellPointerDown = useCallback(
      (
        e: React.PointerEvent<HTMLDivElement>,
        mIdx: number,
        bIdx: number,
        sIdx: number,
        existingNote: TabNote | undefined
      ) => {
        if (pinchStateRef.current.active) return;
        e.stopPropagation();
        onSelectCell(mIdx, bIdx, sIdx);
        if (isDrum) {
          const defaultMidi = DRUM_TUNING[sIdx] ?? 38;
          onToggleDrumCell(mIdx, bIdx, sIdx, defaultMidi);
          return;
        }

        e.currentTarget.setPointerCapture(e.pointerId);
        const startFret = existingNote?.fret ?? 0;
        dragNoteRef.current = {
          measureIndex: mIdx,
          beatIndex: bIdx,
          stringIndex: sIdx,
          startY: e.clientY,
          startFret,
          lastFret: existingNote ? startFret : -1,
          hasExisting: Boolean(existingNote),
          moved: false,
        };
      },
      [isDrum, onSelectCell, onToggleDrumCell]
    );

    const handleCellPointerMove = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        if (pinchStateRef.current.active) {
          dragNoteRef.current = null;
          return;
        }
        const drag = dragNoteRef.current;
        if (!drag || !drag.hasExisting) return;
        const dy = drag.startY - e.clientY;
        if (Math.abs(dy) > 18) {
          drag.moved = true;
          const fretDelta = Math.round((dy - Math.sign(dy) * 18) / 14);
          const nextFret = Math.max(0, Math.min(24, drag.startFret + fretDelta));
          if (nextFret !== drag.lastFret) {
            drag.lastFret = nextFret;
            onSetNoteFret(drag.measureIndex, drag.beatIndex, drag.stringIndex, nextFret);
            setGesturePreview({ label: `Traste ${nextFret}` });
          }
        }
      },
      [onSetNoteFret]
    );

    const handleCellPointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
      if (dragNoteRef.current) {
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {
          // Ignore
        }
        dragNoteRef.current = null;
        if (!pinchStateRef.current.active) {
          setGesturePreview(null);
        }
      }
    }, []);

    return (
      <div
        ref={containerRef}
        style={{ touchAction: 'pan-x pan-y' }}
        className="flex-1 overflow-auto bg-[#0D111A] relative px-3 sm:px-5 py-3"
      >
        {gesturePreview && (
          <div className="fixed top-20 right-6 z-40 px-3 py-1.5 rounded-lg bg-amber-500 text-slate-950 font-mono text-xs font-bold shadow-lg pointer-events-none">
            {gesturePreview.label}
          </div>
        )}

        <div className="flex flex-wrap items-start gap-y-4">
          {track.measures.map((measure: TabMeasure, mIdx: number) => {
            const isMeasurePlaying = playbackHead?.measureIndex === mIdx;
            const isCursorMeasure = cursor.measureIndex === mIdx;
            const timeSig = measure.timeSignature;
            const prevTimeSig = mIdx > 0 ? track.measures[mIdx - 1].timeSignature : null;
            const showTimeSig =
              mIdx === 0 ||
              Boolean(
                timeSig &&
                  prevTimeSig &&
                  (timeSig.numerator !== prevTimeSig.numerator ||
                    timeSig.denominator !== prevTimeSig.denominator)
              );

            return (
              <MeasureBlock
                key={measure.id}
                measure={measure}
                nextMeasure={track.measures[mIdx + 1]}
                mIdx={mIdx}
                stringsCount={track.strings}
                tuning={track.tuning}
                capo={track.capo || 0}
                isDrum={isDrum}
                isBass={isBass}
                scale={scale}
                stringSpacing={stringSpacing}
                staffHeight={staffHeight}
                showTimeSig={showTimeSig}
                timeSig={timeSig}
                displayMode={displayMode}
                playingBeatIndex={isMeasurePlaying ? playingBeatForTrack : -1}
                cursorBeatIndex={isCursorMeasure ? cursor.beatIndex : -1}
                cursorStringIndex={isCursorMeasure ? cursor.stringIndex : -1}
                registerMeasureRef={registerMeasureRef}
                onCellPointerDown={handleCellPointerDown}
                onCellPointerMove={handleCellPointerMove}
                onCellPointerUp={handleCellPointerUp}
                onInspectMeasure={onInspectMeasure}
                onInspectNote={onInspectNote}
                onSelectCell={onSelectCell}
                onAddBeatToMeasure={onAddBeatToMeasure}
              />
            );
          })}

          <button
            type="button"
            onClick={onAddMeasure}
            className="ml-2 mt-8 flex items-center gap-1.5 px-3.5 py-2.5 min-h-[38px] rounded-xl border border-dashed border-slate-700 hover:border-amber-500/60 text-slate-400 hover:text-amber-300 text-xs font-medium transition-colors whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            Añadir compás
          </button>
        </div>
      </div>
    );
  }
);
