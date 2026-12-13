import React, { useState } from 'react';
import { DRUM_ROW_LABELS } from '../data/presets';
import {
  CursorPosition,
  TabNote,
  TabTrack,
  midiToNoteName,
  midiToPitchClass,
} from '../types/music';

interface FretboardViewProps {
  track: TabTrack;
  cursor: CursorPosition;
  activeNotes: { trackIndex: number; note: TabNote }[];
  keySignature: string;
  onSelectFret: (stringIndex: number, fret: number) => void;
  onAuditionNote: (stringIndex: number, fret: number) => void;
}

const TOTAL_FRETS = 22;
const INLAY_FRETS = new Set([3, 5, 7, 9, 15, 17, 19, 21]);

export const FretboardView: React.FC<FretboardViewProps> = ({
  track,
  cursor,
  activeNotes,
  keySignature,
  onSelectFret,
  onAuditionNote,
}) => {
  const [writeMode, setWriteMode] = useState(true);
  const [showNoteNames, setShowNoteNames] = useState(true);
  const [isSliding, setIsSliding] = useState(false);

  const isDrumTrack = track.instrument === 'drums';
  const currentBeat = track.measures[cursor.measureIndex]?.beats[cursor.beatIndex];

  if (isDrumTrack) {
    const pads = [
      { string: 0, fret: 49, label: 'Crash', shortcut: '49' },
      { string: 1, fret: 42, label: 'Hi-Hat Cerrado', shortcut: '42' },
      { string: 2, fret: 46, label: 'Hi-Hat Abierto', shortcut: '46' },
      { string: 3, fret: 38, label: 'Caja / Snare', shortcut: '38' },
      { string: 4, fret: 45, label: 'Tom Medio', shortcut: '45' },
      { string: 5, fret: 36, label: 'Bombo / Kick', shortcut: '36' },
    ];
    return (
      <div className="bg-[#111622] border-t border-slate-800/90 px-4 py-3">
        <div className="flex items-center justify-between mb-2.5">
          <span className="text-xs font-semibold text-slate-300">Pads Táctiles de Batería (GM)</span>
          <span className="text-xs text-slate-400">Toca cualquier pad para escuchar e insertar en el pulso activo</span>
        </div>
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2.5">
          {pads.map((pad) => {
            const isBeatActive = currentBeat?.notes.some((n) => n.string === pad.string);
            const isPlayingNow = activeNotes.some(
              (a) => a.trackIndex === cursor.trackIndex && a.note.string === pad.string
            );
            return (
              <button
                key={pad.label}
                type="button"
                onClick={() => {
                  onAuditionNote(pad.string, pad.fret);
                  onSelectFret(pad.string, pad.fret);
                }}
                className={`min-h-[54px] rounded-xl border px-3 py-2 flex flex-col items-start justify-between transition-all active:scale-95 ${
                  isPlayingNow
                    ? 'bg-amber-500/25 border-amber-400 text-amber-200'
                    : isBeatActive
                    ? 'bg-slate-800 border-emerald-500/70 text-slate-100'
                    : 'bg-[#171D2B] border-slate-800 hover:border-slate-600 text-slate-200'
                }`}
              >
                <span className="font-mono text-[11px] text-slate-400">
                  {DRUM_ROW_LABELS[pad.string]} · MIDI {pad.shortcut}
                </span>
                <span className="text-xs font-semibold truncate w-full text-left">{pad.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  // Fret width calculation with subtle tapered spacing like a real guitar neck
  const fretCols = Array.from({ length: TOTAL_FRETS + 1 }, (_, i) => i);

  const handleFretInteraction = (stringIdx: number, fret: number, commit: boolean) => {
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      navigator.vibrate(4);
    }
    onAuditionNote(stringIdx, fret);
    if (commit && writeMode) {
      onSelectFret(stringIdx, fret);
    }
  };

  return (
    <div className="bg-[#111622] border-t border-slate-800/90 select-none">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 border-b border-slate-800/70">
        <div className="flex items-center gap-3">
          <span className="text-xs font-semibold text-slate-200">Diapasón Interactivo</span>
          <span className="text-xs text-slate-400">
            Tonalidad {keySignature} · {track.strings} cuerdas
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowNoteNames((v) => !v)}
            className={`px-2.5 py-1 min-h-[34px] rounded-md text-xs font-medium border transition-colors whitespace-nowrap ${
              showNoteNames
                ? 'bg-slate-800 border-slate-600 text-slate-100'
                : 'bg-transparent border-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            Notas
          </button>
          <button
            type="button"
            onClick={() => setWriteMode((v) => !v)}
            className={`px-2.5 py-1 min-h-[34px] rounded-md text-xs font-medium border transition-colors whitespace-nowrap ${
              writeMode
                ? 'bg-amber-500/20 border-amber-500/60 text-amber-300'
                : 'bg-slate-800/60 border-slate-700 text-slate-300'
            }`}
          >
            {writeMode ? 'Modo: Escribir en Tab' : 'Modo: Solo Escuchar'}
          </button>
        </div>
      </div>

      <div
        className="overflow-x-auto px-3 py-2.5"
        onPointerUp={() => setIsSliding(false)}
        onPointerLeave={() => setIsSliding(false)}
      >
        <div className="min-w-[820px] rounded-lg bg-[#1A1512] border border-amber-950/50 overflow-hidden shadow-inner">
          {/* Fret Numbers Header */}
          <div className="grid bg-[#12151E] border-b border-slate-800" style={{ gridTemplateColumns: `46px repeat(${TOTAL_FRETS}, minmax(28px, 1fr))` }}>
            <div className="text-center font-mono text-[10px] text-slate-400 py-1 border-r border-slate-700">0</div>
            {fretCols.slice(1).map((f) => (
              <div
                key={f}
                className={`text-center font-mono text-[10px] py-1 border-r border-slate-800/70 ${
                  INLAY_FRETS.has(f) || f === 12 || f === 24 ? 'text-amber-400 font-semibold' : 'text-slate-500'
                }`}
              >
                {f}
              </div>
            ))}
          </div>

          {/* Strings */}
          {Array.from({ length: track.strings }, (_, sIdx) => {
            const openMidi = track.tuning[sIdx] ?? 52;
            const stringThickness = 1 + (sIdx / Math.max(1, track.strings - 1)) * 1.8;
            const beatNoteOnString = currentBeat?.notes.find((n) => n.string === sIdx);

            return (
              <div
                key={sIdx}
                className="relative grid items-center h-8 border-b border-black/30 last:border-b-0"
                style={{ gridTemplateColumns: `46px repeat(${TOTAL_FRETS}, minmax(28px, 1fr))` }}
              >
                {/* Metal string wire */}
                <div
                  className="pointer-events-none absolute left-0 right-0 top-1/2 -translate-y-1/2 bg-gradient-to-b from-slate-300/75 to-slate-500/60"
                  style={{ height: `${stringThickness}px` }}
                />

                {fretCols.map((f) => {
                  const midi = openMidi + f;
                  const pitch = midiToPitchClass(midi);
                  const isInBeat = beatNoteOnString?.fret === f;
                  const isCursorCell = cursor.stringIndex === sIdx && isInBeat;
                  const isPlayingNow = activeNotes.some(
                    (a) => a.trackIndex === cursor.trackIndex && a.note.string === sIdx && a.note.fret === f
                  );
                  const isInlayMiddle = sIdx === Math.floor(track.strings / 2) && INLAY_FRETS.has(f);
                  const isDoubleInlay = f === 12 && (sIdx === 1 || sIdx === track.strings - 2);

                  return (
                    <button
                      key={f}
                      type="button"
                      onPointerDown={() => {
                        setIsSliding(true);
                        handleFretInteraction(sIdx, f, true);
                      }}
                      onPointerEnter={() => {
                        if (isSliding) {
                          handleFretInteraction(sIdx, f, false);
                        }
                      }}
                      className={`relative h-full flex items-center justify-center transition-colors ${
                        f === 0
                          ? 'bg-[#171C28]/90 border-r-2 border-slate-300/60'
                          : 'border-r border-amber-200/20 hover:bg-white/5'
                      }`}
                      title={`${midiToNoteName(midi)} (Cuerda ${sIdx + 1}, Traste ${f})`}
                    >
                      {(isInlayMiddle || isDoubleInlay) && (
                        <span className="pointer-events-none absolute w-2 h-2 rounded-full bg-amber-100/15" />
                      )}

                      {(isPlayingNow || isInBeat || isCursorCell) ? (
                        <span
                          className={`z-10 min-w-[22px] h-[22px] px-1 rounded-full font-mono text-[11px] font-bold flex items-center justify-center shadow ${
                            isPlayingNow
                              ? 'bg-amber-400 text-slate-950 scale-110'
                              : isCursorCell
                              ? 'bg-emerald-500 text-slate-950'
                              : 'bg-slate-200 text-slate-950'
                          }`}
                        >
                          {showNoteNames ? pitch : f}
                        </span>
                      ) : (
                        <span className="z-10 opacity-0 hover:opacity-100 text-[10px] font-mono text-amber-300 bg-slate-950/90 px-1 rounded">
                          {showNoteNames ? pitch : f}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
