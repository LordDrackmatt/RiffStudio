import React from 'react';
import { DynamicChange, DynamicMark, NoteDuration, TempoMarking, TupletSpec } from '../types/music';

interface NoteFigureIconProps {
  duration: NoteDuration;
  className?: string;
}

export const ALL_NOTE_DURATIONS: NoteDuration[] = ['0', '1', '2', '4', '8', '16', '32', '64', '128'];

export const DURATION_NAMES_ES: Record<NoteDuration, string> = {
  '0': 'Cuadrada',
  '1': 'Redonda',
  '2': 'Blanca',
  '4': 'Negra',
  '8': 'Corchea',
  '16': 'Semicorchea',
  '32': 'Fusa',
  '64': 'Semifusa',
  '128': 'Garrapatea',
};

export interface TupletOption {
  id: string;
  label: string;
  shortLabel: string;
  tuplet: TupletSpec | null;
}

export const ALL_TUPLET_OPTIONS: TupletOption[] = [
  { id: 'normal', label: 'Normal (sin división)', shortLabel: '1:1', tuplet: null },
  { id: '2:3', label: 'Dosillo (2 en 3)', shortLabel: '2', tuplet: { actual: 2, normal: 3 } },
  { id: '3:2', label: 'Tresillo (3 en 2)', shortLabel: '3', tuplet: { actual: 3, normal: 2 } },
  { id: '4:3', label: 'Cuatrillo (4 en 3)', shortLabel: '4', tuplet: { actual: 4, normal: 3 } },
  { id: '5:4', label: 'Quintillo (5 en 4)', shortLabel: '5', tuplet: { actual: 5, normal: 4 } },
  { id: '6:4', label: 'Seisillo (6 en 4)', shortLabel: '6', tuplet: { actual: 6, normal: 4 } },
  { id: '7:4', label: 'Septillo (7 en 4)', shortLabel: '7', tuplet: { actual: 7, normal: 4 } },
  { id: '8:6', label: 'Octillo (8 en 6)', shortLabel: '8', tuplet: { actual: 8, normal: 6 } },
  { id: '9:8', label: 'Novillo (9 en 8)', shortLabel: '9', tuplet: { actual: 9, normal: 8 } },
  { id: '10:8', label: 'Decillo (10 en 8)', shortLabel: '10', tuplet: { actual: 10, normal: 8 } },
  { id: '11:8', label: 'Undecillo (11 en 8)', shortLabel: '11', tuplet: { actual: 11, normal: 8 } },
  { id: '12:8', label: 'Dodecillo (12 en 8)', shortLabel: '12', tuplet: { actual: 12, normal: 8 } },
];

export const DYNAMIC_MARK_OPTIONS: Array<{ mark: DynamicMark; label: string; velocity: number }> = [
  { mark: 'ppp', label: 'Pianississimo', velocity: 24 },
  { mark: 'pp', label: 'Pianissimo', velocity: 38 },
  { mark: 'p', label: 'Piano', velocity: 54 },
  { mark: 'mp', label: 'Mezzopiano', velocity: 70 },
  { mark: 'mf', label: 'Mezzoforte', velocity: 88 },
  { mark: 'f', label: 'Forte', velocity: 104 },
  { mark: 'ff', label: 'Fortissimo', velocity: 116 },
  { mark: 'fff', label: 'Fortississimo', velocity: 126 },
  { mark: 'fp', label: 'Forte-piano (fp)', velocity: 108 },
  { mark: 'sfz', label: 'Sforzando (sfz)', velocity: 124 },
];

export const DYNAMIC_CHANGE_OPTIONS: Array<{ change: DynamicChange; symbol: string; label: string }> = [
  { change: 'crescendo', symbol: 'cresc. <', label: 'Aumentando (Crescendo)' },
  { change: 'diminuendo', symbol: 'dim. >', label: 'Diminuendo (Decrescendo)' },
];

export const TEMPO_MARKING_OPTIONS: Array<{ marking: TempoMarking; symbol: string; label: string }> = [
  { marking: 'accelerando', symbol: 'accel.', label: 'Accelerando (acelera)' },
  { marking: 'ritardando', symbol: 'rit.', label: 'Ritardando (frena)' },
  { marking: 'a_tempo', symbol: 'a tempo', label: 'A tempo (volver al pulso)' },
  { marking: 'fermata', symbol: '𝄐', label: 'Calderón (Fermata)' },
];

