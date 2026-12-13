import {
  AiCustomSynthProfile,
  AiToneMode,
  CustomSynthEngine,
  DspToneConfig,
  InstrumentType,
  NoteDuration,
  SaturationCharacter,
  TabBeat,
  TabMeasure,
  TabNote,
  TimeSignature,
  beatDurationToQuarterBeats,
  consolidateRestsInMeasure,
  createId,
  normalizeMeasureBeatsToTimeSig,
} from '../types/music';
import { DEFAULT_TONES } from '../data/presets';

export interface LocalAiToneResponse {
  toneLabel: string;
  ampModel: DspToneConfig['ampModel'];
  cabinet: DspToneConfig['cabinet'];
  gain: number;
  drive: number;
  brightness: number;
  bodyResonance: number;
  pickAttack: number;
  bass: number;
  mid: number;
  treble: number;
  reverbMix: number;
  delayMix: number;
  delayTimeMs: number;
  chorusMix: number;
  compression: number;
  aiRealism: number;
  notes?: string;
  customSynth?: Partial<AiCustomSynthProfile> & {
    sustainMs?: number;
    tremoloRate10?: number;
  };
}

export interface LocalScoreMeasureContext {
  number?: number;
  section?: string;
  inferredHarmony?: string;
  bassRoot?: string;
  allowedPitchClasses?: number[];
  chordTonePitchClasses?: number[];
  beatAccentsQ?: number[];
  beatSlots?: Array<{
    startQ?: number;
    endQ?: number;
    qPos?: number;
    durationQ?: number;
    chordName?: string;
    harmonyLabel?: string;
    chordTonePitchClasses?: number[];
    rootPitchClass?: number | null;
    soundingPitchClasses?: number[];
  }>;
}

