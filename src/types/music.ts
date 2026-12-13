export type NoteDuration = '0' | '1' | '2' | '4' | '8' | '16' | '32' | '64' | '128';

export interface TupletSpec {
  actual: number;
  normal: number;
}

export type DynamicMark = 'ppp' | 'pp' | 'p' | 'mp' | 'mf' | 'f' | 'ff' | 'fff' | 'fp' | 'sfz';
export type DynamicChange = 'crescendo' | 'diminuendo';
export type TempoMarking = 'accelerando' | 'ritardando' | 'a_tempo' | 'fermata';

export type InstrumentType =
  | 'electric_clean'
  | 'electric_crunch'
  | 'electric_metal'
  | 'acoustic_steel'
  | 'acoustic_nylon'
  | 'bass_finger'
  | 'bass_slap'
  | 'synth_pad'
  | 'drums';

export interface TimeSignature {
  numerator: number;
  denominator: 2 | 4 | 8 | 16;
}

export interface TabNote {
  string: number; // 0 = highest-pitched string (e.g. high E on guitar), N-1 = lowest-pitched string
  fret: number; // 0..24 (or GM drum note number on drums track)
  velocity?: number; // 1..127
  palmMute?: boolean;
  hammerOn?: boolean;
  pullOff?: boolean;
  slide?: boolean;
  slideIn?: boolean;
  slideOut?: boolean;
  bend?: number; // semitones: 0.5 = 1/4, 1 = 1/2, 2 = full (1T), 3 = 1.5, 4 = 2T
  vibrato?: boolean;
  wideVibrato?: boolean;
  harmonic?: boolean;
  pinchHarmonic?: boolean;
  tap?: boolean;
  letRing?: boolean;
  staccato?: boolean;
  dead?: boolean;
  accent?: boolean;
  heavyAccent?: boolean;
  ghost?: boolean;
  tie?: boolean;
  trill?: boolean;
  tremolo?: boolean;
  fadeIn?: boolean;
  whammy?: boolean;
  slap?: boolean;
  pop?: boolean;
  pickStroke?: 'down' | 'up' | null;
}

export interface TabBeat {
  id: string;
  duration: NoteDuration;
  dotted?: boolean;
  doubleDotted?: boolean;
  triplet?: boolean;
  tuplet?: TupletSpec | null;
  isRest?: boolean;
  brush?: 'up' | 'down' | null;
  chordName?: string;
  dynamicMark?: DynamicMark | null;
  dynamicChange?: DynamicChange | null;
  dynamicChangeBeats?: number;
  dynamicTargetVelocity?: number;
  dynamicTargetMark?: DynamicMark | null;
  tempoMarking?: TempoMarking | null;
  tempoChangeBeats?: number;
  tempoTargetBpm?: number;
  notes: TabNote[];
}

export interface TabMeasure {
  id: string;
  number: number;
  section?: string;
  timeSignature?: TimeSignature;
  tempo?: number;
  repeatStart?: boolean;
  repeatEnd?: number;
  stopSoundAtEnd?: boolean;
  stopSoundAllTracks?: boolean;
  beats: TabBeat[];
}

export type AiToneMode = 'create_new' | 'tweak_params';

export type CustomSynthEngine =
  | 'plucked_waveguide'
  | 'hybrid_layered'
  | 'analog_osc'
  | 'fm_bell_pad'
  | 'bowed_string';

export type SaturationCharacter =
  | 'clean'
  | 'warm_tube'
  | 'tight_metal'
  | 'fuzz_octave'
  | 'tape_warmth';

export interface AiCustomSynthProfile {
  id: string;
  description: string;
  synthEngine: CustomSynthEngine;
  waveform: 'sine' | 'triangle' | 'sawtooth' | 'square';
  harmonicWeights: number[]; // 12 harmonic amplitudes (0..1.5)
  inharmonicity: number; // 0..100
  pluckPosition: number; // 0.05..0.48
  loopDamping: number; // 0.08..0.65
  sustainSec: number; // 0.35..4.2
  attackMs: number; // 1..420
  subOctaveMix: number; // 0..100
  shimmerOctaveMix: number; // 0..100
  detuneCents: number; // 0..45
  formantHz: number; // 140..2800
  formantQ: number; // 0.6..9.0
  formantGainDb: number; // -8..15
  saturationCharacter: SaturationCharacter;
  tremoloRateHz: number; // 0..10
  tremoloDepth: number; // 0..100
}