export const NoteFigureIcon: React.FC<NoteFigureIconProps> = ({ duration, className = 'w-5 h-5' }) => {
  const isBreve = duration === '0';
  const isWhole = duration === '1';
  const isHalf = duration === '2';
  const flagCount =
    duration === '8'
      ? 1
      : duration === '16'
      ? 2
      : duration === '32'
      ? 3
      : duration === '64'
      ? 4
      : duration === '128'
      ? 5
      : 0;

  if (isBreve) {
    return (
      <svg viewBox="0 0 24 24" className={className} fill="none" aria-hidden="true">
        <line x1="4.5" y1="8.5" x2="4.5" y2="19.5" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
        <line x1="19.5" y1="8.5" x2="19.5" y2="19.5" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
        <ellipse
          cx="12"
          cy="14"
          rx="4.8"
          ry="3.4"
          transform="rotate(-12 12 14)"
          stroke="currentColor"
          strokeWidth="2.1"
        />
      </svg>
    );
  }

  if (isWhole) {
    return (
      <svg viewBox="0 0 24 24" className={className} fill="none" aria-hidden="true">
        <ellipse
          cx="12"
          cy="14"
          rx="5.6"
          ry="3.6"
          transform="rotate(-14 12 14)"
          stroke="currentColor"
          strokeWidth="2.1"
        />
      </svg>
    );
  }

  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" aria-hidden="true">
      {/* Note head */}
      <ellipse
        cx="8.6"
        cy="18.2"
        rx="4.1"
        ry="2.9"
        transform="rotate(-22 8.6 18.2)"
        fill={isHalf ? 'none' : 'currentColor'}
        stroke="currentColor"
        strokeWidth="1.9"
      />
      {/* Stem */}
      <line x1="12.2" y1="17.1" x2="12.2" y2="2.6" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" />

      {/* Flags for corchea / semicorchea / fusa / semifusa / garrapatea */}
      {flagCount >= 1 && (
        <path
          d="M12.2 2.8 C16.3 3.9, 18.0 6.1, 16.3 8.8"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
        />
      )}
      {flagCount >= 2 && (
        <path
          d="M12.2 5.4 C16.3 6.5, 18.0 8.7, 16.3 11.4"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeLinecap="round"
        />
      )}
      {flagCount >= 3 && (
        <path
          d="M12.2 8.0 C16.3 9.1, 18.0 11.3, 16.3 14.0"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      )}
      {flagCount >= 4 && (
        <path
          d="M12.2 10.6 C16.3 11.7, 18.0 13.9, 16.3 16.4"
          stroke="currentColor"
          strokeWidth="1.55"
          strokeLinecap="round"
        />
      )}
      {flagCount >= 5 && (
        <path
          d="M12.2 13.1 C16.2 14.1, 17.8 16.1, 16.1 18.4"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      )}
    </svg>
  );
};

export const RestFigureIcon: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg viewBox="0 0 24 24" className={className} fill="none" aria-hidden="true">
    <path
      d="M10.2 4.5 L14.5 9.2 L10.2 13.4 C12.8 14.3, 14.2 16.2, 12.6 19.5"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const TupletFigureIcon: React.FC<{ className?: string; number?: number }> = ({
  className = 'w-5 h-4',
  number = 3,
}) => (
  <svg viewBox="0 0 28 20" className={className} fill="none" aria-hidden="true">
    <path d="M3 8 V4 H9.5 M18.5 4 H25 V8" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    <text x="14" y="8" textAnchor="middle" fill="currentColor" fontSize="8" fontWeight="700" fontFamily="monospace">
      {number}
    </text>
    <circle cx="6.5" cy="15.5" r="2.2" fill="currentColor" />
    <circle cx="14" cy="15.5" r="2.2" fill="currentColor" />
    <circle cx="21.5" cy="15.5" r="2.2" fill="currentColor" />
  </svg>
);

export const TripletFigureIcon = TupletFigureIcon;

export const MetronomeSvgIcon: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg viewBox="0 0 24 24" className={className} fill="none" aria-hidden="true">
    {/* Pyramidal metronome body */}
    <path
      d="M7.5 3.5 H16.5 L19.5 20.5 H4.5 Z"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinejoin="round"
    />
    {/* Scale tick plate */}
    <path d="M9.5 7.5 H14.5 M10.2 10.5 H13.8 M10.8 13.5 H13.2" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    {/* Base step */}
    <line x1="3.5" y1="20.5" x2="20.5" y2="20.5" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    {/* Tilted pendulum arm + sliding weight */}
    <line x1="12" y1="18.2" x2="17.2" y2="5.6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    <rect
      x="13.7"
      y="8.4"
      width="3.2"
      height="2.5"
      rx="0.6"
      transform="rotate(22 15.3 9.65)"
      fill="currentColor"
    />
  </svg>
);