export interface LocalAiTrackChunkResponse {
  trackName: string;
  toneDescription: string;
  previousTailSummary: string;
  measures: Array<{
    number: number;
    section?: string;
    beats: Array<Partial<TabBeat>>;
  }>;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function makeHashSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function designLocalAiTone(
  prompt: string,
  instrument: InstrumentType,
  mode: AiToneMode,
  currentTone: DspToneConfig
): LocalAiToneResponse {
  const lower = prompt.toLowerCase();
  const base = { ...(DEFAULT_TONES[instrument] || DEFAULT_TONES.electric_clean), ...currentTone };

  if (mode === 'tweak_params') {
    const out: LocalAiToneResponse = {
      toneLabel: base.toneLabel,
      ampModel: base.ampModel,
      cabinet: base.cabinet,
      gain: base.gain,
      drive: base.drive,
      brightness: base.brightness,
      bodyResonance: base.bodyResonance,
      pickAttack: base.pickAttack,
      bass: base.bass,
      mid: base.mid,
      treble: base.treble,
      reverbMix: base.reverbMix,
      delayMix: base.delayMix,
      delayTimeMs: base.delayTimeMs,
      chorusMix: base.chorusMix,
      compression: base.compression,
      aiRealism: base.aiRealism,
    };

    const csPatch: NonNullable<LocalAiToneResponse['customSynth']> = {};
    let csTouched = false;

    if (/m[aá]s\s*(reverb|eco|espacio|ambiente|cola)|shimmer|hall/i.test(lower)) {
      out.reverbMix = clamp(out.reverbMix + 22, 0, 100);
      out.delayMix = clamp(out.delayMix + 14, 0, 100);
    }
    if (/menos\s*(reverb|eco|seco)|seco\b|dry\b/i.test(lower)) {
      out.reverbMix = clamp(out.reverbMix - 22, 0, 100);
      out.delayMix = clamp(out.delayMix - 15, 0, 100);
    }
    if (/m[aá]s\s*(gain|ganancia|distorsi[oó]n|drive|caña|agresiv|sucio|satur)/i.test(lower)) {
      out.drive = clamp(out.drive + 22, 0, 100);
      out.gain = clamp(out.gain + 14, 0, 100);
    }
    if (/menos\s*(gain|ganancia|distorsi[oó]n|drive)|limpi/i.test(lower)) {
      out.drive = clamp(out.drive - 24, 0, 100);
      out.gain = clamp(out.gain - 10, 0, 100);
    }
    if (/brill|agud|clar|cristal|presen|punch/i.test(lower)) {
      out.brightness = clamp(out.brightness + 18, 0, 100);
      out.treble = clamp(out.treble + 15, 0, 100);
      out.pickAttack = clamp(out.pickAttack + 14, 0, 100);
    }
    if (/oscur|opac|c[aá]lid|suave|redond|dulce/i.test(lower)) {
      out.brightness = clamp(out.brightness - 18, 0, 100);
      out.treble = clamp(out.treble - 14, 0, 100);
      out.bodyResonance = clamp(out.bodyResonance + 14, 0, 100);
    }
    if (/m[aá]s\s*(grave|bajo|peso|cuerpo|sub)/i.test(lower)) {
      out.bass = clamp(out.bass + 18, 0, 100);
      out.bodyResonance = clamp(out.bodyResonance + 16, 0, 100);
      if (base.customSynth) {
        csPatch.subOctaveMix = clamp((base.customSynth.subOctaveMix || 10) + 22, 0, 100);
        csTouched = true;
      }
    }
    if (/medio|scooped|recort/i.test(lower)) {
      out.mid = /scooped|hueco|metal/i.test(lower)
        ? clamp(out.mid - 18, 0, 100)
        : clamp(out.mid + 16, 0, 100);
    }
    if (/chorus|modula|est[eé]reo|ancho/i.test(lower)) {
      out.chorusMix = clamp(out.chorusMix + 26, 0, 100);
    }
    if (/sustain|largo|eterno|cant/i.test(lower)) {
      out.compression = clamp(out.compression + 16, 0, 100);
      if (base.customSynth) {
        csPatch.sustainSec = clamp((base.customSynth.sustainSec || 2.0) + 1.1, 0.35, 4.2);
        csTouched = true;
      }
    }
    if (/ataque\s*suave|pad|swell|viol[ií]n/i.test(lower) && base.customSynth) {
      csPatch.attackMs = clamp((base.customSynth.attackMs || 15) + 95, 1, 420);
      csTouched = true;
    }
    if (/octav|shimmer|agudo\s*et[eé]reo/i.test(lower) && base.customSynth) {
      csPatch.shimmerOctaveMix = clamp((base.customSynth.shimmerOctaveMix || 10) + 32, 0, 100);
      csTouched = true;
    }
    if (/tr[eé]molo|vibraci[oó]n/i.test(lower) && base.customSynth) {
      csPatch.tremoloRateHz = clamp(base.customSynth.tremoloRateHz || 4.8, 0.5, 10);
      csPatch.tremoloDepth = clamp((base.customSynth.tremoloDepth || 0) + 45, 0, 100);
      csTouched = true;
    }

    if (csTouched) {
      out.customSynth = csPatch;
    }
    out.toneLabel = `${base.toneLabel.slice(0, 32)} + IA`;
    return out;
  }

  // Create new sound profile from descriptive prompt
  const isMetal = /metal|djent|thrash|death|high\s*gain|recto|brutal|pesad|chug/i.test(lower);
  const isFuzz = /fuzz|stoner|doom|octave|octavador|psicod[eé]lic|shoegaze|grunge/i.test(lower);
  const isCrunch = /crunch|rock|blues|plexi|overdrive|vintage|tube|v[aá]lvula|cl[aá]sic/i.test(lower);
  const isAmbient = /ambient|shimmer|espacio|pad|sinte|synth|et[eé]re|cosmos|lofi|tape|cinta/i.test(lower);
  const isBell = /campana|bell|cristal|fm|arpa|harp|celesta|koto|sitar|kalimba/i.test(lower);
  const isBowed = /viol[ií]n|chelo|cello|cuerda\s*frotada|arco|bow|orquest/i.test(lower);
  const isAcoustic = /ac[uú]stic|nylon|español|flamenc|madera|dreadnought|folk/i.test(lower);
  const isJazz = /jazz|limpi|clean|cristal|funk|chorus|soul|neo/i.test(lower);
  const isBass = instrument === 'bass_finger' || instrument === 'bass_slap' || /bajo|bass|slap|sub/i.test(lower);

  let synthEngine: CustomSynthEngine = 'hybrid_layered';
  let waveform: AiCustomSynthProfile['waveform'] = 'triangle';
  let saturationCharacter: SaturationCharacter = 'warm_tube';
  let harmonicWeights = [1.0, 0.62, 0.42, 0.28, 0.2, 0.14, 0.09, 0.06, 0.04, 0.03, 0.02, 0.01];
  let ampModel: DspToneConfig['ampModel'] = base.ampModel;
  let cabinet: DspToneConfig['cabinet'] = base.cabinet;
  let drive = base.drive;
  let gain = base.gain;
  let brightness = base.brightness;
  let bodyResonance = base.bodyResonance;
  let pickAttack = base.pickAttack;
  let bass = base.bass;
  let mid = base.mid;
  let treble = base.treble;
  let reverbMix = base.reverbMix;
  let delayMix = base.delayMix;
  let delayTimeMs = base.delayTimeMs;
  let chorusMix = base.chorusMix;
  let compression = base.compression;

  let attackMs = 10;
  let sustainSec = 2.2;
  let subOctaveMix = 12;
  let shimmerOctaveMix = 10;
  let detuneCents = 8;
  let formantHz = 720;
  let formantQ = 2.0;
  let formantGainDb = 3;
  let inharmonicity = 10;
  let pluckPosition = 0.18;
  let loopDamping = 0.34;
  let tremoloRateHz = 0;
  let tremoloDepth = 0;
  let label = prompt.trim().slice(0, 38) || 'Diseño IA Studio';

  if (isMetal) {
    synthEngine = 'plucked_waveguide';
    waveform = 'sawtooth';
    saturationCharacter = 'tight_metal';
    ampModel = 'modern_highgain';
    cabinet = '4x12_vintage';
    gain = 86;
    drive = 84;
    brightness = 74;
    bodyResonance = 60;
    pickAttack = 90;
    bass = 66;
    mid = 44;
    treble = 76;
    reverbMix = 16;
    delayMix = 18;
    delayTimeMs = 290;
    chorusMix = 6;
    compression = 72;
    harmonicWeights = [1.0, 0.78, 0.68, 0.56, 0.45, 0.34, 0.25, 0.18, 0.12, 0.08, 0.05, 0.03];
    pluckPosition = 0.11;
    loopDamping = 0.24;
    formantHz = 1150;
    formantQ = 1.8;
    formantGainDb = 4;
    sustainSec = 2.6;
  } else if (isFuzz) {
    synthEngine = 'hybrid_layered';
    waveform = 'square';
    saturationCharacter = 'fuzz_octave';
    ampModel = 'tweed_crunch';
    cabinet = '4x12_vintage';
    gain = 82;
    drive = 78;
    brightness = 58;
    bodyResonance = 74;
    pickAttack = 68;
    bass = 74;
    mid = 66;
    treble = 62;
    reverbMix = 36;
    delayMix = 28;
    delayTimeMs = 360;
    chorusMix = 20;
    compression = 62;
    subOctaveMix = 42;
    shimmerOctaveMix = 24;
    detuneCents = 16;
    formantHz = 620;
    formantQ = 2.4;
    formantGainDb = 5;
    sustainSec = 2.8;
  } else if (isBowed) {
    synthEngine = 'bowed_string';
    waveform = 'sawtooth';
    saturationCharacter = 'warm_tube';
    ampModel = 'studio_direct';
    cabinet = 'direct_line';
    gain = 64;
    drive = 10;
    brightness = 60;
    bodyResonance = 82;
    pickAttack = 18;
    bass = 62;
    mid = 68;
    treble = 58;
    reverbMix = 56;
    delayMix = 16;
    delayTimeMs = 380;
    chorusMix = 34;
    compression = 44;
    attackMs = 145;
    sustainSec = 3.2;
    detuneCents = 18;
    formantHz = 540;
    formantQ = 2.6;
    formantGainDb = 6;
  } else if (isBell) {
    synthEngine = 'fm_bell_pad';
    waveform = 'sine';
    saturationCharacter = 'clean';
    ampModel = 'studio_direct';
    cabinet = 'direct_line';
    gain = 60;
    drive = 4;
    brightness = 82;
    bodyResonance = 44;
    pickAttack = 72;
    bass = 44;
    mid = 52;
    treble = 78;
    reverbMix = 54;
    delayMix = 38;
    delayTimeMs = 410;
    chorusMix = 32;
    compression = 36;
    attackMs = 8;
    sustainSec = 2.9;
    inharmonicity = 48;
    shimmerOctaveMix = 45;
    detuneCents = 12;
    formantHz = 1480;
  } else if (isAmbient || instrument === 'synth_pad') {
    synthEngine = 'analog_osc';
    waveform = 'sawtooth';
    saturationCharacter = 'tape_warmth';
    ampModel = 'studio_direct';
    cabinet = 'direct_line';
    gain = 58;
    drive = 12;
    brightness = 64;
    bodyResonance = 66;
    pickAttack = 20;
    bass = 60;
    mid = 54;
    treble = 64;
    reverbMix = 68;
    delayMix = 46;
    delayTimeMs = 460;
    chorusMix = 58;
    compression = 42;
    attackMs = 110;
    sustainSec = 3.5;
    subOctaveMix = 28;
    shimmerOctaveMix = 42;
    detuneCents = 24;
    formantHz = 780;
    formantGainDb = 4;
  } else if (isAcoustic) {
    synthEngine = 'plucked_waveguide';
    waveform = 'triangle';
    saturationCharacter = 'clean';
    ampModel = 'acoustic_preamp';
    cabinet = 'acoustic_dreadnought';
    gain = 60;
    drive = 4;
    brightness = /nylon|español|c[aá]lid/i.test(lower) ? 52 : 76;
    bodyResonance = 84;
    pickAttack = /nylon|dedos/i.test(lower) ? 46 : 70;
    bass = 58;
    mid = 56;
    treble = 68;
    reverbMix = 36;
    delayMix = 8;
    chorusMix = 10;
    compression = 32;
    pluckPosition = 0.22;
    loopDamping = /nylon/i.test(lower) ? 0.48 : 0.34;
    formantHz = 460;
    formantQ = 1.9;
    formantGainDb = 5;
  } else if (isCrunch) {
    synthEngine = 'plucked_waveguide';
    waveform = 'triangle';
    saturationCharacter = 'warm_tube';
    ampModel = 'tweed_crunch';
    cabinet = '4x12_vintage';
    gain = 72;
    drive = 58;
    brightness = 66;
    bodyResonance = 58;
    pickAttack = 76;
    bass = 60;
    mid = 70;
    treble = 66;
    reverbMix = 24;
    delayMix = 20;
    chorusMix = 12;
    compression = 48;
    formantHz = 840;
    formantGainDb = 4;
  } else if (isBass) {
    synthEngine = 'plucked_waveguide';
    waveform = 'triangle';
    saturationCharacter = 'warm_tube';
    ampModel = 'bass_svt';
    cabinet = 'bass_8x10';
    gain = 70;
    drive = /slap|gruñ|punch|modern/i.test(lower) ? 30 : 18;
    brightness = /slap|brill/i.test(lower) ? 74 : 48;
    bodyResonance = 80;
    pickAttack = /slap|p[uú]a/i.test(lower) ? 86 : 56;
    bass = 78;
    mid = 58;
    treble = 52;
    reverbMix = 10;
    delayMix = 0;
    compression = 68;
    subOctaveMix = 34;
    pluckPosition = 0.26;
    formantHz = 360;
    formantGainDb = 4;
  } else {
    // Boutique Jazz / Clean / Funk
    synthEngine = 'hybrid_layered';
    waveform = 'triangle';
    saturationCharacter = isJazz ? 'tape_warmth' : 'clean';
    ampModel = 'clean_twin';
    cabinet = '2x12_jazz';
    gain = 54;
    drive = 14;
    brightness = 68;
    bodyResonance = 58;
    pickAttack = 64;
    bass = 56;
    mid = 54;
    treble = 68;
    reverbMix = 36;
    delayMix = 24;
    delayTimeMs = 350;
    chorusMix = 32;
    compression = 44;
    shimmerOctaveMix = 18;
    detuneCents = 12;
    formantHz = 740;
    formantGainDb = 3;
  }

  if (/tr[eé]molo/i.test(lower)) {
    tremoloRateHz = 5.2;
    tremoloDepth = 55;
  }
  if (/delay|eco/i.test(lower)) {
    delayMix = clamp(delayMix + 28, 25, 78);
  }
  if (/chorus|est[eé]reo/i.test(lower)) {
    chorusMix = clamp(chorusMix + 26, 25, 85);
  }

  return {
    toneLabel: label,
    ampModel,
    cabinet,
    gain,
    drive,
    brightness,
    bodyResonance,
    pickAttack,
    bass,
    mid,
    treble,
    reverbMix,
    delayMix,
    delayTimeMs,
    chorusMix,
    compression,
    aiRealism: 88,
    notes: `Tono "${label}" diseñado localmente con síntesis física y cadena DSP.`,
    customSynth: {
      id: createId('ai_synth_local'),
      description: `Perfil DSP/Síntesis local para "${label}"`,
      synthEngine,
      waveform,
      harmonicWeights,
      inharmonicity,
      pluckPosition,
      loopDamping,
      sustainSec,
      attackMs,
      subOctaveMix,
      shimmerOctaveMix,
      detuneCents,
      formantHz,
      formantQ,
      formantGainDb,
      saturationCharacter,
      tremoloRateHz,
      tremoloDepth,
    },
  };
}

function findBestFretOnString(
  tuning: number[],
  pitchClass: number,
  preferLowFrets = true
): { string: number; fret: number } {
  const candidates: Array<{ string: number; fret: number; score: number }> = [];
  for (let s = 0; s < tuning.length; s++) {
    const openPc = ((tuning[s] % 12) + 12) % 12;
    const baseFret = ((pitchClass - openPc) % 12 + 12) % 12;
    for (const fret of [baseFret, baseFret + 12]) {
      if (fret > 19) continue;
      const distPenalty = preferLowFrets ? fret * 1.15 : Math.abs(fret - 7) * 0.9;
      candidates.push({ string: s, fret, score: distPenalty });
    }
  }
  candidates.sort((a, b) => a.score - b.score);
  const picked = candidates[0];
  return picked ? { string: picked.string, fret: picked.fret } : { string: Math.max(0, tuning.length - 1), fret: 0 };
}

function findMelodyPosition(
  tuning: number[],
  pitchClass: number,
  targetMidString = 1
): { string: number; fret: number } {
  const upperStrings = Math.min(3, tuning.length);
  let best = { string: Math.min(targetMidString, tuning.length - 1), fret: 5, dist: 999 };
  for (let s = 0; s < upperStrings; s++) {
    const openPc = ((tuning[s] % 12) + 12) % 12;
    const baseFret = ((pitchClass - openPc) % 12 + 12) % 12;
    for (const fret of [baseFret, baseFret + 12]) {
      if (fret < 2 || fret > 17) continue;
      const dist = Math.abs(fret - 7) + Math.abs(s - targetMidString) * 2.2;
      if (dist < best.dist) {
        best = { string: s, fret, dist };
      }
    }
  }
  return { string: best.string, fret: best.fret };
}

function parseRootPcFromKey(keySig: string): number {
  const clean = (keySig || 'Em').trim();
  const map: Record<string, number> = {
    C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5,
    'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11,
  };
  const m = clean.match(/^([A-G][#b]?)/i);
  if (!m) return 4;
  const normalized = m[1].charAt(0).toUpperCase() + m[1].slice(1);
  return map[normalized] ?? 4;
}

function buildScalePcs(rootPc: number, minor: boolean): number[] {
  const intervals = minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
  return intervals.map((i) => (rootPc + i) % 12);
}

function splitBarIntoGrid(
  ts: TimeSignature,
  unit: '8' | '4'
): Array<{ duration: NoteDuration; dotted?: boolean }> {
  const num = Math.max(1, ts.numerator || 4);
  const den = ts.denominator || 4;
  const barQ = num * (4 / den);
  const stepQ = unit === '8' ? 0.5 : 1.0;
  const count = Math.max(1, Math.floor(barQ / stepQ + 0.001));
  const out: Array<{ duration: NoteDuration; dotted?: boolean }> = Array.from({ length: count }, () => ({
    duration: unit,
  }));
  const remQ = barQ - count * stepQ;
  if (remQ >= 0.49) out.push({ duration: '8' });
  else if (remQ >= 0.24) out.push({ duration: '16' });
  return out;
}

export function composeLocalAiTrack(params: {
  instrument: InstrumentType;
  instrumentSpec?: string;
  musicalStyle?: string;
  keySignature: string;
  timeSignature: TimeSignature;
  tuning: number[];
  startMeasure: number;
  endMeasure: number;
  prompt: string;
  scoreMeasures?: LocalScoreMeasureContext[];
}): LocalAiTrackChunkResponse {
  const {
    instrument,
    instrumentSpec = '',
    musicalStyle = '',
    keySignature,
    timeSignature,
    tuning,
    startMeasure,
    endMeasure,
    prompt,
    scoreMeasures = [],
  } = params;

  const desc = `${instrumentSpec} ${musicalStyle} ${prompt}`.toLowerCase();
  const isMinor = /m\b|menor|dark|oscur|metal|rock|dram/i.test(`${keySignature} ${desc}`);
  const rootPc = parseRootPcFromKey(keySignature);
  const fallbackScale = buildScalePcs(rootPc, isMinor);
  const seed = makeHashSeed(`${instrument}:${prompt}:${startMeasure}`);
  const wantsDoubleKick =
    instrument === 'drums' && /doble\s*bombo|double\s*kick|metal|djent|thrash|death|prog/i.test(desc);
  const isMetalStyle = instrument === 'electric_metal' || /metal|djent|thrash|heavy|r[ií]tmic/i.test(desc);
  const isSoloStyle = /solo|solista|melod|lead|arpeg/i.test(desc);

  const labelByInst: Record<InstrumentType, string> = {
    electric_clean: 'Guitarra Limpia IA',
    electric_crunch: 'Guitarra Crunch IA',
    electric_metal: 'Rítmica Metal IA',
    acoustic_steel: 'Acústica Arpegios IA',
    acoustic_nylon: 'Clásica Nylon IA',
    bass_finger: 'Bajo Groove IA',
    bass_slap: 'Bajo Slap IA',
    synth_pad: 'Pad Atmosférico IA',
    drums: wantsDoubleKick ? 'Batería Doble Bombo IA' : 'Batería Studio IA',
  };

  const measuresOut: LocalAiTrackChunkResponse['measures'] = [];

  for (let mNum = startMeasure; mNum <= endMeasure; mNum++) {
    const idxOffset = mNum - startMeasure;
    const ctxM = scoreMeasures[idxOffset] || scoreMeasures.find((cm) => cm.number === mNum);
    const barPcs =
      ctxM?.allowedPitchClasses && ctxM.allowedPitchClasses.length >= 3
        ? ctxM.allowedPitchClasses
        : fallbackScale;
    const chordPcs =
      ctxM?.chordTonePitchClasses && ctxM.chordTonePitchClasses.length >= 2
        ? ctxM.chordTonePitchClasses
        : [barPcs[0], barPcs[2 % barPcs.length], barPcs[4 % barPcs.length]];

    const barRootPc =
      ctxM?.beatSlots?.[0]?.rootPitchClass !== undefined && ctxM.beatSlots[0].rootPitchClass !== null
        ? ctxM.beatSlots[0].rootPitchClass
        : chordPcs[0] ?? rootPc;

    const getSlotPc = (qPos: number): { root: number; chord: number[] } => {
      const slot = ctxM?.beatSlots?.find((s) => {
        const start = s.startQ ?? s.qPos ?? 0;
        const end = s.endQ ?? start + (s.durationQ ?? 1);
        return qPos >= start - 0.05 && qPos < end - 0.02;
      });
      const root =
        slot?.rootPitchClass !== undefined && slot.rootPitchClass !== null
          ? slot.rootPitchClass
          : barRootPc;
      const chord =
        slot?.chordTonePitchClasses && slot.chordTonePitchClasses.length > 0
          ? slot.chordTonePitchClasses
          : chordPcs;
      return { root, chord };
    };

    let rawBeats: Partial<TabBeat>[] = [];
    const lowStr = Math.max(0, tuning.length - 1);
    const fifthStr = Math.max(0, tuning.length - 2);

    if (instrument === 'drums') {
      const grid = splitBarIntoGrid(timeSignature, '8');
      let qAcc = 0;
      rawBeats = grid.map((cell, bIdx) => {
        const notes: TabNote[] = [];
        const isDownbeat = bIdx === 0;
        const isBackbeat = Math.abs(qAcc - 1.0) < 0.08 || Math.abs(qAcc - 3.0) < 0.08;
        const isKickBeat =
          wantsDoubleKick
            ? bIdx % 2 === 0 || bIdx % 4 === 1
            : isDownbeat || Math.abs(qAcc - 2.0) < 0.08 || Math.abs(qAcc - 2.5) < 0.08;

        if (isDownbeat && mNum % 4 === 1) {
          notes.push({ string: 0, fret: 49, velocity: 108, accent: true });
        } else if (bIdx === grid.length - 1) {
          notes.push({ string: 2, fret: 46, velocity: 92 });
        } else {
          notes.push({ string: 1, fret: 42, velocity: bIdx % 2 === 0 ? 94 : 76 });
        }

        if (isKickBeat) {
          notes.push({ string: 5, fret: 36, velocity: isDownbeat ? 114 : 98, accent: isDownbeat });
        }
        if (isBackbeat) {
          notes.push({ string: 3, fret: 38, velocity: 112, accent: true });
        }

        qAcc += cell.duration === '16' ? 0.25 : 0.5;
        return { duration: cell.duration, notes };
      });
    } else if (instrument === 'bass_finger' || instrument === 'bass_slap') {
      const grid = splitBarIntoGrid(timeSignature, '8');
      let qAcc = 0;
      const isSlap = instrument === 'bass_slap';
      rawBeats = grid.map((cell, bIdx) => {
        const { root, chord } = getSlotPc(qAcc);
        const fifth = (root + 7) % 12;
        const chosenPc =
          bIdx % 4 === 0
            ? root
            : bIdx % 4 === 2
            ? fifth
            : chord[(bIdx + seed) % chord.length] ?? root;
        const pos = findBestFretOnString(tuning, chosenPc, true);
        const notes: TabNote[] = [
          {
            string: isSlap && bIdx % 4 === 2 ? Math.max(0, pos.string - 1) : pos.string,
            fret: pos.fret,
            velocity: bIdx === 0 ? 110 : bIdx % 2 === 0 ? 96 : 78,
            accent: bIdx === 0,
            slap: isSlap && bIdx % 2 === 0,
            pop: isSlap && bIdx % 4 === 2,
          },
        ];
        qAcc += cell.duration === '16' ? 0.25 : 0.5;
        return { duration: cell.duration, notes };
      });
    } else if (instrument === 'synth_pad') {
      const chordPos1 = findBestFretOnString(tuning, chordPcs[0] ?? rootPc, true);
      const chordPos2 = findBestFretOnString(tuning, chordPcs[1] ?? (rootPc + 7) % 12, false);
      const chordPos3 = findMelodyPosition(tuning, chordPcs[2] ?? chordPcs[0] ?? rootPc, 1);
      const chordNotes: TabNote[] = [
        { string: chordPos1.string, fret: chordPos1.fret, velocity: 82, letRing: true, fadeIn: true },
        { string: chordPos2.string, fret: chordPos2.fret, velocity: 78, letRing: true },
        { string: chordPos3.string, fret: chordPos3.fret, velocity: 76, letRing: true },
      ];
      // Deduplicate by string
      const seenStr = new Set<number>();
      const uniqueNotes = chordNotes.filter((n) => {
        if (seenStr.has(n.string)) return false;
        seenStr.add(n.string);
        return true;
      });
      const barQ = (timeSignature.numerator || 4) * (4 / (timeSignature.denominator || 4));
      rawBeats = [
        {
          duration: Math.abs(barQ - 3) < 0.05 ? '2' : barQ >= 4 ? '1' : '2',
          dotted: Math.abs(barQ - 3) < 0.05,
          notes: uniqueNotes,
        },
      ];
    } else if (isMetalStyle && !isSoloStyle) {
      const grid = splitBarIntoGrid(timeSignature, '8');
      let qAcc = 0;
      rawBeats = grid.map((cell, bIdx) => {
        const { root } = getSlotPc(qAcc);
        const bassPos = findBestFretOnString(tuning.slice(Math.max(0, tuning.length - 2)), root, true);
        const targetLowStr = Math.min(lowStr, Math.max(fifthStr, tuning.length - 2 + bassPos.string));
        const rootFret = bIdx % 4 === 0 || bIdx === grid.length - 1 ? bassPos.fret : 0;
        const isPowerHit = bIdx === 0 || bIdx === 3 || bIdx === 6;
        const notes: TabNote[] = isPowerHit
          ? [
              { string: targetLowStr, fret: rootFret, velocity: 116, accent: bIdx === 0 },
              {
                string: Math.max(0, targetLowStr - 1),
                fret: rootFret + (targetLowStr === lowStr && tuning[lowStr] === 38 ? 0 : 2),
                velocity: 110,
              },
            ]
          : [
              {
                string: lowStr,
                fret: bIdx % 2 === 0 ? bassPos.fret : 0,
                velocity: 92,
                palmMute: true,
              },
            ];
        qAcc += cell.duration === '16' ? 0.25 : 0.5;
        return { duration: cell.duration, notes };
      });
    } else {
      // Clean / Acoustic arpeggios or expressive melodic phrases
      const grid = splitBarIntoGrid(timeSignature, '8');
      let qAcc = 0;
      const isArp = instrument === 'acoustic_steel' || instrument === 'acoustic_nylon' || instrument === 'electric_clean';
      rawBeats = grid.map((cell, bIdx) => {
        const { root, chord } = getSlotPc(qAcc);
        const pool = isArp ? chord : barPcs;
        const pc = bIdx === 0 ? root : pool[(bIdx + mNum + seed) % pool.length] ?? root;
        const pos =
          bIdx === 0 && isArp
            ? findBestFretOnString(tuning, pc, true)
            : findMelodyPosition(tuning, pc, bIdx % Math.max(1, Math.min(3, tuning.length)));
        const isLastBeat = bIdx === grid.length - 1;
        const isMidLong = bIdx === Math.floor(grid.length / 2);
        const note: TabNote = {
          string: pos.string,
          fret: pos.fret,
          velocity: bIdx === 0 ? 102 : 84,
          letRing: isArp,
          accent: bIdx === 0,
          hammerOn: !isArp && bIdx % 4 === 1,
          vibrato: !isArp && (isLastBeat || isMidLong),
          slide: !isArp && isLastBeat && pos.fret >= 3,
        };
        qAcc += cell.duration === '16' ? 0.25 : 0.5;
        return { duration: cell.duration, notes: [note] };
      });
    }

    const mapped: TabBeat[] = rawBeats.map((b) => ({
      id: createId('b'),
      duration: (b.duration || '4') as NoteDuration,
      dotted: Boolean(b.dotted),
      isRest: !b.notes || b.notes.length === 0,
      notes: b.notes || [],
    }));
    const normalized = consolidateRestsInMeasure(
      normalizeMeasureBeatsToTimeSig(mapped, timeSignature),
      timeSignature
    );

    measuresOut.push({
      number: mNum,
      ...(ctxM?.section ? { section: ctxM.section } : mNum === 1 ? { section: 'IA Studio' } : {}),
      beats: normalized,
    });
  }

  return {
    trackName: labelByInst[instrument],
    toneDescription: `${DEFAULT_TONES[instrument]?.toneLabel || 'Studio'} (Composición local)`,
    previousTailSummary: `Compases ${startMeasure}-${endMeasure} completados en ${keySignature}.`,
    measures: measuresOut,
  };
}

export function humanizeLocalTrack(
  instrument: InstrumentType,
  measures: TabMeasure[]
): Array<{
  measureIndex: number;
  beatIndex: number;
  velocity: number;
  vibrato?: boolean;
  accent?: boolean;
  letRing?: boolean;
  palmMute?: boolean;
}> {
  const patches: Array<{
    measureIndex: number;
    beatIndex: number;
    velocity: number;
    vibrato?: boolean;
    accent?: boolean;
    letRing?: boolean;
    palmMute?: boolean;
  }> = [];

  const isArpInst = instrument === 'acoustic_steel' || instrument === 'acoustic_nylon' || instrument === 'electric_clean';
  const isHeavyInst = instrument === 'electric_metal' || instrument === 'electric_crunch';

  measures.slice(0, 12).forEach((m, mIdx) => {
    let qPos = 0;
    m.beats.forEach((b, bIdx) => {
      const qDur = beatDurationToQuarterBeats(b);
      if (!b.isRest && b.notes.length > 0) {
        const isDownbeat = qPos < 0.05;
        const isStrong = Math.abs(qPos - Math.round(qPos)) < 0.05;
        const jitter = ((mIdx * 7 + bIdx * 13) % 9) - 4;
        const baseVel = isDownbeat ? 112 : isStrong ? 96 : 82;
        const velocity = clamp(baseVel + jitter, 52, 124);

        const isLongNote = qDur >= 1.0 && instrument !== 'drums' && !isArpInst;
        const isChug = isHeavyInst && qDur <= 0.5 && !isDownbeat && b.notes.length === 1;

        patches.push({
          measureIndex: mIdx,
          beatIndex: bIdx,
          velocity,
          accent: isDownbeat || undefined,
          vibrato: isLongNote || undefined,
          letRing: isArpInst && bIdx < m.beats.length - 1 ? true : undefined,
          palmMute: isChug || undefined,
        });
      }
      qPos += qDur;
    });
  });

  return patches;
}