export interface DspToneConfig {
  ampModel: 'clean_twin' | 'tweed_crunch' | 'modern_highgain' | 'acoustic_preamp' | 'bass_svt' | 'studio_direct';
  cabinet: '4x12_vintage' | '1x12_open' | '2x12_jazz' | 'acoustic_dreadnought' | 'bass_8x10' | 'direct_line';
  gain: number; // 0..100
  drive: number; // 0..100
  brightness: number; // 0..100
  bodyResonance: number; // 0..100
  pickAttack: number; // 0..100
  bass: number; // 0..100
  mid: number; // 0..100
  treble: number; // 0..100
  reverbMix: number; // 0..100
  delayMix: number; // 0..100
  delayTimeMs: number; // 60..750
  chorusMix: number; // 0..100
  compression: number; // 0..100
  aiRealism: number; // 0..100 (humanization, string nuance & pick noise)
  toneLabel: string;
  customSynth?: AiCustomSynthProfile;
}

export type TrackProminence = 'background' | 'normal' | 'featured' | 'lead';
export type DisplayNotationMode = 'tab' | 'score' | 'both';

export interface TabTrack {
  id: string;
  name: string;
  instrument: InstrumentType;
  tuning: number[]; // MIDI note numbers from string 0 (top) to string N-1 (bottom)
  strings: number;
  capo?: number; // 0..12
  volume: number; // 0..100
  pan: number; // -100..100
  muted: boolean;
  solo: boolean;
  prominence?: TrackProminence;
  color: string;
  isAiGenerated?: boolean;
  soundBankId?: string;
  soundBankPreset?: number;
  tone: DspToneConfig;
  measures: TabMeasure[];
}

export interface TabProject {
  id: string;
  ownerId: string;
  title: string;
  artist: string;
  bpm: number;
  keySignature: string;
  timeSignature: TimeSignature;
  unisonMixEnabled?: boolean;
  sourceFileName?: string;
  sourceFileExt?: string;
  tracks: TabTrack[];
  updatedAtMs: number;
  syncStatus?: 'local' | 'synced' | 'pending';
}

export interface SavedAiSoundPreset {
  id: string;
  name: string;
  instrumentHint: InstrumentType;
  promptHistory: string[];
  tone: DspToneConfig;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface TuningPreset {
  id: string;
  label: string;
  strings: number;
  tuning: number[]; // MIDI top string to bottom string
  forBass?: boolean;
}

export interface ChordTemplate {
  name: string;
  frets: (number | null)[]; // length 6, string 0 (high e) to string 5 (low E)
}

export interface CursorPosition {
  trackIndex: number;
  measureIndex: number;
  beatIndex: number;
  stringIndex: number;
}

export interface PlaybackHead {
  measureIndex: number;
  beatIndex: number;
  progressInBeat: number;
  beatByTrack?: Record<number, number>;
}

export function getEffectiveTuplet(beat: Pick<TabBeat, 'triplet' | 'tuplet'>): TupletSpec | null {
  if (beat.tuplet && beat.tuplet.actual > 1 && beat.tuplet.normal > 0) {
    return beat.tuplet;
  }
  if (beat.triplet) {
    return { actual: 3, normal: 2 };
  }
  return null;
}

export function durationToQuarterBeats(
  duration: NoteDuration,
  dotted?: boolean,
  triplet?: boolean,
  tuplet?: TupletSpec | null,
  doubleDotted?: boolean
): number {
  const baseMap: Record<NoteDuration, number> = {
    '0': 8,
    '1': 4,
    '2': 2,
    '4': 1,
    '8': 0.5,
    '16': 0.25,
    '32': 0.125,
    '64': 0.0625,
    '128': 0.03125,
  };
  let val = baseMap[duration] ?? 1;
  if (doubleDotted) val *= 1.75;
  else if (dotted) val *= 1.5;
  const effTuplet =
    tuplet && tuplet.actual > 1 && tuplet.normal > 0
      ? tuplet
      : triplet
      ? { actual: 3, normal: 2 }
      : null;
  if (effTuplet) {
    val *= effTuplet.normal / effTuplet.actual;
  }
  return val;
}

export function beatDurationToQuarterBeats(
  beat: Pick<TabBeat, 'duration' | 'dotted' | 'doubleDotted' | 'triplet' | 'tuplet'>
): number {
  return durationToQuarterBeats(beat.duration, beat.dotted, beat.triplet, beat.tuplet, beat.doubleDotted);
}

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function midiToNoteName(midi: number): string {
  const name = NOTE_NAMES[((midi % 12) + 12) % 12];
  const octave = Math.floor(midi / 12) - 1;
  return `${name}${octave}`;
}

export function midiToPitchClass(midi: number): string {
  return NOTE_NAMES[((midi % 12) + 12) % 12];
}

export function createId(prefix = 'id'): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}_${Date.now().toString(36).slice(-4)}`;
}

const EXACT_RHYTHM_TOKENS: Array<{
  q: number;
  duration: NoteDuration;
  dotted?: boolean;
}> = [
  { q: 8, duration: '0' },
  { q: 6, duration: '1', dotted: true },
  { q: 4, duration: '1' },
  { q: 3, duration: '2', dotted: true },
  { q: 2, duration: '2' },
  { q: 1.5, duration: '4', dotted: true },
  { q: 1, duration: '4' },
  { q: 0.75, duration: '8', dotted: true },
  { q: 0.5, duration: '8' },
  { q: 0.375, duration: '16', dotted: true },
  { q: 0.25, duration: '16' },
  { q: 0.125, duration: '32' },
  { q: 0.0625, duration: '64' },
  { q: 0.03125, duration: '128' },
];

export function isBeamableDuration(dur: NoteDuration): boolean {
  return dur === '8' || dur === '16' || dur === '32' || dur === '64' || dur === '128';
}

export function getBeamLevelCount(dur: NoteDuration): number {
  switch (dur) {
    case '8':
      return 1;
    case '16':
      return 2;
    case '32':
      return 3;
    case '64':
      return 4;
    case '128':
      return 5;
    default:
      return 0;
  }
}

/**
 * Consolidates consecutive rests in a measure into the fewest, largest-value
 * musical rest figures possible (e.g. 4 quarter rests in 4/4 -> 1 whole rest).
 */
export function consolidateRestsInMeasure(
  beats: TabBeat[],
  ts?: TimeSignature
): TabBeat[] {
  if (!Array.isArray(beats) || beats.length === 0) return [];
  const EPS = 0.004;

  const isEmptyBeat = (b: TabBeat): boolean =>
    Boolean(b.isRest) || !Array.isArray(b.notes) || b.notes.length === 0;

  // Step 1: Collapse consecutive all-rest beats forming complete tuplet groups (e.g. 3 triplet eighth rests -> 1 quarter rest)
  const preCollapsed: TabBeat[] = [];
  let pIdx = 0;
  while (pIdx < beats.length) {
    const cur = beats[pIdx];
    const tup = getEffectiveTuplet(cur);
    if (isEmptyBeat(cur) && tup && pIdx + tup.actual <= beats.length) {
      let allMatch = true;
      let groupQ = 0;
      for (let k = 0; k < tup.actual; k++) {
        const candidate = beats[pIdx + k];
        const candTup = getEffectiveTuplet(candidate);
        if (
          !isEmptyBeat(candidate) ||
          !candTup ||
          candTup.actual !== tup.actual ||
          candTup.normal !== tup.normal
        ) {
          allMatch = false;
          break;
        }
        groupQ += beatDurationToQuarterBeats(candidate);
      }
      if (allMatch && groupQ > 0.025) {
        const exactMatch = EXACT_RHYTHM_TOKENS.find((t) => Math.abs(t.q - groupQ) <= EPS);
        if (exactMatch) {
          preCollapsed.push({
            id: cur.id,
            duration: exactMatch.duration,
            ...(exactMatch.dotted ? { dotted: true } : {}),
            isRest: true,
            notes: [],
            ...(cur.dynamicMark ? { dynamicMark: cur.dynamicMark } : {}),
            ...(cur.chordName ? { chordName: cur.chordName } : {}),
          });
          pIdx += tup.actual;
          continue;
        }
      }
    }
    preCollapsed.push(cur);
    pIdx++;
  }

  const isPlainRest = (b: TabBeat): boolean => {
    if (!isEmptyBeat(b)) return false;
    if (getEffectiveTuplet(b)) return false;
    return true;
  };

  const decomposeRestSpan = (totalQ: number, templateId?: string): TabBeat[] => {
    const out: TabBeat[] = [];
    let rem = totalQ;
    let first = true;
    let guard = 0;

    // Whole-bar convenience check
    if (ts) {
      const barQ = (ts.numerator || 4) * (4 / (ts.denominator || 4));
      if (Math.abs(totalQ - barQ) <= EPS) {
        if (Math.abs(barQ - 4) <= EPS) {
          return [{ id: templateId || createId('b'), duration: '1', isRest: true, notes: [] }];
        }
        if (Math.abs(barQ - 3) <= EPS) {
          return [{ id: templateId || createId('b'), duration: '2', dotted: true, isRest: true, notes: [] }];
        }
        if (Math.abs(barQ - 2) <= EPS) {
          return [{ id: templateId || createId('b'), duration: '2', isRest: true, notes: [] }];
        }
        if (Math.abs(barQ - 6) <= EPS) {
          return [{ id: templateId || createId('b'), duration: '1', dotted: true, isRest: true, notes: [] }];
        }
      }
    }

    while (rem > 0.025 && guard < 16) {
      guard++;
      const pick =
        EXACT_RHYTHM_TOKENS.find((t) => t.q <= rem + EPS) ||
        EXACT_RHYTHM_TOKENS[EXACT_RHYTHM_TOKENS.length - 1];
      out.push({
        id: first && templateId ? templateId : createId('b'),
        duration: pick.duration,
        ...(pick.dotted ? { dotted: true } : {}),
        isRest: true,
        notes: [],
      });
      first = false;
      rem -= pick.q;
    }
    return out;
  };

  const result: TabBeat[] = [];
  let i = 0;
  while (i < preCollapsed.length) {
    const b = preCollapsed[i];
    if (!isPlainRest(b)) {
      result.push(b);
      i++;
      continue;
    }

    let j = i;
    let spanQ = 0;
    while (j < preCollapsed.length && isPlainRest(preCollapsed[j])) {
      const cur = preCollapsed[j];
      if (
        j > i &&
        (cur.dynamicMark || cur.dynamicChange || cur.tempoMarking || cur.chordName)
      ) {
        break;
      }
      spanQ += beatDurationToQuarterBeats(cur);
      j++;
    }

    if (j - i <= 1) {
      result.push(b);
      i = j;
      continue;
    }

    const consolidated = decomposeRestSpan(spanQ, b.id);
    if (consolidated.length > 0) {
      if (b.dynamicMark) consolidated[0].dynamicMark = b.dynamicMark;
      if (b.dynamicChange) {
        consolidated[0].dynamicChange = b.dynamicChange;
        consolidated[0].dynamicChangeBeats = b.dynamicChangeBeats;
        consolidated[0].dynamicTargetMark = b.dynamicTargetMark;
        consolidated[0].dynamicTargetVelocity = b.dynamicTargetVelocity;
      }
      if (b.tempoMarking) {
        consolidated[0].tempoMarking = b.tempoMarking;
        consolidated[0].tempoChangeBeats = b.tempoChangeBeats;
        consolidated[0].tempoTargetBpm = b.tempoTargetBpm;
      }
      if (b.chordName) consolidated[0].chordName = b.chordName;
      result.push(...consolidated);
    } else {
      result.push(b);
    }
    i = j;
  }

  return result;
}

export interface MetricBeamGroup {
  startIdx: number;
  endIdx: number;
  tupletActual: number | null;
}

/**
 * Computes beamed beat ranges strictly grouped by time signature beat units:
 * - In 4/4, 3/4, 2/4, 5/4 (quarter-note beat): groups per quarter note (2 eighths, 4 sixteenths, 8 32nds).
 * - In 6/8, 9/8, 12/8 (compound dotted-quarter beat): groups 3 eighths / 6 sixteenths per dotted quarter.
 * - Tupletted runs are grouped together up to tuplet.actual notes.
 */
export function computeMetricBeamGroups(
  beats: TabBeat[],
  ts?: TimeSignature
): MetricBeamGroup[] {
  const num = ts?.numerator || 4;
  const den = ts?.denominator || 4;
  const isCompoundEighth = den === 8 && num >= 6 && num % 3 === 0;
  const beatUnitQ = isCompoundEighth
    ? 1.5
    : den === 2
    ? 2
    : den === 8
    ? 1
    : den === 16
    ? 0.5
    : 1; // 4/4, 3/4, 2/4 -> 1 quarter beat per beam group

  const groups: MetricBeamGroup[] = [];
  let posQ = 0;
  let i = 0;

  const isNoteBeamable = (b: TabBeat) =>
    !b.isRest && Array.isArray(b.notes) && b.notes.length > 0 && isBeamableDuration(b.duration);

  while (i < beats.length) {
    const b = beats[i];
    const tup = getEffectiveTuplet(b);
    const q = beatDurationToQuarterBeats(b);

    if (tup) {
      const startIdx = i;
      let count = 0;
      while (i < beats.length && count < tup.actual) {
        const curTup = getEffectiveTuplet(beats[i]);
        if (!curTup || curTup.actual !== tup.actual || curTup.normal !== tup.normal) break;
        posQ += beatDurationToQuarterBeats(beats[i]);
        i++;
        count++;
      }
      groups.push({ startIdx, endIdx: i - 1, tupletActual: tup.actual });
      continue;
    }

    if (!isNoteBeamable(b)) {
      groups.push({ startIdx: i, endIdx: i, tupletActual: null });
      posQ += q;
      i++;
      continue;
    }

    const groupIdx = Math.floor((posQ + 1e-4) / beatUnitQ);
    const groupEndQ = (groupIdx + 1) * beatUnitQ;
    const startIdx = i;
    let endIdx = i;
    posQ += q;
    i++;

    while (i < beats.length) {
      const nextB = beats[i];
      if (getEffectiveTuplet(nextB) || !isNoteBeamable(nextB)) break;
      const nextGroupIdx = Math.floor((posQ + 1e-4) / beatUnitQ);
      if (nextGroupIdx !== groupIdx) break;
      const nextQ = beatDurationToQuarterBeats(nextB);
      if (posQ + nextQ > groupEndQ + 0.02) break;
      posQ += nextQ;
      endIdx = i;
      i++;
    }

    groups.push({ startIdx, endIdx, tupletActual: null });
  }

  return groups;
}

/**
 * Normalizes a measure's beats so their summed duration strictly matches
 * `timeSignature` (never underfilled or overfilled).
 */
export function normalizeMeasureBeatsToTimeSig(
  beats: TabBeat[],
  ts: TimeSignature
): TabBeat[] {
  const safeNum = Math.max(1, Math.min(16, Math.round(ts?.numerator || 4)));
  const safeDen = ([2, 4, 8, 16].includes(ts?.denominator) ? ts.denominator : 4) as 2 | 4 | 8 | 16;
  const targetQ = safeNum * (4 / safeDen);
  const EPS = 0.005;

  const out: TabBeat[] = [];
  let sumQ = 0;

  for (const beat of beats) {
    const q = beatDurationToQuarterBeats(beat);
    if (sumQ + q <= targetQ + EPS) {
      out.push(beat);
      sumQ += q;
      if (Math.abs(targetQ - sumQ) <= EPS) break;
    } else {
      const rem = targetQ - sumQ;
      if (rem >= 0.03) {
        const fit = EXACT_RHYTHM_TOKENS.find((t) => t.q <= rem + EPS);
        if (fit) {
          out.push({
            ...beat,
            duration: fit.duration,
            dotted: Boolean(fit.dotted),
            doubleDotted: false,
            triplet: false,
            tuplet: null,
          });
          sumQ += fit.q;
        }
      }
      break;
    }
  }

  let guard = 0;
  while (sumQ < targetQ - EPS && guard < 32) {
    guard++;
    const rem = targetQ - sumQ;
    const pick =
      EXACT_RHYTHM_TOKENS.find((t) => t.q <= rem + EPS) ||
      EXACT_RHYTHM_TOKENS[EXACT_RHYTHM_TOKENS.length - 1];
    out.push({
      id: createId('b'),
      duration: pick.duration,
      dotted: Boolean(pick.dotted),
      isRest: true,
      notes: [],
    });
    sumQ += pick.q;
  }

  if (out.length === 0) {
    out.push({
      id: createId('b'),
      duration: '1',
      isRest: true,
      notes: [],
    });
  }

  return consolidateRestsInMeasure(out, { numerator: safeNum, denominator: safeDen });
}

export const PROMINENCE_GAIN_MAP: Record<TrackProminence, number> = {
  background: 0.66,
  normal: 1.0,
  featured: 1.38,
  lead: 1.72,
};

export const PROMINENCE_TARGET_VOLUME_MAP: Record<TrackProminence, number> = {
  background: 62,
  normal: 76,
  featured: 88,
  lead: 98,
};

export function getInstrumentLoudnessCalibration(track: TabTrack): number {
  const drive = typeof track.tone?.drive === 'number' ? track.tone.drive : 0;
  const gain = typeof track.tone?.gain === 'number' ? track.tone.gain : 50;
  const cs = track.tone?.customSynth;

  let base = 1.0;
  switch (track.instrument) {
    case 'electric_metal':
      base = 0.78 - Math.max(0, drive - 45) * 0.0022;
      break;
    case 'electric_crunch':
      base = 0.9 - Math.max(0, drive - 30) * 0.0014;
      break;
    case 'electric_clean':
      base = 1.05;
      break;
    case 'acoustic_steel':
      base = 1.06;
      break;
    case 'acoustic_nylon':
      base = 1.14;
      break;
    case 'bass_finger':
      base = 1.04;
      break;
    case 'bass_slap':
      base = 0.96;
      break;
    case 'synth_pad':
      base = 1.12;
      break;
    case 'drums':
      base = 0.92;
      break;
    default:
      base = 1.0;
  }

  if (cs) {
    if (cs.synthEngine === 'analog_osc' || cs.synthEngine === 'bowed_string') {
      base *= 0.94;
    } else if (cs.synthEngine === 'fm_bell_pad') {
      base *= 1.05;
    }
  }

  // Compensate gently for high input gain saturation so loud preamps match cleaner tracks
  const gainComp = track.instrument === 'drums' ? 1.0 : Math.max(0.84, Math.min(1.12, 1.06 - (gain - 50) * 0.002));
  return Math.max(0.65, Math.min(1.28, base * gainComp));
}

export function computeEffectiveTrackGain(track: TabTrack, unisonMixEnabled?: boolean): number {
  const safeVol = Math.max(0, Math.min(100, Number.isFinite(track.volume) ? track.volume : 82));
  const prominence: TrackProminence = track.prominence || 'normal';
  const promMult = PROMINENCE_GAIN_MAP[prominence] ?? 1.0;
  const cal = unisonMixEnabled ? getInstrumentLoudnessCalibration(track) : 1.0;
  return Math.min(1.65, (safeVol / 100) * 0.82 * promMult * cal);
}

export function equalizeProjectTrackVolumes(tracks: TabTrack[]): TabTrack[] {
  return tracks.map((trk) => {
    const prom: TrackProminence = trk.prominence || 'normal';
    return {
      ...trk,
      prominence: prom,
      volume: PROMINENCE_TARGET_VOLUME_MAP[prom],
    };
  });
}


