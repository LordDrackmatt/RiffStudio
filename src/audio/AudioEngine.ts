import { DEFAULT_TONES } from '../data/presets';
import {
  BuiltinBankCharacter,
  DecodedZoneSample,
  SoundBankRecord,
  resolveSoundBankZone,
} from './soundBanks';
import {
  AiCustomSynthProfile,
  DspToneConfig,
  DynamicMark,
  InstrumentType,
  PlaybackHead,
  SaturationCharacter,
  TabBeat,
  TabNote,
  TabProject,
  TabTrack,
  beatDurationToQuarterBeats,
  computeEffectiveTrackGain,
  midiToFreq,
} from '../types/music';

const DYNAMIC_VELOCITY_MAP: Record<DynamicMark, number> = {
  ppp: 24,
  pp: 38,
  p: 54,
  mp: 70,
  mf: 88,
  f: 104,
  ff: 116,
  fff: 126,
  fp: 108,
  sfz: 124,
};

function finite(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clampFreq(ctx: BaseAudioContext, hz: number, fallback = 1000): number {
  const nyquistSafe = Math.max(1200, (ctx.sampleRate || 44100) * 0.44);
  return Math.max(25, Math.min(Math.min(19500, nyquistSafe), finite(hz, fallback)));
}

function getHarmonicSemitoneOffset(note: TabNote): number {
  if (note.pinchHarmonic) return 19;
  if (!note.harmonic) return 0;
  if (note.fret === 5 || note.fret === 24) return 24;
  if (note.fret === 7 || note.fret === 19) return 19;
  if (note.fret === 4 || note.fret === 9 || note.fret === 16) return 28;
  if (note.fret === 3 || note.fret === 10 || note.fret === 15) return 31;
  return 12;
}

function getSafeTone(track: TabTrack): DspToneConfig {
  const base = DEFAULT_TONES[track.instrument] || DEFAULT_TONES.electric_clean;
  const raw = track.tone || ({} as Partial<DspToneConfig>);
  return {
    ampModel: raw.ampModel || base.ampModel,
    cabinet: raw.cabinet || base.cabinet,
    gain: finite(raw.gain, base.gain),
    drive: finite(raw.drive, base.drive),
    brightness: finite(raw.brightness, base.brightness),
    bodyResonance: finite(raw.bodyResonance, base.bodyResonance),
    pickAttack: finite(raw.pickAttack, base.pickAttack),
    bass: finite(raw.bass, base.bass),
    mid: finite(raw.mid, base.mid),
    treble: finite(raw.treble, base.treble),
    reverbMix: finite(raw.reverbMix, base.reverbMix),
    delayMix: finite(raw.delayMix, base.delayMix),
    delayTimeMs: finite(raw.delayTimeMs, base.delayTimeMs),
    chorusMix: finite(raw.chorusMix, base.chorusMix),
    compression: finite(raw.compression, base.compression),
    aiRealism: finite(raw.aiRealism, base.aiRealism),
    toneLabel: raw.toneLabel || base.toneLabel,
    customSynth: raw.customSynth,
  };
}

function applyBankCharacterToTone(
  base: DspToneConfig,
  charMode?: BuiltinBankCharacter
): DspToneConfig {
  if (!charMode || charMode === 'studio_hd') return base;
  if (charMode === 'metal_boutique') {
    return {
      ...base,
      gain: Math.min(100, base.gain + 14),
      drive: Math.min(100, Math.max(base.drive, 58) + 12),
      mid: Math.max(35, base.mid - 6),
      treble: Math.min(100, base.treble + 10),
      pickAttack: Math.min(100, base.pickAttack + 16),
      compression: Math.min(100, base.compression + 18),
    };
  }
  if (charMode === 'acoustic_wood') {
    return {
      ...base,
      drive: Math.min(base.drive, 12),
      bodyResonance: Math.min(100, base.bodyResonance + 20),
      bass: Math.min(100, base.bass + 8),
      reverbMix: Math.min(100, Math.max(base.reverbMix, 28) + 8),
    };
  }
  if (charMode === 'vintage_tape') {
    return {
      ...base,
      drive: Math.min(100, Math.max(18, base.drive + 10)),
      brightness: Math.max(20, base.brightness - 14),
      treble: Math.max(25, base.treble - 10),
      mid: Math.min(100, base.mid + 12),
      chorusMix: Math.min(100, base.chorusMix + 10),
    };
  }
  // orchestral_hall
  return {
    ...base,
    drive: Math.min(base.drive, 10),
    reverbMix: Math.min(100, Math.max(48, base.reverbMix + 22)),
    chorusMix: Math.min(100, base.chorusMix + 14),
    brightness: Math.max(30, base.brightness - 8),
  };
}

interface MeasureFrame {
  measureIndex: number;
  startSec: number;
  durationSec: number;
  tempo: number;
}

interface MetronomeClickEvent {
  timeSec: number;
  measureIndex: number;
  accent: boolean;
}

interface ScheduledTrackBeat {
  timeSec: number;
  measureIndex: number;
  beatIndex: number;
  trackIndex: number;
  durationSec: number;
  maxEndSec?: number;
  velocityMultiplier?: number;
  dynamicMark?: DynamicMark | null;
  tiedDurationByString?: Record<number, number>;
  skipTiedStrings?: number[];
  prevMidiByString?: Record<number, number>;
  beat: TabBeat;
}

interface PlayheadMarker {
  timeSec: number;
  measureIndex: number;
  beatIndex: number;
  beatByTrack: Record<number, number>;
  notes: { trackIndex: number; note: TabNote }[];
}

interface CompiledTimeline {
  totalSec: number;
  measureFrames: MeasureFrame[];
  metronomeClicks: MetronomeClickEvent[];
  trackEvents: ScheduledTrackBeat[];
  markers: PlayheadMarker[];
  trackCutoffs: Record<number, number>;
  globalCutoffSec: number | null;
}

interface TrackChain {
  input: GainNode;
  preTightHp: BiquadFilterNode;
  preMidPush: BiquadFilterNode;
  preShapeLp: BiquadFilterNode;
  shaper: WaveShaperNode;
  postShapeHp: BiquadFilterNode;
  lowEq: BiquadFilterNode;
  midEq: BiquadFilterNode;
  presenceEq: BiquadFilterNode;
  highEq: BiquadFilterNode;
  cabLowpass: BiquadFilterNode;
  cabLowpass2: BiquadFilterNode;
  formantEq: BiquadFilterNode;
  trackComp: DynamicsCompressorNode;
  tremoloGain: GainNode;
  tremoloLfo: OscillatorNode;
  tremoloDepth: GainNode;
  tremoloStarted: boolean;
  panner: StereoPannerNode;
  fader: GainNode;
  reverbSend: GainNode;
  delayNode: DelayNode;
  delayToneFilter: BiquadFilterNode;
  delayFeedback: GainNode;
  delaySend: GainNode;
  chorusDelay: DelayNode;
  chorusLfo: OscillatorNode;
  chorusDepth: GainNode;
  chorusSend: GainNode;
  chorusPan: StereoPannerNode;
  chorusStarted: boolean;
  lastDrive: number;
  lastSatChar: SaturationCharacter;
  lastFaderGain: number;
  lastDelayFeedback: number;
}

interface ActiveStringVoice {
  src: AudioBufferSourceNode;
  gain: GainNode;
  startTime: number;
  fadeStart: number;
  fadeEnd: number;
  endTime: number;
  level: number;
}

class LuthierAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private masterLimiter: DynamicsCompressorNode | null = null;
  private analyser: AnalyserNode | null = null;
  private analyserData: Uint8Array<ArrayBuffer> | null = null;
  private reverbNode: ConvolverNode | null = null;
  private reverbReturn: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private stringBufferCache = new Map<string, AudioBuffer>();
  private soundBanksMap = new Map<string, SoundBankRecord>();
  private zoneBufferCache = new WeakMap<BaseAudioContext, WeakMap<DecodedZoneSample, AudioBuffer>>();
  private contextBufferCaches = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>();
  private activeStringVoices = new Map<string, ActiveStringVoice>();
  private activeSynthVoices: { gain: GainNode; nodes: AudioScheduledSourceNode[]; endTime: number }[] = [];
  private wakeLock: WakeLockSentinel | null = null;

  private isPlaying = false;
  private project: TabProject | null = null;
  private compiled: CompiledTimeline = {
    totalSec: 0,
    measureFrames: [],
    metronomeClicks: [],
    trackEvents: [],
    markers: [],
    trackCutoffs: {},
    globalCutoffSec: null,
  };

  private playStartAudioTime = 0;
  private nextTrackEventIdx = 0;
  private prewarmEventIdx = 0;
  private nextMetronomeClickIdx = 0;
  private lastEmittedMarkerKey = '';

  private schedulerTimer: number | null = null;
  private prewarmTimer: number | null = null;
  private rafId: number | null = null;
  private playSessionId = 0;
  private unlockListenersBound = false;

  private loopEnabled = false;
  private loopMeasureIndex: number | null = null;
  private metronomeEnabled = false;

  private activeHeadQueue: PlayheadMarker[] = [];
  private onHeadUpdate:
    | ((head: PlaybackHead | null, activeNotes: { trackIndex: number; note: TabNote }[]) => void)
    | null = null;
  private onPlayStateChange: ((playing: boolean) => void) | null = null;

  private trackChains = new Map<string, TrackChain>();

  constructor() {
    this.bindGestureUnlock();
  }

  public registerSoundBanks(banks: SoundBankRecord[]) {
    this.soundBanksMap.clear();
    for (const b of banks) {
      this.soundBanksMap.set(b.id, b);
    }
  }

  private getEffectiveTrackTone(track: TabTrack): DspToneConfig {
    const base = getSafeTone(track);
    const bank = track.soundBankId ? this.soundBanksMap.get(track.soundBankId) : undefined;
    if (bank?.kind === 'builtin_character') {
      return applyBankCharacterToTone(base, bank.characterMode);
    }
    return base;
  }

  private getOrCreateZoneAudioBuffer(ctx: BaseAudioContext, zone: DecodedZoneSample): AudioBuffer {
    let ctxCache = this.zoneBufferCache.get(ctx);
    if (!ctxCache) {
      ctxCache = new WeakMap<DecodedZoneSample, AudioBuffer>();
      this.zoneBufferCache.set(ctx, ctxCache);
    }
    const existing = ctxCache.get(zone);
    if (existing) return existing;
    const len = Math.max(1, zone.samples.length);
    const buf = ctx.createBuffer(1, len, Math.max(8000, zone.sampleRate || 44100));
    const dest = buf.getChannelData(0);
    for (let i = 0; i < zone.samples.length; i++) {
      const s = zone.samples[i];
      dest[i] = Number.isFinite(s) ? Math.max(-1.8, Math.min(1.8, s)) : 0;
    }
    ctxCache.set(zone, buf);
    return buf;
  }

  private scheduleAudioCleanup(
    ctx: BaseAudioContext,
    source: AudioScheduledSourceNode,
    nodes: AudioNode[],
    endTimeSec: number
  ) {
    if (ctx !== this.ctx) return;
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      for (const n of nodes) {
        try {
          n.disconnect();
        } catch {
          // Ignore already disconnected nodes
        }
      }
    };
    source.onended = cleanup;
    if (typeof window !== 'undefined') {
      const delayMs = Math.max(120, Math.min(15000, Math.round((endTimeSec - ctx.currentTime + 0.18) * 1000)));
      window.setTimeout(cleanup, delayMs);
    }
  }

  private bindGestureUnlock() {
    if (this.unlockListenersBound || typeof window === 'undefined') return;
    this.unlockListenersBound = true;
    const unlock = () => {
      if (this.ctx && this.ctx.state !== 'running') {
        void this.ctx.resume().catch(() => undefined);
        this.playSilentUnlockPulse(this.ctx);
      }
    };
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('touchstart', unlock, { passive: true });
    window.addEventListener('keydown', unlock, { passive: true });
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && this.isPlaying && this.ctx && this.ctx.state === 'suspended') {
          void this.ctx.resume().catch(() => undefined);
        }
      });
    }
  }

  private playSilentUnlockPulse(ctx: AudioContext) {
    try {
      const buf = ctx.createBuffer(1, 1, ctx.sampleRate);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.onended = () => {
        try {
          src.disconnect();
        } catch {
          // Ignore
        }
      };
      src.start(0);
    } catch {
      // Ignore unlock failures
    }
  }

  public ensureContext(): AudioContext {
    if (!this.ctx || this.ctx.state === 'closed') {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx({ latencyHint: 'playback' });
      this.ctx.onstatechange = () => {
        if (this.isPlaying && this.ctx && this.ctx.state === 'suspended') {
          void this.ctx.resume().catch(() => undefined);
        }
      };
      this.trackChains.clear();
      this.activeStringVoices.clear();
      this.setupMasterGraph(this.ctx);
    }
    if (this.ctx.state !== 'running') {
      void this.ctx.resume().catch(() => undefined);
      this.playSilentUnlockPulse(this.ctx);
    }
    return this.ctx;
  }

  private ensureContextAndResume(): { ctx: AudioContext; ready: Promise<void> } {
    const ctx = this.ensureContext();
    if (ctx.state === 'running') {
      return { ctx, ready: Promise.resolve() };
    }
    const ready = ctx
      .resume()
      .then(() => {
        this.playSilentUnlockPulse(ctx);
      })
      .catch(() => undefined);
    return { ctx, ready };
  }

  private async requestWakeLock() {
    try {
      if ('wakeLock' in navigator && !this.wakeLock) {
        this.wakeLock = await navigator.wakeLock.request('screen');
      }
    } catch {
      // Ignore unsupported environments
    }
  }

  private releaseWakeLock() {
    try {
      if (this.wakeLock) {
        void this.wakeLock.release();
        this.wakeLock = null;
      }
    } catch {
      // Ignore
    }
  }

  private setupMasterGraph(ctx: BaseAudioContext): {
    masterGain: GainNode;
    reverbNode: ConvolverNode;
    noiseBuffer: AudioBuffer;
  } {
    const masterGain = ctx.createGain();
    masterGain.gain.value = 0.7;

    const dcBlockHp = ctx.createBiquadFilter();
    dcBlockHp.type = 'highpass';
    dcBlockHp.frequency.value = 28;
    dcBlockHp.Q.value = 0.7;

    const glue = ctx.createDynamicsCompressor();
    glue.threshold.value = -11;
    glue.knee.value = 18;
    glue.ratio.value = 1.55;
    glue.attack.value = 0.028;
    glue.release.value = 0.26;

    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -1.6;
    limiter.knee.value = 5;
    limiter.ratio.value = 5;
    limiter.attack.value = 0.005;
    limiter.release.value = 0.14;

    const reverbNode = ctx.createConvolver();
    reverbNode.buffer = this.createStudioImpulse(ctx, 0.85, 3.1);

    const reverbReturn = ctx.createGain();
    reverbReturn.gain.value = 0.24;

    reverbNode.connect(reverbReturn);
    reverbReturn.connect(masterGain);
    masterGain.connect(dcBlockHp);
    dcBlockHp.connect(glue);
    glue.connect(limiter);
    limiter.connect(ctx.destination);

    const noiseBuffer = this.createNoiseBuffer(ctx);

    if (ctx === this.ctx) {
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      limiter.connect(analyser);
      this.masterGain = masterGain;
      this.masterLimiter = limiter;
      this.analyser = analyser;
      this.analyserData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
      this.reverbNode = reverbNode;
      this.reverbReturn = reverbReturn;
      this.noiseBuffer = noiseBuffer;
    }

    return { masterGain, reverbNode, noiseBuffer };
  }

  private createNoiseBuffer(ctx: BaseAudioContext): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * 1.0);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  private createStudioImpulse(ctx: BaseAudioContext, seconds: number, decay: number): AudioBuffer {
    const rate = ctx.sampleRate;
    const length = Math.floor(rate * seconds);
    const impulse = ctx.createBuffer(2, length, rate);
    const atkSamples = Math.max(1, Math.floor(rate * 0.012));
    for (let ch = 0; ch < 2; ch++) {
      const channel = impulse.getChannelData(ch);
      let lp1 = 0;
      let lp2 = 0;
      for (let i = 0; i < length; i++) {
        const progress = i / length;
        const env = Math.pow(1 - progress, decay);
        const atk = i < atkSamples ? i / atkSamples : 1;
        const raw = (Math.random() * 2 - 1) * env * atk * 0.24;
        // Progressive high-frequency air absorption so reverb tail is warm & natural, never fizzy static
        const damp = 0.58 + 0.34 * progress;
        lp1 = lp1 * damp + raw * (1 - damp);
        lp2 = lp2 * 0.45 + lp1 * 0.55;
        channel[i] = lp2;
      }
    }
    return impulse;
  }

  private createDriveCurve(
    drive: number,
    character: SaturationCharacter = 'warm_tube'
  ): Float32Array<ArrayBuffer> {
    const samples = 4096;
    const buffer = new ArrayBuffer(samples * 4);
    const curve = new Float32Array(buffer);
    const safeDrive = Math.max(0, Math.min(100, finite(drive, 20)));
    if (safeDrive <= 8 || character === 'clean') {
      for (let i = 0; i < samples; i++) {
        const x = (i * 2) / (samples - 1) - 1;
        curve[i] = Math.tanh(x * 1.05) / 1.05;
      }
      return curve;
    }
    const norm = (safeDrive - 8) / 92;
    if (character === 'fuzz_octave') {
      const k = 3.2 + norm * 14;
      const comp = 1 / Math.max(0.4, Math.tanh(1 + k * 0.32));
      for (let i = 0; i < samples; i++) {
        const x = (i * 2) / (samples - 1) - 1;
        const asym = x >= 0 ? x : x * 0.82;
        const octaveRect = Math.abs(x) * 0.18 * norm;
        const val = Math.tanh((asym + octaveRect * 0.4) * (1 + k * 0.42)) * comp * 0.78;
        curve[i] = Number.isFinite(val) ? val : x;
      }
      return curve;
    }
    if (character === 'tape_warmth') {
      const k = 1.4 + norm * 4.5;
      const normDenom = Math.max(0.01, Math.tanh(k));
      for (let i = 0; i < samples; i++) {
        const x = (i * 2) / (samples - 1) - 1;
        const val = (Math.tanh(x * k) / normDenom) * 0.88;
        curve[i] = Number.isFinite(val) ? val : x;
      }
      return curve;
    }
    const isTight = character === 'tight_metal' || safeDrive > 65;
    const k = norm * (isTight ? 11.5 : 7.5);
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / (samples - 1) - 1;
      const asym = x >= 0 ? x : x * (isTight ? 0.92 : 0.94);
      const shaped = Math.tanh(((1 + k * 0.34) * asym) / (1 + k * 0.14 * Math.abs(asym)));
      const val = shaped * (isTight ? 0.78 : 0.85);
      curve[i] = Number.isFinite(val) ? val : x;
    }
    return curve;
  }

  private buildTrackChain(
    ctx: BaseAudioContext,
    track: TabTrack,
    masterGain: GainNode,
    reverbNode: ConvolverNode,
    anySolo: boolean,
    unisonMixEnabled = false,
    forceAudible = false
  ): TrackChain {
    const tone = this.getEffectiveTrackTone(track);
    const cs = tone.customSynth;
    const isBass = track.instrument.startsWith('bass');
    const isDrums = track.instrument === 'drums';
    const driveActive = !isDrums && tone.drive > 14;
    const satChar: SaturationCharacter =
      cs?.saturationCharacter || (tone.drive > 65 ? 'tight_metal' : 'warm_tube');

    const input = ctx.createGain();
    input.gain.value = isDrums
      ? 0.85
      : driveActive
      ? 0.36 + (tone.gain / 100) * 0.44
      : 0.52 + (tone.gain / 100) * 0.32;

    const preTightHp = ctx.createBiquadFilter();
    preTightHp.type = 'highpass';
    preTightHp.frequency.value = isDrums
      ? 28
      : cs && cs.subOctaveMix > 18
      ? 45
      : isBass
      ? 36
      : tone.drive > 60
      ? 145
      : tone.drive > 30
      ? 115
      : 72;

    const preMidPush = ctx.createBiquadFilter();
    preMidPush.type = 'peaking';
    preMidPush.frequency.value = track.instrument === 'electric_metal' ? 1050 : 820;
    preMidPush.Q.value = 0.85;
    preMidPush.gain.value = driveActive ? (tone.drive / 100) * 3.4 : 0;

    const preShapeLp = ctx.createBiquadFilter();
    preShapeLp.type = 'lowpass';
    preShapeLp.frequency.value = driveActive ? 3100 : 15500;
    preShapeLp.Q.value = 0.65;

    const shaper = ctx.createWaveShaper();
    shaper.curve = this.createDriveCurve(isDrums ? 0 : tone.drive, satChar);
    shaper.oversample = driveActive ? '2x' : 'none';

    // AC-coupling filter right after WaveShaper removes asymmetric saturation DC pulses before EQ & compressor
    const postShapeHp = ctx.createBiquadFilter();
    postShapeHp.type = 'highpass';
    postShapeHp.frequency.value = isBass || isDrums || (cs && cs.subOctaveMix > 18) ? 32 : 55;
    postShapeHp.Q.value = 0.7;

    const lowEq = ctx.createBiquadFilter();
    lowEq.type = 'lowshelf';
    lowEq.frequency.value = isBass || (cs && cs.subOctaveMix > 20) ? 95 : 140;
    lowEq.gain.value = ((tone.bass - 50) / 50) * 5.0;

    const midEq = ctx.createBiquadFilter();
    midEq.type = 'peaking';
    midEq.frequency.value = track.instrument.startsWith('acoustic') ? 460 : 840;
    midEq.Q.value = 0.85;
    midEq.gain.value = ((tone.mid - 50) / 50) * 5.0;

    const presenceEq = ctx.createBiquadFilter();
    presenceEq.type = 'peaking';
    presenceEq.frequency.value = isDrums ? 3600 : isBass ? 1350 : 2500;
    presenceEq.Q.value = 0.85;
    presenceEq.gain.value = isDrums
      ? 1.0
      : driveActive
      ? 0.5 + (tone.pickAttack / 100) * 1.1
      : 0.4 + (tone.pickAttack / 100) * 1.0;

    const highEq = ctx.createBiquadFilter();
    highEq.type = 'highshelf';
    highEq.frequency.value = 4200;
    highEq.gain.value = ((tone.treble - 50) / 50) * 4.5;

    const cutoff = this.getCabinetCutoff(tone.cabinet, tone.brightness, track.instrument);
    const cabFreq = clampFreq(
      ctx,
      cs ? Math.max(cutoff, 7200 + (tone.brightness / 100) * 5200) : cutoff,
      4600
    );
    const cabLowpass = ctx.createBiquadFilter();
    cabLowpass.type = 'lowpass';
    cabLowpass.frequency.value = cabFreq;
    cabLowpass.Q.value = tone.cabinet === '4x12_vintage' && !cs ? 0.78 : 0.65;

    // 2nd-stage cabinet filter gives authentic -24dB/oct speaker rolloff to eliminate harsh distortion fizz
    const cabLowpass2 = ctx.createBiquadFilter();
    cabLowpass2.type = 'lowpass';
    cabLowpass2.frequency.value = clampFreq(ctx, driveActive && !cs ? cabFreq * 1.06 : 18000, 5000);
    cabLowpass2.Q.value = 0.55;

    // Resonator Formant Filter for original custom AI sounds
    const formantEq = ctx.createBiquadFilter();
    formantEq.type = 'peaking';
    formantEq.frequency.value = clampFreq(
      ctx,
      cs ? Math.max(120, Math.min(3500, finite(cs.formantHz, 650))) : 750,
      750
    );
    formantEq.Q.value = cs ? Math.max(0.5, Math.min(10, finite(cs.formantQ, 2.2))) : 1.0;
    formantEq.gain.value = cs ? Math.max(-10, Math.min(16, finite(cs.formantGainDb, 0))) : 0;

    const trackComp = ctx.createDynamicsCompressor();
    const compNorm = Math.max(0, Math.min(1, finite(tone.compression, 30) / 100));
    trackComp.threshold.value = -8 - compNorm * 9;
    trackComp.knee.value = 14;
    trackComp.ratio.value = 1 + compNorm * 2.2;
    trackComp.attack.value = 0.016;
    trackComp.release.value = 0.24;

    // Expressive Tremolo / Amplitude Modulation for custom AI textures (lazy-started only when active)
    const tremoloGain = ctx.createGain();
    const tremDepthNorm =
      cs && finite(cs.tremoloDepth, 0) > 2 && finite(cs.tremoloRateHz, 0) > 0.1
        ? Math.min(0.45, (finite(cs.tremoloDepth, 0) / 100) * 0.45)
        : 0;
    tremoloGain.gain.value = 1 - tremDepthNorm;
    const tremoloLfo = ctx.createOscillator();
    tremoloLfo.type = 'sine';
    tremoloLfo.frequency.value = cs ? Math.max(0.2, Math.min(12, finite(cs.tremoloRateHz, 3))) : 3;
    const tremoloDepth = ctx.createGain();
    tremoloDepth.gain.value = tremDepthNorm;
    tremoloLfo.connect(tremoloDepth);
    tremoloDepth.connect(tremoloGain.gain);
    let tremoloStarted = false;
    if (tremDepthNorm > 0) {
      tremoloLfo.start();
      tremoloStarted = true;
    }

    const safePan = Math.max(-1, Math.min(1, finite(track.pan, 0) / 100));
    const panner = ctx.createStereoPanner();
    panner.pan.value = safePan;

    const fader = ctx.createGain();
    const isAudible = forceAudible || (!track.muted && (!anySolo || track.solo));
    const safeEffGain = finite(computeEffectiveTrackGain(track, unisonMixEnabled), 0.7);
    const initFaderGain = isAudible ? Math.max(0, Math.min(2.2, safeEffGain)) : 0;
    fader.gain.value = initFaderGain;

    // Expressive Reverb Send
    const reverbSend = ctx.createGain();
    reverbSend.gain.value = Math.max(0, Math.min(0.55, (finite(tone.reverbMix, 15) / 100) * 0.42));

    // Analog-tape filtered Echo / Delay loop
    const delayNode = ctx.createDelay(1.2);
    delayNode.delayTime.value = Math.max(0.05, Math.min(0.9, finite(tone.delayTimeMs, 320) / 1000));
    const delayToneFilter = ctx.createBiquadFilter();
    delayToneFilter.type = 'lowpass';
    delayToneFilter.frequency.value = clampFreq(ctx, 2100, 2100);
    const delayFeedback = ctx.createGain();
    const safeDelayMix = Math.max(0, Math.min(100, finite(tone.delayMix, 0)));
    const initDelayFeedback = safeDelayMix > 2 ? Math.min(0.45, 0.14 + (safeDelayMix / 100) * 0.28) : 0;
    delayFeedback.gain.value = initDelayFeedback;
    const delaySend = ctx.createGain();
    delaySend.gain.value = safeDelayMix > 2 ? (safeDelayMix / 100) * 0.3 : 0;

    // True Stereo Modulated Chorus post-fader into wider stereo field (avoids mono comb cancellation)
    const chorusDelay = ctx.createDelay(0.1);
    chorusDelay.delayTime.value = 0.019;
    const chorusLfo = ctx.createOscillator();
    chorusLfo.type = 'sine';
    chorusLfo.frequency.value = 0.52;
    const chorusDepth = ctx.createGain();
    chorusDepth.gain.value = 0.0024;
    const chorusSend = ctx.createGain();
    const chorusActive = !isDrums && tone.chorusMix > 4;
    chorusSend.gain.value = chorusActive ? (tone.chorusMix / 100) * 0.22 : 0;
    const chorusPan = ctx.createStereoPanner();
    chorusPan.pan.value = safePan >= 0 ? -0.45 : 0.45;
    chorusLfo.connect(chorusDepth);
    chorusDepth.connect(chorusDelay.delayTime);
    let chorusStarted = false;
    if (chorusActive) {
      chorusLfo.start();
      chorusStarted = true;
    }

    // Permanent, leak-free audio graph
    input.connect(preTightHp);
    preTightHp.connect(preMidPush);
    preMidPush.connect(preShapeLp);
    preShapeLp.connect(shaper);
    shaper.connect(postShapeHp);
    postShapeHp.connect(lowEq);
    lowEq.connect(midEq);
    midEq.connect(presenceEq);
    presenceEq.connect(highEq);
    highEq.connect(cabLowpass);
    cabLowpass.connect(cabLowpass2);
    cabLowpass2.connect(formantEq);
    formantEq.connect(trackComp);
    trackComp.connect(tremoloGain);
    tremoloGain.connect(panner);
    panner.connect(fader);

    fader.connect(masterGain);
    fader.connect(reverbSend);
    reverbSend.connect(reverbNode);

    // Stereo-spread chorus shimmer post-fader -> masterGain
    fader.connect(chorusSend);
    chorusSend.connect(chorusDelay);
    chorusDelay.connect(chorusPan);
    chorusPan.connect(masterGain);

    fader.connect(delaySend);
    delaySend.connect(delayNode);
    delayNode.connect(delayToneFilter);
    delayToneFilter.connect(delayFeedback);
    delayFeedback.connect(delayNode);
    delayToneFilter.connect(masterGain);

    return {
      input,
      preTightHp,
      preMidPush,
      preShapeLp,
      shaper,
      postShapeHp,
      lowEq,
      midEq,
      presenceEq,
      highEq,
      cabLowpass,
      cabLowpass2,
      formantEq,
      trackComp,
      tremoloGain,
      tremoloLfo,
      tremoloDepth,
      tremoloStarted,
      panner,
      fader,
      reverbSend,
      delayNode,
      delayToneFilter,
      delayFeedback,
      delaySend,
      chorusDelay,
      chorusLfo,
      chorusDepth,
      chorusSend,
      chorusPan,
      chorusStarted,
      lastDrive: isDrums ? 0 : tone.drive,
      lastSatChar: satChar,
      lastFaderGain: initFaderGain,
      lastDelayFeedback: initDelayFeedback,
    };
  }

  private getCabinetCutoff(
    cabinet: DspToneConfig['cabinet'],
    brightness: number,
    instrument: InstrumentType
  ): number {
    if (instrument === 'drums') return 15500;
    const brightOffset = (brightness / 100) * 1650;
    switch (cabinet) {
      case '4x12_vintage':
        return 2950 + brightOffset * 0.55;
      case '1x12_open':
        return 3750 + brightOffset * 0.65;
      case '2x12_jazz':
        return 4200 + brightOffset * 0.7;
      case 'acoustic_dreadnought':
        return 8800 + brightOffset * 1.1;
      case 'bass_8x10':
        return 2200 + brightOffset * 0.55;
      default:
        return 9800 + brightOffset;
    }
  }

  public syncTrackMixers(project: TabProject) {
    this.project = project;
    if (!this.ctx || !this.masterGain || !this.reverbNode) return;

    const activeIds = new Set(project.tracks.map((t) => t.id));
    for (const [id, stale] of this.trackChains.entries()) {
      if (!activeIds.has(id)) {
        try {
          stale.fader.disconnect();
          stale.delayFeedback.disconnect();
          stale.delayNode.disconnect();
          if (stale.chorusStarted) stale.chorusLfo.stop();
          stale.chorusLfo.disconnect();
          if (stale.tremoloStarted) stale.tremoloLfo.stop();
          stale.tremoloLfo.disconnect();
        } catch {
          // Ignore cleanup errors
        }
        this.trackChains.delete(id);
      }
    }

    const anySolo = project.tracks.some((t) => t.solo);
    const unisonEnabled = Boolean(project.unisonMixEnabled);
    for (let tIdx = 0; tIdx < project.tracks.length; tIdx++) {
      const track = project.tracks[tIdx];
      this.syncSingleTrackChain(track, anySolo, unisonEnabled, false, tIdx);
    }
  }

  private syncSingleTrackChain(
    track: TabTrack,
    anySolo: boolean,
    unisonEnabled: boolean,
    forceAudible = false,
    tIdx = -1
  ): TrackChain | null {
    if (!this.ctx || !this.masterGain || !this.reverbNode) return null;
    const tone = this.getEffectiveTrackTone(track);
    const cs = tone.customSynth;
    const safePan = Math.max(-1, Math.min(1, finite(track.pan, 0) / 100));
    const isDrums = track.instrument === 'drums';
    const driveActive = !isDrums && tone.drive > 14;
    const satChar: SaturationCharacter =
      cs?.saturationCharacter || (tone.drive > 65 ? 'tight_metal' : 'warm_tube');

    let chain = this.trackChains.get(track.id);
    if (!chain) {
      chain = this.buildTrackChain(
        this.ctx,
        track,
        this.masterGain,
        this.reverbNode,
        anySolo,
        unisonEnabled,
        forceAudible
      );
      this.trackChains.set(track.id, chain);
      return chain;
    }

    const now = this.ctx.currentTime;
    const isBass = track.instrument.startsWith('bass');
    chain.input.gain.setTargetAtTime(
      isDrums ? 0.85 : driveActive ? 0.36 + (tone.gain / 100) * 0.44 : 0.52 + (tone.gain / 100) * 0.32,
      now,
      0.02
    );
    chain.preTightHp.frequency.setTargetAtTime(
      isDrums
        ? 28
        : cs && cs.subOctaveMix > 18
        ? 45
        : isBass
        ? 36
        : tone.drive > 60
        ? 145
        : tone.drive > 30
        ? 115
        : 72,
      now,
      0.02
    );
    chain.preMidPush.frequency.setTargetAtTime(track.instrument === 'electric_metal' ? 1050 : 820, now, 0.02);
    chain.preMidPush.gain.setTargetAtTime(driveActive ? (tone.drive / 100) * 3.4 : 0, now, 0.02);
    chain.preShapeLp.frequency.setTargetAtTime(driveActive ? 3100 : 15500, now, 0.02);

    const nextDrive = isDrums ? 0 : tone.drive;
    if (Math.abs(chain.lastDrive - nextDrive) >= 0.5 || chain.lastSatChar !== satChar) {
      chain.shaper.curve = this.createDriveCurve(nextDrive, satChar);
      chain.shaper.oversample = driveActive ? '2x' : 'none';
      chain.lastDrive = nextDrive;
      chain.lastSatChar = satChar;
    }

    chain.postShapeHp.frequency.setTargetAtTime(
      isBass || isDrums || (cs && cs.subOctaveMix > 18) ? 32 : 55,
      now,
      0.02
    );
    chain.lowEq.frequency.setTargetAtTime(isBass || (cs && cs.subOctaveMix > 20) ? 95 : 140, now, 0.02);
    chain.lowEq.gain.setTargetAtTime(((tone.bass - 50) / 50) * 5.0, now, 0.02);
    chain.midEq.frequency.setTargetAtTime(track.instrument.startsWith('acoustic') ? 460 : 840, now, 0.02);
    chain.midEq.gain.setTargetAtTime(((tone.mid - 50) / 50) * 5.0, now, 0.02);
    chain.presenceEq.frequency.setTargetAtTime(isDrums ? 3600 : isBass ? 1350 : 2500, now, 0.02);
    chain.presenceEq.gain.setTargetAtTime(
      isDrums ? 1.0 : driveActive ? 0.5 + (tone.pickAttack / 100) * 1.1 : 0.4 + (tone.pickAttack / 100) * 1.0,
      now,
      0.02
    );
    chain.highEq.gain.setTargetAtTime(((tone.treble - 50) / 50) * 4.5, now, 0.02);

    const cutoff = this.getCabinetCutoff(tone.cabinet, tone.brightness, track.instrument);
    const cabFreq = clampFreq(
      this.ctx,
      cs ? Math.max(cutoff, 7200 + (tone.brightness / 100) * 5200) : cutoff,
      4600
    );
    chain.cabLowpass.frequency.setTargetAtTime(cabFreq, now, 0.02);
    chain.cabLowpass2.frequency.setTargetAtTime(
      clampFreq(this.ctx, driveActive && !cs ? cabFreq * 1.06 : 18000, 5000),
      now,
      0.02
    );

    chain.formantEq.frequency.setTargetAtTime(
      clampFreq(this.ctx, cs ? Math.max(120, Math.min(3500, finite(cs.formantHz, 650))) : 750, 750),
      now,
      0.02
    );
    chain.formantEq.Q.setTargetAtTime(
      cs ? Math.max(0.5, Math.min(10, finite(cs.formantQ, 2.2))) : 1.0,
      now,
      0.02
    );
    chain.formantEq.gain.setTargetAtTime(
      cs ? Math.max(-10, Math.min(16, finite(cs.formantGainDb, 0))) : 0,
      now,
      0.02
    );

    const compNorm = Math.max(0, Math.min(1, finite(tone.compression, 30) / 100));
    chain.trackComp.threshold.setTargetAtTime(-8 - compNorm * 9, now, 0.02);
    chain.trackComp.ratio.setTargetAtTime(1 + compNorm * 2.2, now, 0.02);

    const tremDepthNorm =
      cs && finite(cs.tremoloDepth, 0) > 2 && finite(cs.tremoloRateHz, 0) > 0.1
        ? Math.min(0.45, (finite(cs.tremoloDepth, 0) / 100) * 0.45)
        : 0;
    chain.tremoloGain.gain.setTargetAtTime(1 - tremDepthNorm, now, 0.02);
    chain.tremoloDepth.gain.setTargetAtTime(tremDepthNorm, now, 0.02);
    if (tremDepthNorm > 0 && !chain.tremoloStarted) {
      try {
        chain.tremoloLfo.start();
        chain.tremoloStarted = true;
      } catch {
        // Ignore already started
      }
    }
    if (cs) {
      chain.tremoloLfo.frequency.setTargetAtTime(
        Math.max(0.2, Math.min(12, finite(cs.tremoloRateHz, 3))),
        now,
        0.02
      );
    }

    chain.panner.pan.setTargetAtTime(safePan, now, 0.02);
    chain.chorusPan.pan.setTargetAtTime(safePan >= 0 ? -0.45 : 0.45, now, 0.02);
    const isAudible = forceAudible || (!track.muted && (!anySolo || track.solo));
    const effGain = isAudible
      ? Math.max(0, Math.min(2.2, finite(computeEffectiveTrackGain(track, unisonEnabled), 0.7)))
      : 0;

    if (Math.abs(chain.lastFaderGain - effGain) > 0.004 || this.isPlaying) {
      chain.fader.gain.cancelScheduledValues(now);
      chain.fader.gain.setTargetAtTime(effGain, now, 0.02);
      chain.lastFaderGain = effGain;
    }

    chain.reverbSend.gain.setTargetAtTime(
      Math.max(0, Math.min(0.55, (finite(tone.reverbMix, 15) / 100) * 0.42)),
      now,
      0.02
    );
    const safeDelayMix = Math.max(0, Math.min(100, finite(tone.delayMix, 0)));
    const nextDelayFb = safeDelayMix > 2 ? Math.min(0.45, 0.14 + (safeDelayMix / 100) * 0.28) : 0;
    if (Math.abs(chain.lastDelayFeedback - nextDelayFb) > 0.004) {
      chain.delayFeedback.gain.cancelScheduledValues(now);
      chain.delayFeedback.gain.setTargetAtTime(nextDelayFb, now, 0.02);
      chain.lastDelayFeedback = nextDelayFb;
    }
    chain.delaySend.gain.setTargetAtTime(
      safeDelayMix > 2 ? (safeDelayMix / 100) * 0.3 : 0,
      now,
      0.02
    );
    chain.delayNode.delayTime.setTargetAtTime(
      Math.max(0.05, Math.min(0.9, finite(tone.delayTimeMs, 320) / 1000)),
      now,
      0.02
    );
    const chorusActive = !isDrums && tone.chorusMix > 4;
    if (chorusActive && !chain.chorusStarted) {
      try {
        chain.chorusLfo.start();
        chain.chorusStarted = true;
      } catch {
        // Ignore already started
      }
    }
    chain.chorusSend.gain.setTargetAtTime(
      chorusActive ? (finite(tone.chorusMix, 0) / 100) * 0.22 : 0,
      now,
      0.02
    );
    if (this.isPlaying && tIdx >= 0) {
      const cutoffSec = this.compiled.trackCutoffs[tIdx];
      if (cutoffSec !== undefined) {
        this.applyCutoffRampToChain(
          chain,
          effGain,
          this.playStartAudioTime + cutoffSec,
          now
        );
      }
    }
    return chain;
  }

  private applyCutoffRampToChain(
    chain: TrackChain,
    activeGain: number,
    cutoffAudioTime: number,
    nowTime: number
  ) {
    chain.fader.gain.cancelScheduledValues(nowTime);
    chain.delayFeedback.gain.cancelScheduledValues(nowTime);
    if (nowTime >= cutoffAudioTime) {
      chain.fader.gain.setValueAtTime(0, nowTime);
      chain.delayFeedback.gain.setValueAtTime(0, nowTime);
      return;
    }
    const rampStart = Math.max(nowTime + 0.002, cutoffAudioTime - 0.018);
    chain.fader.gain.setValueAtTime(activeGain, rampStart);
    chain.fader.gain.linearRampToValueAtTime(0.0001, cutoffAudioTime);
    chain.fader.gain.setValueAtTime(0, cutoffAudioTime + 0.002);
    chain.delayFeedback.gain.setValueAtTime(0, Math.max(nowTime, cutoffAudioTime - 0.01));
  }

  public setCallbacks(
    onHeadUpdate: (
      head: PlaybackHead | null,
      activeNotes: { trackIndex: number; note: TabNote }[]
    ) => void,
    onPlayStateChange: (playing: boolean) => void
  ) {
    this.onHeadUpdate = onHeadUpdate;
    this.onPlayStateChange = onPlayStateChange;
  }

  public setLoop(enabled: boolean, measureIndex: number | null = null) {
    this.loopEnabled = enabled;
    this.loopMeasureIndex = measureIndex;
  }

  public setMetronome(enabled: boolean) {
    this.metronomeEnabled = enabled;
    if (enabled && this.isPlaying && this.ctx && this.compiled.metronomeClicks.length > 0) {
      const songSec = Math.max(0, this.ctx.currentTime - this.playStartAudioTime);
      const idx = this.compiled.metronomeClicks.findIndex((mc) => mc.timeSec >= songSec - 0.005);
      this.nextMetronomeClickIdx = idx >= 0 ? idx : this.compiled.metronomeClicks.length;
    }
  }

  public isMetronomeEnabled(): boolean {
    return this.metronomeEnabled;
  }

  public getPeakLevel(): number {
    if (!this.analyser || !this.analyserData) return 0;
    this.analyser.getByteTimeDomainData(this.analyserData);
    let max = 0;
    for (let i = 0; i < this.analyserData.length; i++) {
      const v = Math.abs(this.analyserData[i] - 128) / 128;
      if (v > max) max = v;
    }
    return Math.min(1, max * 1.45);
  }

  public auditionNote(
    track: TabTrack,
    stringIndex: number,
    fret: number,
    noteOverrides?: Partial<TabNote>
  ) {
    const { ctx, ready } = this.ensureContextAndResume();
    const fire = () => {
      if (this.project) {
        this.syncTrackMixers(this.project);
      }
      const anySolo = Boolean(this.project?.tracks.some((t) => t.solo));
      const unisonEnabled = Boolean(this.project?.unisonMixEnabled);
      const chain = this.syncSingleTrackChain(track, anySolo, unisonEnabled, true);
      if (!chain || !this.noiseBuffer) return;

      const note: TabNote = {
        string: stringIndex,
        fret,
        velocity: 102,
        ...noteOverrides,
      };

      this.triggerNoteOnGraph(
        ctx,
        chain.input,
        this.noiseBuffer,
        track,
        note,
        ctx.currentTime + 0.008,
        0.95,
        true
      );
    };

    if (ctx.state === 'running') {
      fire();
    } else {
      void ready.then(fire);
    }
  }

  public auditionBeat(track: TabTrack, beat: TabBeat) {
    if (beat.isRest || beat.notes.length === 0) return;
    const { ctx, ready } = this.ensureContextAndResume();
    const fire = () => {
      if (this.project) {
        this.syncTrackMixers(this.project);
      }
      const anySolo = Boolean(this.project?.tracks.some((t) => t.solo));
      const unisonEnabled = Boolean(this.project?.unisonMixEnabled);
      const chain = this.syncSingleTrackChain(track, anySolo, unisonEnabled, true);
      if (!chain || !this.noiseBuffer) return;

      const sortedNotes = [...beat.notes].sort((a, b) =>
        beat.brush === 'up' ? a.string - b.string : b.string - a.string
      );
      const stagger = beat.brush ? 0.024 : 0.003;
      const baseTime = ctx.currentTime + 0.008;
      sortedNotes.forEach((n, idx) => {
        this.triggerNoteOnGraph(
          ctx,
          chain.input,
          this.noiseBuffer!,
          track,
          n,
          baseTime + idx * stagger,
          0.95,
          true
        );
      });
    };

    if (ctx.state === 'running') {
      fire();
    } else {
      void ready.then(fire);
    }
  }

  public auditionTonePreview(track: TabTrack) {
    const { ctx, ready } = this.ensureContextAndResume();
    const fire = () => {
      if (this.project) {
        this.syncTrackMixers(this.project);
      }
      const anySolo = Boolean(this.project?.tracks.some((t) => t.solo));
      const unisonEnabled = Boolean(this.project?.unisonMixEnabled);
      const chain = this.syncSingleTrackChain(track, anySolo, unisonEnabled, true);
      if (!chain || !this.noiseBuffer) return;

      const t0 = ctx.currentTime + 0.02;
      const tone = this.getEffectiveTrackTone(track);
      const cs = tone.customSynth;
      if (track.instrument === 'drums') {
        [
          { offset: 0, note: { string: 5, fret: 36, accent: true } },
          { offset: 0, note: { string: 0, fret: 49, accent: true } },
          { offset: 0.22, note: { string: 1, fret: 42 } },
          { offset: 0.44, note: { string: 3, fret: 38, accent: true } },
          { offset: 0.66, note: { string: 5, fret: 36 } },
        ].forEach((ev) => {
          this.triggerNoteOnGraph(ctx, chain!.input, this.noiseBuffer!, track, ev.note, t0 + ev.offset, 0.35, true);
        });
        return;
      }

      if (cs) {
        const isHeavy =
          tone.drive >= 55 || cs.saturationCharacter === 'tight_metal' || cs.saturationCharacter === 'fuzz_octave';
        const isAmbient =
          cs.synthEngine === 'fm_bell_pad' ||
          cs.synthEngine === 'bowed_string' ||
          cs.attackMs >= 30 ||
          tone.reverbMix >= 55;
        if (isHeavy && !isAmbient) {
          const lowStr = Math.max(0, track.strings - 1);
          const fifthStr = Math.max(0, track.strings - 2);
          [
            { offset: 0, note: { string: lowStr, fret: 0, palmMute: true, accent: true }, dur: 0.22 },
            { offset: 0.16, note: { string: lowStr, fret: 0, palmMute: true }, dur: 0.22 },
            { offset: 0.32, note: { string: lowStr, fret: 3, accent: true }, dur: 0.42 },
            { offset: 0.32, note: { string: fifthStr, fret: 5, accent: true }, dur: 0.42 },
            { offset: 0.68, note: { string: lowStr, fret: 0, accent: true }, dur: 1.35 },
            { offset: 0.68, note: { string: fifthStr, fret: 2, accent: true }, dur: 1.35 },
          ].forEach((ev) => {
            this.triggerNoteOnGraph(ctx, chain!.input, this.noiseBuffer!, track, ev.note, t0 + ev.offset, ev.dur, false);
          });
          return;
        }
        [
          { offset: 0, note: { string: Math.min(5, track.strings - 1), fret: 0, letRing: true, accent: true } },
          { offset: 0.22, note: { string: Math.min(3, track.strings - 1), fret: 2, letRing: true } },
          { offset: 0.44, note: { string: Math.min(2, track.strings - 1), fret: 0, letRing: true } },
          { offset: 0.66, note: { string: Math.min(1, track.strings - 1), fret: 1, letRing: true } },
          { offset: 0.88, note: { string: 0, fret: 0, letRing: true, vibrato: true } },
        ].forEach((ev) => {
          this.triggerNoteOnGraph(ctx, chain!.input, this.noiseBuffer!, track, ev.note, t0 + ev.offset, 1.35, true);
        });
        return;
      }

      if (track.instrument.startsWith('bass')) {
        [
          { offset: 0, note: { string: Math.min(3, track.strings - 1), fret: 0, accent: true }, dur: 0.45 },
          { offset: 0.28, note: { string: Math.min(3, track.strings - 1), fret: 3 }, dur: 0.35 },
          { offset: 0.56, note: { string: Math.min(2, track.strings - 1), fret: 2 }, dur: 0.45 },
          { offset: 0.84, note: { string: Math.min(3, track.strings - 1), fret: 0 }, dur: 0.9 },
        ].forEach((ev) => {
          this.triggerNoteOnGraph(ctx, chain!.input, this.noiseBuffer!, track, ev.note, t0 + ev.offset, ev.dur, true);
        });
        return;
      }

      if (track.instrument === 'electric_metal' || track.instrument === 'electric_crunch') {
        const lowStr = Math.max(0, track.strings - 1);
        const fifthStr = Math.max(0, track.strings - 2);
        [
          { offset: 0, note: { string: lowStr, fret: 0, palmMute: true, accent: true }, dur: 0.22 },
          { offset: 0.16, note: { string: lowStr, fret: 0, palmMute: true }, dur: 0.22 },
          { offset: 0.32, note: { string: lowStr, fret: 3, accent: true }, dur: 0.35 },
          { offset: 0.32, note: { string: fifthStr, fret: 5, accent: true }, dur: 0.35 },
          { offset: 0.65, note: { string: lowStr, fret: 0, accent: true }, dur: 1.2 },
          { offset: 0.65, note: { string: fifthStr, fret: 2, accent: true }, dur: 1.2 },
        ].forEach((ev) => {
          this.triggerNoteOnGraph(ctx, chain!.input, this.noiseBuffer!, track, ev.note, t0 + ev.offset, ev.dur, false);
        });
        return;
      }

      // Expressive atmospheric minor arpeggio preview (ideal for acoustic / clean / pad)
      [
        { offset: 0, note: { string: Math.min(5, track.strings - 1), fret: 0, letRing: true, accent: true } },
        { offset: 0.2, note: { string: Math.min(3, track.strings - 1), fret: 2, letRing: true } },
        { offset: 0.4, note: { string: Math.min(2, track.strings - 1), fret: 0, letRing: true } },
        { offset: 0.6, note: { string: Math.min(1, track.strings - 1), fret: 1, letRing: true } },
        { offset: 0.8, note: { string: 0, fret: 0, letRing: true, vibrato: true } },
      ].forEach((ev) => {
        this.triggerNoteOnGraph(ctx, chain!.input, this.noiseBuffer!, track, ev.note, t0 + ev.offset, 0.9, true);
      });
    };

    if (ctx.state === 'running') {
      fire();
    } else {
      void ready.then(fire);
    }
  }

  public compileTimeline(project: TabProject, expandRepeats = true): CompiledTimeline {
    const numMeasures = project.tracks.reduce((max, t) => Math.max(max, t.measures.length), 0);
    if (numMeasures === 0) {
      return {
        totalSec: 0,
        measureFrames: [],
        metronomeClicks: [],
        trackEvents: [],
        markers: [],
        trackCutoffs: {},
        globalCutoffSec: null,
      };
    }

    const sequence: number[] = [];
    if (expandRepeats) {
      let repeatAnchor = 0;
      const doneCounts = new Map<number, number>();
      let i = 0;
      let safety = 0;
      while (i < numMeasures && safety < 512) {
        safety++;
        const m0 = project.tracks[0]?.measures[i];
        if (m0?.repeatStart) repeatAnchor = i;
        sequence.push(i);
        const repTarget = m0?.repeatEnd && m0.repeatEnd > 1 ? Math.min(8, m0.repeatEnd) : 0;
        if (repTarget > 1) {
          const seen = (doneCounts.get(i) || 0) + 1;
          doneCounts.set(i, seen);
          if (seen < repTarget) {
            i = repeatAnchor;
            continue;
          }
        }
        i++;
      }
    } else {
      for (let i = 0; i < numMeasures; i++) sequence.push(i);
    }

    const measureFrames: MeasureFrame[] = [];
    const metronomeClicks: MetronomeClickEvent[] = [];
    const trackEvents: ScheduledTrackBeat[] = [];
    const markerMap = new Map<string, PlayheadMarker>();
    let cursorSec = 0;
    let baseReferenceTempo = project.bpm && project.bpm > 0 ? project.bpm : 120;
    let dynamicTempo = baseReferenceTempo;
    const tempoRampState: {
      active: { targetBpm: number; stepPerBeat: number; remainingBeats: number } | null;
    } = { active: null };
    const trackDynVelocity = project.tracks.map(() => 88);
    const trackDynRamp: Array<{ targetVel: number; stepPerBeat: number; remainingBeats: number } | null> =
      project.tracks.map(() => null);
    const cutoffByTrack = new Map<number, number>();
    let globalCutoffSec: number | null = null;

    for (const mIdx of sequence) {
      const refMeasure = project.tracks[0]?.measures[mIdx];
      let barTempoOverride: number | undefined =
        refMeasure?.tempo && refMeasure.tempo > 0 ? refMeasure.tempo : undefined;
      if (!barTempoOverride) {
        for (const t of project.tracks) {
          const mt = t.measures[mIdx]?.tempo;
          if (mt && mt > 0) {
            barTempoOverride = mt;
            break;
          }
        }
      }
      if (barTempoOverride) {
        baseReferenceTempo = barTempoOverride;
        dynamicTempo = barTempoOverride;
        tempoRampState.active = null;
      }
      const measureStartTempo = dynamicTempo;
      const ts = refMeasure?.timeSignature || project.timeSignature;
      const expectedQuarterLen = ts.numerator * (4 / ts.denominator);

      // Build unified song-wide tempo map for this measure from whichever track contains tempo markings (preferring track 0)
      const tempoDriverTrack =
        project.tracks.find((t) => t.measures[mIdx]?.beats.some((b) => b.tempoMarking)) ||
        project.tracks[0];
      const driverMeasure = tempoDriverTrack?.measures[mIdx];
      const tempoCurve: Array<{ qStart: number; qEnd: number; tempo: number; fermataMult: number }> = [];
      if (driverMeasure && driverMeasure.beats.length > 0) {
        let qCur = 0;
        let localTempo = measureStartTempo;
        let localRamp: { targetBpm: number; stepPerBeat: number; remainingBeats: number } | null =
          tempoRampState.active ? { ...tempoRampState.active } : null;

        driverMeasure.beats.forEach((beat) => {
          if (beat.tempoMarking === 'accelerando' || beat.tempoMarking === 'ritardando') {
            const span = Math.max(1, Math.min(64, Math.round(beat.tempoChangeBeats || 4)));
            const defaultTarget =
              beat.tempoMarking === 'accelerando'
                ? Math.min(300, Math.round(localTempo * 1.35))
                : Math.max(30, Math.round(localTempo * 0.72));
            const targetBpm = Math.max(
              30,
              Math.min(300, Math.round(beat.tempoTargetBpm || defaultTarget))
            );
            if (span <= 1) {
              localTempo = targetBpm;
              localRamp = null;
            } else {
              localRamp = {
                targetBpm,
                stepPerBeat: (targetBpm - localTempo) / (span - 1),
                remainingBeats: span - 1,
              };
            }
          } else if (beat.tempoMarking === 'a_tempo') {
            localRamp = null;
            localTempo = baseReferenceTempo;
          } else if (localRamp && localRamp.remainingBeats > 0) {
            localTempo = Math.max(30, Math.min(300, localTempo + localRamp.stepPerBeat));
            localRamp.remainingBeats--;
            if (localRamp.remainingBeats <= 0) {
              localTempo = localRamp.targetBpm;
              localRamp = null;
            }
          }

          const qDur = beatDurationToQuarterBeats(beat);
          const fermataMult = beat.tempoMarking === 'fermata' ? 1.75 : 1.0;
          tempoCurve.push({ qStart: qCur, qEnd: qCur + qDur, tempo: localTempo, fermataMult });
          qCur += qDur;
        });

        dynamicTempo = localTempo;
        tempoRampState.active = localRamp;
      }

      const tempoAtQuarter = (qPos: number): { tempo: number; fermataMult: number } => {
        for (const seg of tempoCurve) {
          if (qPos >= seg.qStart - 0.001 && qPos < seg.qEnd - 0.001) {
            return { tempo: seg.tempo, fermataMult: seg.fermataMult };
          }
        }
        return {
          tempo: tempoCurve[tempoCurve.length - 1]?.tempo ?? measureStartTempo,
          fermataMult: 1.0,
        };
      };

      let maxTrackSec = 0;
      const trackBeatWindows: { trackIndex: number; beatIndex: number; startSec: number; durSec: number; velMult: number }[][] =
        project.tracks.map((track, trackIndex) => {
          const measure = track.measures[mIdx];
          if (!measure) return [];
          const list: { trackIndex: number; beatIndex: number; startSec: number; durSec: number; velMult: number }[] = [];
          let localSec = 0;
          let qCursor = 0;

          measure.beats.forEach((beat, beatIndex) => {
            if (beat.dynamicMark) {
              trackDynVelocity[trackIndex] = DYNAMIC_VELOCITY_MAP[beat.dynamicMark] ?? 88;
              trackDynRamp[trackIndex] = null;
            }
            if (beat.dynamicChange === 'crescendo' || beat.dynamicChange === 'diminuendo') {
              const span = Math.max(1, Math.min(64, Math.round(beat.dynamicChangeBeats || 4)));
              const curVel = trackDynVelocity[trackIndex];
              const fallbackTarget =
                beat.dynamicChange === 'crescendo'
                  ? Math.min(127, Math.max(curVel + 28, 118))
                  : Math.max(20, Math.min(curVel - 28, 36));
              const explicitTarget =
                beat.dynamicTargetVelocity ??
                (beat.dynamicTargetMark ? DYNAMIC_VELOCITY_MAP[beat.dynamicTargetMark] : undefined);
              const targetVel = Math.max(
                20,
                Math.min(127, Math.round(explicitTarget ?? fallbackTarget))
              );
              if (span <= 1) {
                trackDynVelocity[trackIndex] = targetVel;
                trackDynRamp[trackIndex] = null;
              } else {
                trackDynRamp[trackIndex] = {
                  targetVel,
                  stepPerBeat: (targetVel - curVel) / (span - 1),
                  remainingBeats: span - 1,
                };
              }
            } else {
              const ramp = trackDynRamp[trackIndex];
              if (ramp && ramp.remainingBeats > 0) {
                trackDynVelocity[trackIndex] = Math.max(
                  20,
                  Math.min(127, trackDynVelocity[trackIndex] + ramp.stepPerBeat)
                );
                ramp.remainingBeats--;
                if (ramp.remainingBeats <= 0) {
                  trackDynVelocity[trackIndex] = ramp.targetVel;
                  trackDynRamp[trackIndex] = null;
                }
              }
            }

            const qDur = beatDurationToQuarterBeats(beat);
            const seg = tempoAtQuarter(qCursor);
            const fermataMult =
              beat.tempoMarking === 'fermata' ? 1.75 : seg.fermataMult;
            const durSec = (60 / Math.max(30, seg.tempo)) * qDur * fermataMult;

            list.push({
              trackIndex,
              beatIndex,
              startSec: cursorSec + localSec,
              durSec,
              velMult: trackDynVelocity[trackIndex] / 92,
            });
            localSec += durSec;
            qCursor += qDur;
          });

          if (localSec > maxTrackSec) maxTrackSec = localSec;
          return list;
        });

      const minExpectedSec = (60 / Math.max(30, measureStartTempo)) * expectedQuarterLen;
      const barSec = maxTrackSec > 0 ? Math.max(minExpectedSec, maxTrackSec) : minExpectedSec;

      measureFrames.push({
        measureIndex: mIdx,
        startSec: cursorSec,
        durationSec: barSec,
        tempo: measureStartTempo,
      });

      // Emit exact metronome clicks aligned to the piece-wise tempoCurve + fermata segments
      const beatUnitQ = 4 / Math.max(1, ts.denominator);
      const timeAtQuarter = (targetQ: number): number => {
        if (tempoCurve.length === 0) {
          return cursorSec + (60 / Math.max(30, measureStartTempo)) * targetQ;
        }
        let sec = cursorSec;
        for (const seg of tempoCurve) {
          if (targetQ <= seg.qStart) break;
          const overlapQ = Math.min(targetQ, seg.qEnd) - seg.qStart;
          if (overlapQ > 0) {
            sec += (60 / Math.max(30, seg.tempo)) * overlapQ * seg.fermataMult;
          }
        }
        const lastSeg = tempoCurve[tempoCurve.length - 1];
        if (lastSeg && targetQ > lastSeg.qEnd) {
          sec += (60 / Math.max(30, lastSeg.tempo)) * (targetQ - lastSeg.qEnd);
        }
        return sec;
      };
      for (let beatNum = 0; beatNum < ts.numerator; beatNum++) {
        const clickTimeSec = timeAtQuarter(beatNum * beatUnitQ);
        if (clickTimeSec < cursorSec + barSec - 0.005) {
          metronomeClicks.push({
            timeSec: clickTimeSec,
            measureIndex: mIdx,
            accent: beatNum === 0,
          });
        }
      }

      const barEndSec = cursorSec + barSec;
      const anyAllStopMeasure = project.tracks.some((t) =>
        Boolean(t.measures[mIdx]?.stopSoundAtEnd && t.measures[mIdx]?.stopSoundAllTracks)
      );

      project.tracks.forEach((track, trackIndex) => {
        const measure = track.measures[mIdx];
        if (!measure) return;
        const alreadyStopped = cutoffByTrack.has(trackIndex);
        const stopsAfterThisBar = Boolean(measure.stopSoundAtEnd || anyAllStopMeasure);
        const wins = trackBeatWindows[trackIndex] || [];
        measure.beats.forEach((beat, beatIndex) => {
          const w = wins[beatIndex];
          const timeSec = w ? w.startSec : cursorSec;
          let durSec = w ? w.durSec : (60 / Math.max(30, measureStartTempo)) * beatDurationToQuarterBeats(beat);
          if (stopsAfterThisBar) {
            durSec = Math.max(0.02, Math.min(durSec, barEndSec - timeSec));
          }
          const velMult = w ? w.velMult : 1.0;

          if (!alreadyStopped && !beat.isRest && beat.notes.length > 0 && timeSec < barEndSec + 0.001) {
            trackEvents.push({
              timeSec,
              measureIndex: mIdx,
              beatIndex,
              trackIndex,
              durationSec: durSec,
              maxEndSec: stopsAfterThisBar ? barEndSec : undefined,
              velocityMultiplier: velMult,
              dynamicMark: beat.dynamicMark || null,
              beat,
            });
          }

          const key = `${Math.round(timeSec * 1000)}`;
          const activeForBeat =
            !alreadyStopped && !beat.isRest && beat.notes.length > 0
              ? beat.notes.map((note) => ({ trackIndex, note }))
              : [];

          let existing = markerMap.get(key);
          if (!existing) {
            const beatByTrack: Record<number, number> = {};
            trackBeatWindows.forEach((tw, tIdx) => {
              let matched = 0;
              for (const item of tw) {
                if (item.startSec <= timeSec + 0.002) matched = item.beatIndex;
                else break;
              }
              beatByTrack[tIdx] = matched;
            });
            existing = {
              timeSec,
              measureIndex: mIdx,
              beatIndex: beatByTrack[0] ?? beatIndex,
              beatByTrack,
              notes: [...activeForBeat],
            };
            markerMap.set(key, existing);
          } else {
            existing.notes.push(...activeForBeat);
            existing.beatByTrack[trackIndex] = beatIndex;
            if (trackIndex === 0) {
              existing.beatIndex = beatIndex;
            }
          }
        });

        if (stopsAfterThisBar && !cutoffByTrack.has(trackIndex)) {
          cutoffByTrack.set(trackIndex, barEndSec);
        }
      });

      if (anyAllStopMeasure && globalCutoffSec === null) {
        globalCutoffSec = barEndSec;
      }

      cursorSec = barEndSec;
    }

    if (
      globalCutoffSec === null &&
      project.tracks.length > 0 &&
      project.tracks.every((_, idx) => cutoffByTrack.has(idx))
    ) {
      globalCutoffSec = Math.max(...Array.from(cutoffByTrack.values()));
    }

    trackEvents.sort((a, b) => a.timeSec - b.timeSec);

    // Resolve tied notes (note.tie === true) and previous string MIDI pitch for slides across beats & bars:
    const lastOriginByTrack = new Map<number, Map<number, number>>();
    const prevEndByTrack = new Map<number, number>();
    const prevMidiMapByTrack = new Map<number, Map<number, number>>();
    for (let evIdx = 0; evIdx < trackEvents.length; evIdx++) {
      const ev = trackEvents[evIdx];
      const evTrack = project.tracks[ev.trackIndex];
      let strMap = lastOriginByTrack.get(ev.trackIndex);
      if (!strMap) {
        strMap = new Map<number, number>();
        lastOriginByTrack.set(ev.trackIndex, strMap);
      }
      let midiMap = prevMidiMapByTrack.get(ev.trackIndex);
      if (!midiMap) {
        midiMap = new Map<number, number>();
        prevMidiMapByTrack.set(ev.trackIndex, midiMap);
      }
      const prevEnd = prevEndByTrack.get(ev.trackIndex);
      // Generous 90ms bar-boundary tolerance preserves cross-measure ties while rejecting real rests
      if (prevEnd !== undefined && ev.timeSec - prevEnd > 0.09) {
        strMap.clear();
      }
      prevEndByTrack.set(ev.trackIndex, ev.timeSec + ev.durationSec);

      const presentStrings = new Set<number>();
      for (const note of ev.beat.notes) {
        presentStrings.add(note.string);
        if (evTrack && evTrack.instrument !== 'drums' && !note.dead) {
          const openM = finite(evTrack.tuning?.[note.string], 52);
          const capoM = finite(evTrack.capo, 0);
          const currMidi = openM + capoM + finite(note.fret, 0);
          if (note.slide && midiMap.has(note.string)) {
            if (!ev.prevMidiByString) ev.prevMidiByString = {};
            ev.prevMidiByString[note.string] = midiMap.get(note.string)!;
          }
          midiMap.set(note.string, currMidi);
        }
        if (note.tie && strMap.has(note.string)) {
          const originIdx = strMap.get(note.string)!;
          const originEv = trackEvents[originIdx];
          if (originEv) {
            if (!originEv.tiedDurationByString) originEv.tiedDurationByString = {};
            const trackCutoff = cutoffByTrack.get(ev.trackIndex);
            const rawExtra = ev.durationSec;
            const currentTotal =
              originEv.durationSec + (originEv.tiedDurationByString[note.string] ?? 0);
            const allowedExtra =
              trackCutoff !== undefined
                ? Math.max(0, Math.min(rawExtra, trackCutoff - (originEv.timeSec + currentTotal)))
                : rawExtra;
            originEv.tiedDurationByString[note.string] =
              (originEv.tiedDurationByString[note.string] ?? 0) + allowedExtra;
            if (trackCutoff !== undefined && (originEv.maxEndSec === undefined || trackCutoff > originEv.maxEndSec)) {
              originEv.maxEndSec = trackCutoff;
            }
            if (!ev.skipTiedStrings) ev.skipTiedStrings = [];
            if (!ev.skipTiedStrings.includes(note.string)) {
              ev.skipTiedStrings.push(note.string);
            }
          }
        } else {
          strMap.set(note.string, evIdx);
        }
      }
      for (const existingStr of Array.from(strMap.keys())) {
        if (!presentStrings.has(existingStr)) {
          strMap.delete(existingStr);
        }
      }
    }

    const markers = Array.from(markerMap.values()).sort((a, b) => a.timeSec - b.timeSec);
    const trackCutoffs: Record<number, number> = {};
    cutoffByTrack.forEach((sec, idx) => {
      trackCutoffs[idx] = sec;
    });

    return {
      totalSec: globalCutoffSec !== null ? Math.min(cursorSec, globalCutoffSec) : cursorSec,
      measureFrames,
      metronomeClicks,
      trackEvents,
      markers,
      trackCutoffs,
      globalCutoffSec,
    };
  }

  private prewarmEventSlice(
    ctx: AudioContext,
    project: TabProject,
    startIdx: number,
    maxBudgetMs: number,
    maxTimeSec = Infinity
  ): number {
    const startMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const total = this.compiled.trackEvents.length;
    let i = startIdx;
    let processed = 0;

    while (i < total) {
      const ev = this.compiled.trackEvents[i];
      if (ev.timeSec > maxTimeSec) break;

      const track = project.tracks[ev.trackIndex];
      if (track && track.instrument !== 'drums') {
        const cs = track.tone?.customSynth;
        const needsBuffer =
          (!cs && track.instrument !== 'synth_pad') ||
          (cs && (cs.synthEngine === 'plucked_waveguide' || cs.synthEngine === 'hybrid_layered'));

        if (needsBuffer) {
          const capoOffset = finite(track.capo, 0);
          for (const note of ev.beat.notes) {
            if (note.dead) continue;
            const openMidi = finite(track.tuning?.[note.string], 52);
            const midi = openMidi + capoOffset + finite(note.fret, 0);
            const isHarm = Boolean(note.harmonic || note.pinchHarmonic);
            const harmTarget = midi + getHarmonicSemitoneOffset(note);
            const synthMidi = note.harmonic ? harmTarget - 12 : note.pinchHarmonic ? midi + 7 : midi;
            if (cs) {
              this.getOrSynthesizeCustomBuffer(
                ctx,
                track,
                cs,
                synthMidi,
                Boolean(note.palmMute),
                isHarm
              );
            } else {
              this.getOrSynthesizeStringBuffer(
                ctx,
                track,
                synthMidi,
                Boolean(note.palmMute),
                isHarm
              );
            }
          }
        }
      }

      i++;
      processed++;
      const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startMs;
      if (processed >= 1 && elapsed >= maxBudgetMs) break;
    }

    this.prewarmEventIdx = Math.max(this.prewarmEventIdx, i);
    return i;
  }

  private async prewarmHorizonAsync(
    ctx: AudioContext,
    project: TabProject,
    startIdx: number,
    untilTimeSec: number,
    sessionId: number
  ): Promise<void> {
    let idx = startIdx;
    const total = this.compiled.trackEvents.length;
    let slices = 0;
    while (idx < total && slices < 36) {
      if (sessionId !== this.playSessionId || this.ctx !== ctx) return;
      const ev = this.compiled.trackEvents[idx];
      if (ev.timeSec > untilTimeSec) break;
      const nextIdx = this.prewarmEventSlice(ctx, project, idx, 6, untilTimeSec);
      if (nextIdx <= idx) break;
      idx = nextIdx;
      slices++;
      if (idx < total && this.compiled.trackEvents[idx]?.timeSec <= untilTimeSec) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      }
    }
  }

  private getBufferCacheForContext(ctx: BaseAudioContext): Map<string, AudioBuffer> {
    if (ctx === this.ctx) return this.stringBufferCache;
    let cache = this.contextBufferCaches.get(ctx);
    if (!cache) {
      cache = new Map<string, AudioBuffer>();
      this.contextBufferCaches.set(ctx, cache);
    }
    return cache;
  }

  private scheduleIncrementalPrewarm(ctx: AudioContext, project: TabProject, sessionId: number) {
    if (this.prewarmTimer !== null) {
      clearTimeout(this.prewarmTimer);
      this.prewarmTimer = null;
    }
    const runBatch = () => {
      this.prewarmTimer = null;
      if (!this.isPlaying || sessionId !== this.playSessionId || this.ctx !== ctx) return;
      if (this.prewarmEventIdx >= this.compiled.trackEvents.length) return;
      const songTimeSec = Math.max(0, ctx.currentTime - this.playStartAudioTime);
      const targetHorizonSec = songTimeSec + 8.0;
      const nextEv = this.compiled.trackEvents[this.prewarmEventIdx];
      if (nextEv && nextEv.timeSec <= targetHorizonSec) {
        this.prewarmEventSlice(ctx, project, this.prewarmEventIdx, 3.5, targetHorizonSec);
      }
      if (this.prewarmEventIdx < this.compiled.trackEvents.length) {
        this.prewarmTimer = window.setTimeout(runBatch, 28);
      }
    };
    this.prewarmTimer = window.setTimeout(runBatch, 20);
  }

  public async play(
    project: TabProject,
    startMeasureIndex = 0,
    startBeatIndex = 0,
    startTrackIndex = 0
  ) {
    const { ctx, ready } = this.ensureContextAndResume();
    this.stop(false);
    const sessionId = ++this.playSessionId;
    void this.requestWakeLock();

    await ready;
    if (sessionId !== this.playSessionId) return;

    this.project = project;
    this.syncTrackMixers(project);
    this.compiled = this.compileTimeline(project, !this.loopEnabled);

    if (this.compiled.totalSec <= 0) return;

    let startOffset = 0;
    const frame = this.compiled.measureFrames.find((f) => f.measureIndex === startMeasureIndex);
    if (frame) {
      startOffset = frame.startSec;
      const startTrack = project.tracks[startTrackIndex] || project.tracks[0];
      const startMeasure = startTrack?.measures[startMeasureIndex];
      if (startMeasure && startBeatIndex > 0) {
        let q = 0;
        for (let b = 0; b < Math.min(startBeatIndex, startMeasure.beats.length); b++) {
          const bt = startMeasure.beats[b];
          q += beatDurationToQuarterBeats(bt);
        }
        startOffset += (60 / frame.tempo) * q;
      }
    }

    this.nextTrackEventIdx = this.compiled.trackEvents.findIndex((e) => e.timeSec >= startOffset - 0.002);
    if (this.nextTrackEventIdx < 0) this.nextTrackEventIdx = this.compiled.trackEvents.length;

    // Pre-synthesize the first 5.0 seconds in tiny non-blocking slices before latching playStartAudioTime
    this.prewarmEventIdx = this.nextTrackEventIdx;
    await this.prewarmHorizonAsync(ctx, project, this.nextTrackEventIdx, startOffset + 5.0, sessionId);
    if (sessionId !== this.playSessionId || this.ctx !== ctx) return;

    this.playStartAudioTime = ctx.currentTime + 0.1 - startOffset;
    this.lastEmittedMarkerKey = '';

    const anySolo = project.tracks.some((t) => t.solo);
    const unisonEnabled = Boolean(project.unisonMixEnabled);
    project.tracks.forEach((trk, tIdx) => {
      const cutoffSec = this.compiled.trackCutoffs[tIdx];
      const chain = this.trackChains.get(trk.id);
      if (cutoffSec !== undefined && chain) {
        const isAudible = !trk.muted && (!anySolo || trk.solo);
        const effGain = isAudible ? computeEffectiveTrackGain(trk, unisonEnabled) : 0;
        this.applyCutoffRampToChain(
          chain,
          effGain,
          this.playStartAudioTime + cutoffSec,
          ctx.currentTime
        );
      }
    });

    this.activeHeadQueue = this.compiled.markers
      .filter(
        (m) =>
          m.timeSec >= startOffset - 0.002 &&
          (this.compiled.globalCutoffSec === null || m.timeSec < this.compiled.globalCutoffSec - 0.002)
      )
      .map((m) => ({
        ...m,
        timeSec: this.playStartAudioTime + m.timeSec,
      }));

    const firstMetIdx = this.compiled.metronomeClicks.findIndex((mc) => mc.timeSec >= startOffset - 0.01);
    this.nextMetronomeClickIdx = firstMetIdx >= 0 ? firstMetIdx : this.compiled.metronomeClicks.length;

    this.isPlaying = true;
    this.onPlayStateChange?.(true);

    this.schedulerTick();
    this.schedulerTimer = window.setInterval(() => this.schedulerTick(), 20);
    this.scheduleIncrementalPrewarm(ctx, project, sessionId);
    this.startRafLoop();
  }

  private estimateVoiceGainAt(v: ActiveStringVoice, atTime: number): number {
    if (atTime <= v.fadeStart) return v.level;
    if (atTime >= v.fadeEnd) return 0.0008;
    const ratio = (atTime - v.fadeStart) / Math.max(0.001, v.fadeEnd - v.fadeStart);
    return Math.max(0.0008, v.level * Math.pow(0.0008 / Math.max(0.001, v.level), ratio));
  }

  public stop(notify = true) {
    this.playSessionId++;
    this.isPlaying = false;
    this.lastEmittedMarkerKey = '';
    this.releaseWakeLock();
    if (this.schedulerTimer !== null) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    if (this.prewarmTimer !== null) {
      clearTimeout(this.prewarmTimer);
      this.prewarmTimer = null;
    }
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.ctx) {
      const now = this.ctx.currentTime;
      for (const v of this.activeStringVoices.values()) {
        try {
          const gainParam = v.gain.gain as AudioParam & { cancelAndHoldAtTime?: (t: number) => void };
          if (typeof gainParam.cancelAndHoldAtTime === 'function') {
            gainParam.cancelAndHoldAtTime(now);
          } else {
            const cur = Math.max(0.0005, this.estimateVoiceGainAt(v, now));
            gainParam.cancelScheduledValues(now);
            gainParam.setValueAtTime(cur, now);
          }
          v.gain.gain.linearRampToValueAtTime(0.0001, now + 0.022);
          v.src.stop(now + 0.028);
        } catch {
          // Ignore already stopped sources
        }
      }
      for (const sv of this.activeSynthVoices) {
        if (sv.endTime < now) continue;
        try {
          const cur = Math.max(0.0005, finite(sv.gain.gain.value, 0.25));
          sv.gain.gain.cancelScheduledValues(now);
          sv.gain.gain.setValueAtTime(cur, now);
          sv.gain.gain.linearRampToValueAtTime(0.0001, now + 0.022);
          sv.nodes.forEach((n) => {
            try {
              n.stop(now + 0.028);
            } catch {
              // Ignore
            }
          });
        } catch {
          // Ignore
        }
      }
      if (this.project) {
        this.syncTrackMixers(this.project);
      }
    }
    this.activeStringVoices.clear();
    this.activeSynthVoices = [];
    this.activeHeadQueue = [];
    if (notify) {
      this.onPlayStateChange?.(false);
      this.onHeadUpdate?.(null, []);
    }
  }

  private schedulerTick() {
    if (!this.isPlaying || !this.ctx || !this.project || !this.noiseBuffer) return;

    if (this.ctx.state !== 'running') {
      void this.ctx.resume().catch(() => undefined);
      return;
    }

    const now = this.ctx.currentTime;
    const lookAheadSec = 0.52;
    const horizonTime = now + lookAheadSec;

    // 1. Seamless Measure Loop Jump when loopEnabled
    if (this.loopEnabled && this.loopMeasureIndex !== null) {
      const loopFrameIdx = this.compiled.measureFrames.findIndex(
        (f) => f.measureIndex === this.loopMeasureIndex
      );
      const loopFrame = loopFrameIdx >= 0 ? this.compiled.measureFrames[loopFrameIdx] : null;
      if (loopFrame) {
        const loopEndAudio = this.playStartAudioTime + loopFrame.startSec + loopFrame.durationSec;
        if (now >= loopEndAudio - 0.08) {
          this.playStartAudioTime = loopEndAudio - loopFrame.startSec;
          this.nextTrackEventIdx = this.compiled.trackEvents.findIndex(
            (e) => e.measureIndex === this.loopMeasureIndex && e.timeSec >= loopFrame.startSec - 0.002
          );
          if (this.nextTrackEventIdx < 0) this.nextTrackEventIdx = this.compiled.trackEvents.length;

          // Keep metronome locked to the looped bar
          const loopMetIdx = this.compiled.metronomeClicks.findIndex(
            (mc) => mc.measureIndex === this.loopMeasureIndex && mc.timeSec >= loopFrame.startSec - 0.01
          );
          this.nextMetronomeClickIdx = loopMetIdx >= 0 ? loopMetIdx : this.compiled.metronomeClicks.length;

          // Keep markers accurate without duplicates
          this.activeHeadQueue = this.activeHeadQueue.filter((m) => m.timeSec < loopEndAudio);
          this.activeHeadQueue.push(
            ...this.compiled.markers
              .filter(
                (m) =>
                  m.measureIndex === this.loopMeasureIndex &&
                  m.timeSec >= loopFrame.startSec - 0.002 &&
                  m.timeSec < loopFrame.startSec + loopFrame.durationSec
              )
              .map((m) => ({
                ...m,
                timeSec: this.playStartAudioTime + m.timeSec,
              }))
          );
        }
      }
    }

    // 2. Schedule Metronome clicks locked exactly to tempoCurve timestamps
    if (this.metronomeEnabled && this.masterGain) {
      while (this.nextMetronomeClickIdx < this.compiled.metronomeClicks.length) {
        const mc = this.compiled.metronomeClicks[this.nextMetronomeClickIdx];
        if (this.loopEnabled && this.loopMeasureIndex !== null && mc.measureIndex !== this.loopMeasureIndex) {
          if (mc.measureIndex > this.loopMeasureIndex) break;
          this.nextMetronomeClickIdx++;
          continue;
        }
        const clickAudioTime = this.playStartAudioTime + mc.timeSec;
        if (
          this.compiled.globalCutoffSec !== null &&
          clickAudioTime >= this.playStartAudioTime + this.compiled.globalCutoffSec - 0.015
        ) {
          break;
        }
        if (clickAudioTime > horizonTime) break;
        if (clickAudioTime >= now - 0.06) {
          try {
            this.triggerMetronomeClick(
              this.ctx,
              this.masterGain,
              Math.max(now + 0.004, clickAudioTime),
              mc.accent
            );
          } catch (err) {
            console.warn('[AudioEngine] Metronome click error skipped:', err);
          }
        }
        this.nextMetronomeClickIdx++;
      }
    }

    // 3. Schedule Track Notes independently with exception isolation so scheduling can never stall
    while (this.nextTrackEventIdx < this.compiled.trackEvents.length) {
      const ev = this.compiled.trackEvents[this.nextTrackEventIdx];
      const evAudioTime = this.playStartAudioTime + ev.timeSec;

      if (this.loopEnabled && this.loopMeasureIndex !== null && ev.measureIndex !== this.loopMeasureIndex) {
        if (ev.measureIndex > this.loopMeasureIndex) break;
        this.nextTrackEventIdx++;
        continue;
      }

      if (evAudioTime > horizonTime) break;

      const track = this.project.tracks[ev.trackIndex];
      const chain = track ? this.trackChains.get(track.id) : null;
      if (track && chain && evAudioTime >= now - 0.16) {
        const sortedNotes = [...ev.beat.notes].sort((a, b) =>
          ev.beat.brush === 'up' ? a.string - b.string : b.string - a.string
        );
        const stagger = ev.beat.brush ? 0.024 : 0.002;
        const tone = this.getEffectiveTrackTone(track);
        const realism = finite(tone.aiRealism, 75) / 100;

        sortedNotes.forEach((note, idx) => {
          if (ev.skipTiedStrings?.includes(note.string)) return;
          const jitter = realism > 0.25 ? (Math.random() - 0.5) * 0.002 * realism : 0;
          const when = Math.max(now + 0.005, evAudioTime + idx * stagger + jitter);
          const velBoost = finite(ev.velocityMultiplier, 1.0);
          const scaledNote =
            velBoost !== 1.0
              ? {
                  ...note,
                  velocity: Math.max(16, Math.min(127, Math.round((note.velocity ?? 94) * velBoost))),
                }
              : note;
          const maxAllowedDur =
            ev.maxEndSec !== undefined ? Math.max(0.035, ev.maxEndSec - ev.timeSec) : undefined;
          const totalNoteDur = ev.durationSec + (ev.tiedDurationByString?.[note.string] ?? 0);
          const prevMidiForSlide = ev.prevMidiByString?.[note.string];
          try {
            this.triggerNoteOnGraph(
              this.ctx!,
              chain.input,
              this.noiseBuffer!,
              track,
              scaledNote,
              when,
              maxAllowedDur !== undefined ? Math.min(totalNoteDur, maxAllowedDur) : totalNoteDur,
              true,
              maxAllowedDur,
              ev.dynamicMark === 'fp',
              prevMidiForSlide
            );
          } catch (err) {
            console.warn('[AudioEngine] Note trigger error isolated:', err);
          }
        });
      }

      this.nextTrackEventIdx++;
    }

    // 5. End of song check
    const songStopSec = this.compiled.globalCutoffSec ?? this.compiled.totalSec;
    const endPad = this.compiled.globalCutoffSec !== null ? 0.06 : 0.45;
    if (
      !this.loopEnabled &&
      this.nextTrackEventIdx >= this.compiled.trackEvents.length &&
      now > this.playStartAudioTime + songStopSec + endPad
    ) {
      this.stop(true);
    }
  }

  private startRafLoop() {
    const update = () => {
      if (!this.isPlaying || !this.ctx) return;
      const now = this.ctx.currentTime;
      let latest: PlayheadMarker | null = null;
      while (this.activeHeadQueue.length > 0 && this.activeHeadQueue[0].timeSec <= now) {
        latest = this.activeHeadQueue.shift() ?? null;
      }
      if (latest) {
        const key = `${latest.measureIndex}:${latest.beatIndex}:${Math.round(latest.timeSec * 1000)}`;
        if (key !== this.lastEmittedMarkerKey) {
          this.lastEmittedMarkerKey = key;
          this.onHeadUpdate?.(
            {
              measureIndex: latest.measureIndex,
              beatIndex: latest.beatIndex,
              progressInBeat: 0,
              beatByTrack: latest.beatByTrack,
            },
            latest.notes
          );
        }
      }
      this.rafId = requestAnimationFrame(update);
    };
    this.rafId = requestAnimationFrame(update);
  }

  private triggerMetronomeClick(
    ctx: BaseAudioContext,
    dest: AudioNode,
    when: number,
    accent: boolean
  ) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(accent ? 1560 : 1020, when);
    gain.gain.setValueAtTime(accent ? 0.16 : 0.08, when);
    gain.gain.exponentialRampToValueAtTime(0.001, when + 0.032);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(when);
    osc.stop(when + 0.04);
    this.scheduleAudioCleanup(ctx, osc, [osc, gain], when + 0.04);
  }

  /**
   * Musical Plucked-String Waveguide Synthesizer with:
   * - Pluck-position harmonic profile (eliminates random kazoo/comb whistles)
   * - Frequency-compensated 1-pole loop damping (natural bright-to-warm decay across all octaves)
   * - Exact phase-delay compensation + Thiran 1st-order allpass tuning (< 2 cents accuracy)
   */
  private getOrSynthesizeStringBuffer(
    ctx: BaseAudioContext,
    track: TabTrack,
    midi: number,
    palmMute: boolean,
    harmonic: boolean
  ): AudioBuffer {
    const tone = this.getEffectiveTrackTone(track);
    const bank = track.soundBankId ? this.soundBanksMap.get(track.soundBankId) : undefined;
    const bankChar = bank?.kind === 'builtin_character' ? bank.characterMode : 'studio_hd';
    const brightBucket = Math.round(tone.brightness / 25) * 25;
    const pickBucket = Math.round(tone.pickAttack / 33) * 33;
    const cacheKey = `${ctx.sampleRate}_${track.instrument}_${bankChar}_${midi}_${brightBucket}_${pickBucket}_${palmMute ? 1 : 0}_${harmonic ? 1 : 0}`;
    const cache = this.getBufferCacheForContext(ctx);
    const cached = cache.get(cacheKey);
    if (cached) return cached;

    const sampleRate = ctx.sampleRate;
    const isBass = track.instrument === 'bass_finger' || track.instrument === 'bass_slap';
    const isSlap = track.instrument === 'bass_slap';
    const isNylon = track.instrument === 'acoustic_nylon';
    const isSteel = track.instrument === 'acoustic_steel';
    const isElectric =
      track.instrument === 'electric_clean' ||
      track.instrument === 'electric_crunch' ||
      track.instrument === 'electric_metal';

    const effectiveMidi = harmonic ? midi + 12 : midi;
    const f0 = Math.max(30, Math.min(2400, midiToFreq(effectiveMidi)));
    const durationSec = palmMute ? 0.32 : isBass ? 2.1 : 1.85;
    const totalSamples = Math.floor(sampleRate * durationSec);

    const buffer = ctx.createBuffer(1, totalSamples, sampleRate);
    const out = buffer.getChannelData(0);

    const brightNorm = tone.brightness / 100;
    const pickNorm = tone.pickAttack / 100;

    // Symmetric zero-phase-dispersion FIR loop damping keeps octaves & chords rock-solid in tune
    const baseDamp = palmMute
      ? 0.52
      : isNylon
      ? 0.42 - brightNorm * 0.1
      : isBass && !isSlap
      ? 0.4 - brightNorm * 0.1
      : isSteel
      ? 0.28 - brightNorm * 0.09
      : isSlap
      ? 0.24 - brightNorm * 0.08
      : 0.31 - brightNorm * 0.1;
    const pitchScale = Math.max(0.24, Math.min(1.0, 210 / Math.max(65, f0)));
    const damp = Math.max(0.06, Math.min(0.56, baseDamp * pitchScale));
    const dampHalf = 0.5 * damp;
    const dampCenter = 1.0 - damp;

    // 3-tap symmetric FIR [0.5*d, 1-d, 0.5*d] has exact 1.0 sample linear phase delay at all frequencies
    const totalPeriodSamples = sampleRate / f0 - 1.0;
    let delayInt = Math.max(4, Math.floor(totalPeriodSamples));
    let frac = totalPeriodSamples - delayInt;
    if (frac < 0.25 && delayInt > 4) {
      delayInt -= 1;
      frac += 1;
    }
    const allpassCoeff = (1 - frac) / (1 + frac);

    const delayLine = new Float32Array(delayInt);

    const pluckPos = isBass ? 0.26 : isNylon ? 0.24 : isSteel ? 0.16 : 0.14;
    const rolloffExp = isNylon ? 1.72 : isBass && !isSlap ? 1.65 : isSteel ? 1.42 : 1.38;
    const maxHarm = Math.min(36, Math.floor((sampleRate * 0.36) / f0));
    const twoPiOverN = (2 * Math.PI) / delayInt;

    // Quadratic phase dispersion smears periodic sawtooth impulse spikes into warm, woody string vibration
    for (let h = 1; h <= maxHarm; h++) {
      if (harmonic && h > 3) continue;
      const pluckShape = harmonic ? (h === 1 ? 1.0 : h === 2 ? 0.35 : 0.14) : Math.sin(Math.PI * h * pluckPos);
      const amp = harmonic
        ? pluckShape
        : (pluckShape / Math.pow(h, rolloffExp)) * (h === 1 ? 1.0 : 0.9);
      if (Math.abs(amp) < 0.002) continue;
      const phase = h * 0.65 + h * h * 0.11;
      const theta = twoPiOverN * h;
      const dSin = Math.sin(theta);
      const dCos = Math.cos(theta);
      let sinV = Math.sin(phase);
      let cosV = Math.cos(phase);
      for (let i = 0; i < delayInt; i++) {
        delayLine[i] += amp * sinV;
        const nextSin = sinV * dCos + cosV * dSin;
        cosV = cosV * dCos - sinV * dSin;
        sinV = nextSin;
      }
    }

    // Gentle plectrum/finger transient noise inside initial waveguide (eliminates artificial post-click static)
    const noiseMix = harmonic ? 0.006 : palmMute ? 0.08 : isNylon ? 0.025 : isBass ? 0.036 : 0.052;
    let smoothN = 0;
    let nMean = 0;
    const noiseLayer = new Float32Array(delayInt);
    for (let i = 0; i < delayInt; i++) {
      smoothN = smoothN * 0.78 + (Math.random() * 2 - 1) * 0.22;
      noiseLayer[i] = smoothN;
      nMean += smoothN;
    }
    nMean /= delayInt;
    for (let i = 0; i < delayInt; i++) {
      delayLine[i] += (noiseLayer[i] - nMean) * noiseMix;
    }

    const sustainSecTarget = palmMute
      ? 0.15
      : harmonic
      ? 2.0
      : isNylon
      ? 1.5
      : isSteel
      ? 1.85
      : isBass
      ? 2.1
      : isElectric
      ? 2.25
      : 1.75;
    const loopLoss = Math.exp(-3.1 / (sustainSecTarget * f0));
    const clampedLoss = Math.max(0.955, Math.min(0.9994, loopLoss));

    let ptr = 0;
    let firPrev1 = delayLine[delayInt - 1];
    let firPrev2 = delayLine[Math.max(0, delayInt - 2)];
    let apPrevIn = 0;
    let apPrevOut = 0;

    const pickClickLen = Math.min(totalSamples, Math.floor(sampleRate * (palmMute ? 0.004 : 0.0025)));
    const pickAmp = harmonic ? 0 : (0.012 + pickNorm * 0.026) * (isNylon ? 0.22 : 0.62);
    let pickLp = 0;

    // Dual pre-baked body/pickup resonances (chamber warmth + top-plate/coil presence at 0 runtime CPU cost)
    const body1Freq = isNylon ? 104 : isSteel ? 112 : isBass ? 82 : 220;
    const body1Q = isNylon || isSteel || isBass ? 1.65 : 0.9;
    const body1Db = isNylon ? 2.6 : isSteel ? 2.3 : isBass ? 2.8 : 1.6;
    const A1 = Math.pow(10, body1Db / 40);
    const w1 = (2 * Math.PI * Math.min(sampleRate * 0.4, body1Freq)) / sampleRate;
    const al1 = Math.sin(w1) / (2 * body1Q);
    const c1 = Math.cos(w1);
    const b1_a0 = 1 + al1 / A1;
    const b1_0 = (1 + al1 * A1) / b1_a0;
    const b1_1 = (-2 * c1) / b1_a0;
    const b1_2 = (1 - al1 * A1) / b1_a0;
    const a1_1 = (-2 * c1) / b1_a0;
    const a1_2 = (1 - al1 / A1) / b1_a0;
    let b1x1 = 0;
    let b1x2 = 0;
    let b1y1 = 0;
    let b1y2 = 0;

    const body2Freq = isNylon ? 245 : isSteel ? 260 : isBass ? 720 : 1650;
    const body2Q = isNylon || isSteel ? 1.35 : 1.1;
    const body2Db = isNylon ? 2.0 : isSteel ? 2.1 : isBass ? 1.8 : 2.2;
    const A2 = Math.pow(10, body2Db / 40);
    const w2 = (2 * Math.PI * Math.min(sampleRate * 0.4, body2Freq)) / sampleRate;
    const al2 = Math.sin(w2) / (2 * body2Q);
    const c2 = Math.cos(w2);
    const b2_a0 = 1 + al2 / A2;
    const b2_0 = (1 + al2 * A2) / b2_a0;
    const b2_1 = (-2 * c2) / b2_a0;
    const b2_2 = (1 - al2 * A2) / b2_a0;
    const a2_1 = (-2 * c2) / b2_a0;
    const a2_2 = (1 - al2 / A2) / b2_a0;
    let b2x1 = 0;
    let b2x2 = 0;
    let b2y1 = 0;
    let b2y2 = 0;

    let dcXPrev = 0;
    let dcYPrev = 0;
    const dcR = 0.996;
    let sumSq = 0;
    const rmsWindow = Math.min(totalSamples, Math.floor(sampleRate * 0.2));

    for (let i = 0; i < totalSamples; i++) {
      const cur = delayLine[ptr];
      const lpOut = dampHalf * cur + dampCenter * firPrev1 + dampHalf * firPrev2;
      firPrev2 = firPrev1;
      firPrev1 = cur;

      const apOut = allpassCoeff * (lpOut - apPrevOut) + apPrevIn;
      apPrevIn = lpOut;
      apPrevOut = apOut;

      delayLine[ptr] = apOut * clampedLoss;
      ptr++;
      if (ptr >= delayInt) ptr = 0;

      let sample = apOut;
      if (i < pickClickLen) {
        const clickEnv = 1 - i / pickClickLen;
        pickLp = pickLp * 0.68 + (Math.random() * 2 - 1) * 0.32;
        sample += pickLp * pickAmp * clickEnv * clickEnv;
      }
      if (i < 88) sample *= i / 88;

      const y1 = b1_0 * sample + b1_1 * b1x1 + b1_2 * b1x2 - a1_1 * b1y1 - a1_2 * b1y2;
      b1x2 = b1x1;
      b1x1 = sample;
      b1y2 = b1y1;
      b1y1 = y1;

      const y2 = b2_0 * y1 + b2_1 * b2x1 + b2_2 * b2x2 - a2_1 * b2y1 - a2_2 * b2y2;
      b2x2 = b2x1;
      b2x1 = y1;
      b2y2 = b2y1;
      b2y1 = y2;

      const dcY = y2 - dcXPrev + dcR * dcYPrev;
      dcXPrev = y2;
      dcYPrev = dcY;
      out[i] = dcY;
      if (i < rmsWindow) sumSq += dcY * dcY;
    }

    const rms = Math.sqrt(sumSq / Math.max(1, rmsWindow));
    const targetRms = 0.115;
    const normGain = Math.min(2.0, targetRms / Math.max(0.015, rms));
    const fadeLen = Math.min(1200, Math.floor(totalSamples * 0.08));

    for (let i = 0; i < totalSamples; i++) {
      let s = out[i] * normGain;
      if (s > 0.72) s = 0.72 + (s - 0.72) / (1 + (s - 0.72) * 3.8);
      else if (s < -0.72) s = -0.72 + (s + 0.72) / (1 - (s + 0.72) * 3.8);
      if (i > totalSamples - fadeLen) {
        s *= (totalSamples - i) / fadeLen;
      }
      out[i] = Number.isFinite(s) ? Math.max(-1.2, Math.min(1.2, s)) : 0;
    }

    if (cache.size > 640) {
      const firstKey = cache.keys().next().value;
      if (firstKey) cache.delete(firstKey);
    }
    cache.set(cacheKey, buffer);

    return buffer;
  }

  private applyOscExpression(
    ctx: BaseAudioContext,
    pitchTargets: AudioParam[],
    detuneTargets: AudioParam[],
    baseFreq: number,
    note: TabNote,
    when: number,
    sustainSec: number,
    gainParam: GainNode,
    peakLevel: number,
    attackSec: number,
    isFp?: boolean,
    extraNodesOut?: AudioNode[],
    slideStartRatio?: number
  ) {
    const safeFreq = Math.max(20, Math.min(18000, finite(baseFreq, 220)));
    const safeSustain = Math.max(0.045, finite(sustainSec, 0.25));
    const safePeak = Math.max(0.01, Math.min(1.5, finite(peakLevel, 0.3)));

    let pitchIntroEnd = when;
    if (note.slide || note.slideIn) {
      const dur = Math.min(safeSustain * 0.45, note.slideIn ? 0.14 : 0.175);
      pitchIntroEnd = when + dur;
      const ratio = note.slideIn
        ? 0.794
        : slideStartRatio !== undefined
        ? Math.max(0.25, Math.min(4.0, slideStartRatio))
        : 0.891;
      const startFreq = Math.max(20, Math.min(18000, safeFreq * ratio));
      pitchTargets.forEach((p) => {
        p.setValueAtTime(startFreq, when);
        p.exponentialRampToValueAtTime(safeFreq, pitchIntroEnd);
      });
    }

    let endFreq = safeFreq;
    let pitchModEnd = pitchIntroEnd;
    if (note.bend && note.bend > 0) {
      const targetFreq = Math.max(20, Math.min(18000, safeFreq * Math.pow(2, finite(note.bend, 1) / 12)));
      const bStart = Math.max(pitchIntroEnd + 0.002, when + Math.min(0.05, safeSustain * 0.14));
      const bEnd = Math.min(when + safeSustain - 0.008, Math.max(bStart + 0.014, when + Math.min(0.26, safeSustain * 0.5)));
      if (bEnd > bStart + 0.003) {
        pitchTargets.forEach((p) => {
          p.setValueAtTime(safeFreq, bStart);
          p.exponentialRampToValueAtTime(targetFreq, bEnd);
        });
        endFreq = targetFreq;
        pitchModEnd = bEnd;
      }
    }

    if (note.slideOut) {
      const outStart = Math.min(
        when + safeSustain - 0.012,
        Math.max(pitchModEnd + 0.003, when + safeSustain * 0.6)
      );
      const outEnd = when + safeSustain;
      if (outEnd > outStart + 0.003) {
        pitchTargets.forEach((p) => {
          p.setValueAtTime(endFreq, outStart);
          p.exponentialRampToValueAtTime(Math.max(20, endFreq * 0.749), outEnd);
        });
      }
    }

    if (note.whammy && safeSustain > 0.05) {
      const t1 = when + Math.min(0.16, safeSustain * 0.4);
      const tHold = Math.min(when + safeSustain - 0.015, t1 + Math.min(0.06, safeSustain * 0.15));
      const t2 = Math.min(when + safeSustain, Math.max(tHold + 0.012, when + Math.min(0.42, safeSustain * 0.92)));
      detuneTargets.forEach((d) => {
        d.setValueAtTime(0, when);
        d.linearRampToValueAtTime(-700, t1);
        if (tHold > t1 + 0.004) d.setValueAtTime(-700, tHold);
        d.linearRampToValueAtTime(0, t2);
      });
    }

    if (note.trill && safeSustain > 0.07) {
      const stepSec = 0.068;
      let t = when + 0.024;
      let high = true;
      detuneTargets.forEach((d) => d.setValueAtTime(0, when));
      while (t < when + safeSustain - 0.015) {
        const targetCents = high ? 200 : 0;
        const rampEnd = Math.min(when + safeSustain, t + 0.008);
        detuneTargets.forEach((d) => d.linearRampToValueAtTime(targetCents, rampEnd));
        high = !high;
        t += stepSec;
      }
    } else if ((note.wideVibrato || note.vibrato) && safeSustain > 0.08) {
      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      lfo.frequency.value = note.wideVibrato ? 4.3 : 5.6;
      const targetDepth = note.wideVibrato ? 82 : 38;
      const vibStart = when + Math.min(0.04, safeSustain * 0.14);
      lfoGain.gain.setValueAtTime(0.01, vibStart);
      lfoGain.gain.linearRampToValueAtTime(targetDepth, vibStart + 0.04);
      lfo.connect(lfoGain);
      detuneTargets.forEach((d) => lfoGain.connect(d));
      lfo.start(vibStart);
      lfo.stop(when + safeSustain + 0.04);
      extraNodesOut?.push(lfo, lfoGain);
    }

    const fadeEnd = when + safeSustain;
    const rawAttack = note.fadeIn
      ? Math.min(safeSustain * 0.56, 0.48)
      : note.hammerOn || note.pullOff
      ? Math.min(safeSustain * 0.25, 0.014)
      : Math.max(0.004, finite(attackSec, 0.012));
    const peakAt = Math.min(fadeEnd - 0.018, when + Math.max(0.004, rawAttack));
    const fadeStartRatio = note.letRing ? 0.72 : 0.25;
    const fadeStart = note.letRing
      ? Math.max(peakAt + 0.004, when + safeSustain * fadeStartRatio)
      : Math.max(peakAt + 0.004, fadeEnd - Math.max(0.014, safeSustain * 0.25));

    gainParam.gain.setValueAtTime(0.0005, when);
    gainParam.gain.linearRampToValueAtTime(safePeak, peakAt);
    if (isFp && fadeStart > peakAt + 0.018) {
      const dropAt = Math.min(fadeStart - 0.003, peakAt + 0.05);
      gainParam.gain.exponentialRampToValueAtTime(Math.max(0.02, safePeak * 0.34), dropAt);
      gainParam.gain.setValueAtTime(Math.max(0.02, safePeak * 0.34), fadeStart);
    } else {
      gainParam.gain.setValueAtTime(safePeak, fadeStart);
    }
    gainParam.gain.exponentialRampToValueAtTime(0.0008, fadeEnd);
  }

  private triggerNoteOnGraph(
    ctx: BaseAudioContext,
    dest: AudioNode,
    noiseBuffer: AudioBuffer,
    track: TabTrack,
    note: TabNote,
    when: number,
    durationSec: number,
    trackMonophonicString = false,
    maxAllowedDur?: number,
    isFp = false,
    prevMidiForSlide?: number
  ) {
    if (maxAllowedDur !== undefined) {
      durationSec = Math.min(durationSec, Math.max(0.035, maxAllowedDur));
    }
    if (track.instrument === 'drums') {
      this.triggerDrumVoice(
        ctx,
        dest,
        noiseBuffer,
        note.fret,
        note.velocity ?? 100,
        when,
        note.accent || note.heavyAccent
      );
      return;
    }

    const capoOffset = finite(track.capo, 0);
    const openMidi = finite(track.tuning?.[note.string], 52);
    const baseMidi = openMidi + capoOffset + finite(note.fret, 0);
    const harmonicSemitones = getHarmonicSemitoneOffset(note);
    const midi = baseMidi;
    const tone = this.getEffectiveTrackTone(track);
    const realism = finite(tone.aiRealism, 75) / 100;

    // Preserve velocity headroom for Accent/Marcato and ensure Ghost ALWAYS attenuates even when default velocity=94
    const baseVel = (finite(note.velocity, 94) / 127) * 0.74;
    const ghostScale = note.ghost ? 0.36 : 1.0;
    const accentBoost = note.heavyAccent ? 1.48 : note.accent ? 1.28 : note.tap ? 1.12 : 1.0;
    const pickGainScale = note.pickStroke === 'up' ? 0.92 : note.pickStroke === 'down' ? 1.04 : 1.0;
    const humanVel = Math.min(
      1.18,
      Math.max(
        0.12,
        finite(baseVel * ghostScale * accentBoost * pickGainScale * (1 + (Math.random() - 0.5) * 0.04 * realism), 0.7)
      )
    );

    if (note.dead) {
      const thumpOsc = ctx.createOscillator();
      thumpOsc.type = 'triangle';
      const thumpHz = Math.max(95, Math.min(360, midiToFreq(baseMidi) * 0.95));
      thumpOsc.frequency.setValueAtTime(thumpHz, when);
      thumpOsc.frequency.exponentialRampToValueAtTime(thumpHz * 0.65, when + 0.035);
      const thumpGain = ctx.createGain();
      thumpGain.gain.setValueAtTime(0.001, when);
      thumpGain.gain.linearRampToValueAtTime(0.36 * humanVel, when + 0.002);
      thumpGain.gain.exponentialRampToValueAtTime(0.001, when + 0.044);
      thumpOsc.connect(thumpGain);
      thumpGain.connect(dest);
      thumpOsc.start(when);
      thumpOsc.stop(when + 0.05);

      const noise = ctx.createBufferSource();
      noise.buffer = noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(clampFreq(ctx, 1550, 1550), when);
      bp.Q.value = 1.6;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.001, when);
      ng.gain.linearRampToValueAtTime(Math.max(0.01, 0.42 * humanVel), when + 0.002);
      ng.gain.exponentialRampToValueAtTime(0.001, when + 0.05);
      noise.connect(bp);
      bp.connect(ng);
      ng.connect(dest);
      noise.start(when);
      noise.stop(when + 0.055);
      this.scheduleAudioCleanup(ctx, noise, [noise, bp, ng, thumpOsc, thumpGain], when + 0.055);
      return;
    }

    const slideStartRatio =
      note.slide && prevMidiForSlide !== undefined && prevMidiForSlide !== midi
        ? Math.pow(2, (prevMidiForSlide - midi) / 12)
        : undefined;

    const bankZone = resolveSoundBankZone(
      this.soundBanksMap,
      track.soundBankId,
      track.soundBankPreset,
      midi
    );

    const cs = tone.customSynth;
    if (!bankZone) {
      if (!cs && track.instrument === 'synth_pad') {
        this.triggerSynthPadVoice(ctx, dest, midi, humanVel, when, durationSec, tone, note, isFp, slideStartRatio);
        return;
      }
      if (cs && cs.synthEngine === 'analog_osc') {
        this.triggerAnalogOscVoice(ctx, dest, midi, humanVel, when, durationSec, tone, cs, note, isFp, slideStartRatio);
        return;
      }
      if (cs && cs.synthEngine === 'fm_bell_pad') {
        this.triggerFmBellVoice(ctx, dest, midi, humanVel, when, durationSec, tone, cs, note, isFp, slideStartRatio);
        return;
      }
      if (cs && cs.synthEngine === 'bowed_string') {
        this.triggerBowedStringVoice(ctx, dest, midi, humanVel, when, durationSec, tone, cs, note, isFp, slideStartRatio);
        return;
      }
    }

    const isHarmonic = Boolean(note.harmonic || note.pinchHarmonic);
    const harmonicTargetMidi = midi + harmonicSemitones;
    const stringBuffer = bankZone
      ? this.getOrCreateZoneAudioBuffer(ctx, bankZone)
      : cs
      ? this.getOrSynthesizeCustomBuffer(
          ctx,
          track,
          cs,
          note.harmonic ? harmonicTargetMidi - 12 : note.pinchHarmonic ? midi + 7 : midi,
          Boolean(note.palmMute),
          isHarmonic
        )
      : this.getOrSynthesizeStringBuffer(
          ctx,
          track,
          note.harmonic ? harmonicTargetMidi - 12 : note.pinchHarmonic ? midi + 7 : midi,
          Boolean(note.palmMute),
          isHarmonic
        );

    const rawPitchRate = bankZone
      ? Math.pow(
          2,
          (harmonicTargetMidi - bankZone.rootMidi + (bankZone.fineTuneCents || 0) / 100) / 12
        )
      : 1.0;
    const basePitchRate = Math.max(0.125, Math.min(8.0, finite(rawPitchRate, 1.0)));

    const bufferOffset = !bankZone
      ? note.fadeIn
        ? 0.032
        : note.hammerOn || note.pullOff || note.tap || note.tie
        ? 0.022
        : 0
      : 0;
    const isLoopedBank = Boolean(bankZone && (bankZone.loopMode === 1 || bankZone.loopMode === 3));
    const effectiveBufDuration = isLoopedBank
      ? 6.0
      : stringBuffer.duration / Math.max(0.25, basePitchRate);
    const maxBufferPlayable = Math.max(0.12, effectiveBufDuration - bufferOffset - 0.05);
    const isBass = track.instrument === 'bass_finger' || track.instrument === 'bass_slap';
    const customSusBoost = cs ? Math.max(0.8, finite(cs.sustainSec, 1.8)) : 1.05;
    const rawSustainSec = note.staccato
      ? Math.min(0.095, Math.max(0.055, durationSec * 0.36))
      : note.palmMute
      ? Math.min(0.22, Math.max(0.11, durationSec * 0.5))
      : note.letRing
      ? Math.max(durationSec * 2.1, Math.max(2.35, customSusBoost))
      : Math.max(durationSec * 1.25, isBass ? 0.95 : customSusBoost * 0.78);
    let sustainSec = Math.max(0.045, Math.min(maxBufferPlayable, finite(rawSustainSec, 0.5)));
    if (maxAllowedDur !== undefined) {
      sustainSec = Math.max(0.045, Math.min(sustainSec, Math.max(0.045, finite(maxAllowedDur, sustainSec))));
    }

    const isLegato = Boolean(note.hammerOn || note.pullOff || note.slide);
    const voiceKey = `${track.id}:${note.string}`;
    if (trackMonophonicString && ctx === this.ctx) {
      const prev = this.activeStringVoices.get(voiceKey);
      if (prev && prev.endTime > when && prev.startTime < when - 0.008) {
        try {
          const dampAt = Math.max(ctx.currentTime + 0.002, prev.startTime + 0.008, isLegato ? when + 0.008 : when);
          const dampDur = note.palmMute || note.staccato ? 0.016 : isLegato ? 0.028 : 0.026;
          const prevGainParam = prev.gain.gain as AudioParam & { cancelAndHoldAtTime?: (t: number) => void };
          if (typeof prevGainParam.cancelAndHoldAtTime === 'function') {
            prevGainParam.cancelAndHoldAtTime(dampAt);
          } else {
            const curGain = Math.max(0.0005, this.estimateVoiceGainAt(prev, dampAt));
            prevGainParam.cancelScheduledValues(dampAt);
            prevGainParam.setValueAtTime(curGain, dampAt);
          }
          prev.gain.gain.linearRampToValueAtTime(0.0001, dampAt + dampDur);
          prev.src.stop(dampAt + dampDur + 0.006);
        } catch {
          // Ignore already ended voice
        }
      }
      if (this.activeStringVoices.size > 44) {
        const curT = ctx.currentTime;
        for (const [k, av] of this.activeStringVoices.entries()) {
          if (av.endTime <= curT) {
            this.activeStringVoices.delete(k);
          }
        }
      }
    }

    const createdNodes: AudioNode[] = [];
    const src = ctx.createBufferSource();
    src.buffer = stringBuffer;
    src.playbackRate.setValueAtTime(basePitchRate, when);
    createdNodes.push(src);

    if (isLoopedBank && bankZone) {
      src.loop = true;
      src.loopStart = bankZone.loopStart / Math.max(8000, bankZone.sampleRate);
      src.loopEnd = bankZone.loopEnd / Math.max(8000, bankZone.sampleRate);
    }

    // Strictly monotonic pitch timeline on src.playbackRate
    let pitchCursor = when;
    if (note.slide || note.slideIn) {
      const introDur = Math.min(sustainSec * 0.45, note.slideIn ? 0.14 : 0.175);
      pitchCursor = when + introDur;
      const ratio = note.slideIn
        ? 0.794
        : slideStartRatio !== undefined
        ? Math.max(0.25, Math.min(4.0, slideStartRatio))
        : 0.891;
      src.playbackRate.setValueAtTime(Math.max(0.125, Math.min(8.0, basePitchRate * ratio)), when);
      src.playbackRate.exponentialRampToValueAtTime(basePitchRate, pitchCursor);
    }

    let endPitchRate = basePitchRate;
    if (note.bend && note.bend > 0) {
      const targetRate = basePitchRate * Math.pow(2, finite(note.bend, 1) / 12);
      const bendStart = Math.max(pitchCursor + 0.002, when + Math.min(0.05, sustainSec * 0.14));
      const bendEnd = Math.min(when + sustainSec - 0.008, Math.max(bendStart + 0.014, when + Math.min(0.26, sustainSec * 0.5)));
      if (bendEnd > bendStart + 0.003) {
        src.playbackRate.setValueAtTime(basePitchRate, bendStart);
        src.playbackRate.exponentialRampToValueAtTime(targetRate, bendEnd);
        endPitchRate = targetRate;
        pitchCursor = bendEnd;
      }
    }

    if (note.slideOut) {
      const outStart = Math.min(when + sustainSec - 0.012, Math.max(pitchCursor + 0.003, when + sustainSec * 0.6));
      const outEnd = when + sustainSec;
      if (outEnd > outStart + 0.003) {
        src.playbackRate.setValueAtTime(endPitchRate, outStart);
        src.playbackRate.exponentialRampToValueAtTime(endPitchRate * 0.749, outEnd);
      }
    }

    if (note.whammy && sustainSec > 0.05) {
      const w1 = when + Math.min(0.16, sustainSec * 0.4);
      const wHold = Math.min(when + sustainSec - 0.015, w1 + Math.min(0.06, sustainSec * 0.15));
      const w2 = Math.min(when + sustainSec, Math.max(wHold + 0.012, when + Math.min(0.42, sustainSec * 0.92)));
      src.detune.setValueAtTime(0, when);
      src.detune.linearRampToValueAtTime(-700, w1);
      if (wHold > w1 + 0.004) src.detune.setValueAtTime(-700, wHold);
      src.detune.linearRampToValueAtTime(0, w2);
    }

    if (note.trill && sustainSec > 0.07) {
      src.detune.setValueAtTime(0, when);
      const stepSec = 0.068;
      let t = when + 0.024;
      let high = true;
      while (t < when + sustainSec - 0.015) {
        src.detune.linearRampToValueAtTime(high ? 200 : 0, Math.min(when + sustainSec, t + 0.008));
        high = !high;
        t += stepSec;
      }
    } else if ((note.wideVibrato || note.vibrato) && sustainSec > 0.08) {
      const vibLfo = ctx.createOscillator();
      const vibDepth = ctx.createGain();
      vibLfo.frequency.value = note.wideVibrato ? 4.3 : 5.6;
      const targetDepth = note.wideVibrato ? 82 : 38;
      const vibStart = when + Math.min(0.04, sustainSec * 0.14);
      vibDepth.gain.setValueAtTime(0.01, vibStart);
      vibDepth.gain.linearRampToValueAtTime(targetDepth, vibStart + 0.04);
      vibLfo.connect(vibDepth);
      vibDepth.connect(src.detune);
      vibLfo.start(vibStart);
      vibLfo.stop(when + sustainSec + 0.04);
      createdNodes.push(vibLfo, vibDepth);
    }

    const noteGain = ctx.createGain();
    createdNodes.push(noteGain);
    const slapBoost = note.slap || note.pop ? 1.22 : note.fadeIn ? 1.12 : 1.0;
    const level = Math.max(
      0.02,
      Math.min(1.18, (note.hammerOn || note.pullOff || note.tie ? 0.88 : 1.0) * slapBoost * humanVel)
    );

    const fadeEnd = when + Math.max(0.048, sustainSec);
    const fadeStart = Math.max(
      when + 0.012,
      Math.min(fadeEnd - 0.015, when + sustainSec * (note.letRing ? 0.72 : 0.56))
    );

    if (note.fadeIn) {
      const swellEnd = Math.max(when + 0.015, Math.min(fadeStart - 0.002, when + Math.min(0.48, sustainSec * 0.56)));
      noteGain.gain.setValueAtTime(0.001, when);
      noteGain.gain.exponentialRampToValueAtTime(level, swellEnd);
      noteGain.gain.setValueAtTime(level, fadeStart);
    } else if (bufferOffset > 0 || bankZone || note.hammerOn || note.pullOff || note.tap) {
      const microAtk = bankZone
        ? Math.max(0.004, Math.min(0.04, finite(bankZone.attackSec, 0.006)))
        : note.hammerOn || note.pullOff
        ? 0.012
        : 0.005;
      const peakAt = Math.min(fadeStart - 0.003, when + microAtk);
      noteGain.gain.setValueAtTime(0.0005, when);
      noteGain.gain.linearRampToValueAtTime(level, peakAt);
      if (isFp && fadeStart > peakAt + 0.02) {
        const dropAt = Math.min(fadeStart - 0.003, peakAt + 0.065);
        noteGain.gain.exponentialRampToValueAtTime(Math.max(0.02, level * 0.34), dropAt);
        noteGain.gain.setValueAtTime(Math.max(0.02, level * 0.34), fadeStart);
      } else {
        noteGain.gain.setValueAtTime(level, fadeStart);
      }
    } else {
      const peakAt = Math.min(fadeStart - 0.003, when + 0.0018);
      noteGain.gain.setValueAtTime(0.0005, when);
      noteGain.gain.linearRampToValueAtTime(level, peakAt);
      if (isFp && fadeStart > peakAt + 0.02) {
        const dropAt = Math.min(fadeStart - 0.003, peakAt + 0.065);
        noteGain.gain.exponentialRampToValueAtTime(Math.max(0.02, level * 0.34), dropAt);
        noteGain.gain.setValueAtTime(Math.max(0.02, level * 0.34), fadeStart);
      } else {
        noteGain.gain.setValueAtTime(level, fadeStart);
      }
    }
    noteGain.gain.exponentialRampToValueAtTime(0.0008, fadeEnd);

    let postNode: AudioNode = src;
    if (note.hammerOn) {
      const hammerLp = ctx.createBiquadFilter();
      hammerLp.type = 'lowpass';
      hammerLp.frequency.setValueAtTime(clampFreq(ctx, 2450, 2450), when);
      postNode.connect(hammerLp);
      postNode = hammerLp;
      createdNodes.push(hammerLp);

      // Soft finger-to-fretboard hammer thump
      const hOsc = ctx.createOscillator();
      hOsc.type = 'sine';
      hOsc.frequency.setValueAtTime(145, when);
      hOsc.frequency.exponentialRampToValueAtTime(75, when + 0.018);
      const hGain = ctx.createGain();
      hGain.gain.setValueAtTime(0.11 * humanVel, when);
      hGain.gain.exponentialRampToValueAtTime(0.001, when + 0.022);
      hOsc.connect(hGain);
      hGain.connect(dest);
      hOsc.start(when);
      hOsc.stop(when + 0.026);
      createdNodes.push(hOsc, hGain);
    } else if (note.pullOff) {
      const pullLp = ctx.createBiquadFilter();
      pullLp.type = 'lowpass';
      pullLp.frequency.setValueAtTime(clampFreq(ctx, 3250, 3250), when);
      postNode.connect(pullLp);
      postNode = pullLp;
      createdNodes.push(pullLp);

      // Crisp left-hand finger snap on string release
      const pNoise = ctx.createBufferSource();
      pNoise.buffer = noiseBuffer;
      const pBp = ctx.createBiquadFilter();
      pBp.type = 'bandpass';
      pBp.frequency.setValueAtTime(clampFreq(ctx, 2750, 2750), when);
      pBp.Q.value = 1.8;
      const pGain = ctx.createGain();
      pGain.gain.setValueAtTime(0.18 * humanVel, when);
      pGain.gain.exponentialRampToValueAtTime(0.001, when + 0.012);
      pNoise.connect(pBp);
      pBp.connect(pGain);
      pGain.connect(dest);
      pNoise.start(when);
      pNoise.stop(when + 0.016);
      createdNodes.push(pNoise, pBp, pGain);
    }

    if (note.ghost) {
      const ghostShelf = ctx.createBiquadFilter();
      ghostShelf.type = 'highshelf';
      ghostShelf.frequency.setValueAtTime(clampFreq(ctx, 2100, 2100), when);
      ghostShelf.gain.value = -5.5;
      postNode.connect(ghostShelf);
      postNode = ghostShelf;
      createdNodes.push(ghostShelf);
    }

    if (note.accent || note.heavyAccent) {
      const accBoost = ctx.createBiquadFilter();
      accBoost.type = 'peaking';
      accBoost.frequency.value = clampFreq(ctx, note.heavyAccent ? 2500 : 2200, 2200);
      accBoost.Q.value = 1.1;
      accBoost.gain.value = note.heavyAccent ? 3.0 : 1.8;
      postNode.connect(accBoost);
      postNode = accBoost;
      createdNodes.push(accBoost);
    }

    if (note.pinchHarmonic || note.slap || note.pop || note.tap || note.pickStroke) {
      const fxFilter = ctx.createBiquadFilter();
      fxFilter.type = 'peaking';
      fxFilter.frequency.value = clampFreq(
        ctx,
        note.pinchHarmonic
          ? Math.min(5400, midiToFreq(midi) * 4.2)
          : note.pop
          ? 3000
          : note.tap
          ? 2400
          : note.slap
          ? 1850
          : note.pickStroke === 'up'
          ? 3000
          : 340,
        2200
      );
      fxFilter.Q.value = note.pinchHarmonic ? 4.8 : 1.3;
      fxFilter.gain.value = note.pinchHarmonic
        ? 9.5
        : note.pop
        ? 6.2
        : note.tap
        ? 4.6
        : note.slap
        ? 5.2
        : note.pickStroke === 'up'
        ? 2.2
        : 2.0;
      postNode.connect(fxFilter);
      postNode = fxFilter;
      createdNodes.push(fxFilter);

      if (note.pickStroke === 'down') {
        const downWarm = ctx.createBiquadFilter();
        downWarm.type = 'highshelf';
        downWarm.frequency.value = clampFreq(ctx, 3500, 3500);
        downWarm.gain.value = -2.0;
        postNode.connect(downWarm);
        postNode = downWarm;
        createdNodes.push(downWarm);
      }
    }

    if (note.pinchHarmonic) {
      const squealOsc = ctx.createOscillator();
      squealOsc.type = 'triangle';
      const squealHz = Math.min(6200, midiToFreq(midi + 19));
      squealOsc.frequency.setValueAtTime(squealHz, when);
      if (note.wideVibrato || note.vibrato) {
        const sVib = ctx.createOscillator();
        const sDepth = ctx.createGain();
        sVib.frequency.value = note.wideVibrato ? 4.3 : 5.6;
        sDepth.gain.value = note.wideVibrato ? 80 : 38;
        sVib.connect(sDepth);
        sDepth.connect(squealOsc.detune);
        sVib.start(when + 0.03);
        sVib.stop(fadeEnd + 0.02);
        createdNodes.push(sVib, sDepth);
      }
      const squealGain = ctx.createGain();
      const squealDur = Math.min(sustainSec, 0.7);
      squealGain.gain.setValueAtTime(0.001, when);
      squealGain.gain.linearRampToValueAtTime(0.24 * humanVel, when + 0.014);
      squealGain.gain.exponentialRampToValueAtTime(0.0008, when + Math.max(0.06, squealDur));
      squealOsc.connect(squealGain);
      squealGain.connect(dest);
      squealOsc.start(when);
      squealOsc.stop(when + Math.max(0.07, squealDur) + 0.02);
      createdNodes.push(squealOsc, squealGain);
    }

    if (note.tap) {
      const tapOsc = ctx.createOscillator();
      tapOsc.type = 'sine';
      tapOsc.frequency.setValueAtTime(215, when);
      tapOsc.frequency.exponentialRampToValueAtTime(105, when + 0.015);
      const tapG = ctx.createGain();
      tapG.gain.setValueAtTime(0.22 * humanVel, when);
      tapG.gain.exponentialRampToValueAtTime(0.001, when + 0.022);
      tapOsc.connect(tapG);
      tapG.connect(dest);
      tapOsc.start(when);
      tapOsc.stop(when + 0.028);
      createdNodes.push(tapOsc, tapG);
    }

    if (note.pop) {
      const popNoise = ctx.createBufferSource();
      popNoise.buffer = noiseBuffer;
      const popBp = ctx.createBiquadFilter();
      popBp.type = 'bandpass';
      popBp.frequency.setValueAtTime(clampFreq(ctx, 3400, 3400), when);
      popBp.Q.value = 1.9;
      const popG = ctx.createGain();
      popG.gain.setValueAtTime(0.32 * humanVel, when);
      popG.gain.exponentialRampToValueAtTime(0.001, when + 0.016);
      popNoise.connect(popBp);
      popBp.connect(popG);
      popG.connect(dest);
      popNoise.start(when);
      popNoise.stop(when + 0.02);
      createdNodes.push(popNoise, popBp, popG);
    }

    if (note.slap) {
      const slapThump = ctx.createOscillator();
      slapThump.type = 'sine';
      slapThump.frequency.setValueAtTime(125, when);
      slapThump.frequency.exponentialRampToValueAtTime(50, when + 0.055);
      const slapG = ctx.createGain();
      slapG.gain.setValueAtTime(0.34 * humanVel, when);
      slapG.gain.exponentialRampToValueAtTime(0.001, when + 0.075);
      slapThump.connect(slapG);
      slapG.connect(dest);
      slapThump.start(when);
      slapThump.stop(when + 0.08);
      createdNodes.push(slapThump, slapG);
    }

    if (note.palmMute && bankZone) {
      const pmFilter = ctx.createBiquadFilter();
      pmFilter.type = 'lowpass';
      pmFilter.frequency.setValueAtTime(clampFreq(ctx, 760, 760), when);
      postNode.connect(pmFilter);
      postNode = pmFilter;
      createdNodes.push(pmFilter);
    }

    if (note.tremolo && sustainSec > 0.06) {
      const tremGain = ctx.createGain();
      tremGain.gain.setValueAtTime(1.0, when);
      const step = 0.072; // ~13.9 Hz crisp alternate tremolo picking strokes
      let t = when;
      while (t < fadeEnd - 0.012) {
        const atk = Math.min(fadeEnd, t + 0.005);
        const dip = Math.min(fadeEnd, t + step * 0.85);
        tremGain.gain.linearRampToValueAtTime(1.0, atk);
        tremGain.gain.exponentialRampToValueAtTime(0.24, dip);
        t += step;
      }
      postNode.connect(tremGain);
      postNode = tremGain;
      createdNodes.push(tremGain);
    }

    postNode.connect(noteGain);
    noteGain.connect(dest);

    const stopAt = fadeEnd + 0.025;
    if (isLoopedBank) {
      src.start(when, 0, Math.max(0.06, sustainSec) + 0.025);
    } else {
      const playSliceDur = Math.max(0.06, (sustainSec + 0.025) * basePitchRate);
      src.start(when, bufferOffset, Math.min(stringBuffer.duration - bufferOffset, playSliceDur));
    }
    this.scheduleAudioCleanup(ctx, src, createdNodes, stopAt);

    if (trackMonophonicString && ctx === this.ctx) {
      this.activeStringVoices.set(voiceKey, {
        src,
        gain: noteGain,
        startTime: when,
        fadeStart,
        fadeEnd,
        endTime: stopAt,
        level,
      });
    }
  }

  /**
   * Custom AI Waveguide + Modal/Inharmonic/Sub/Shimmer Synthesizer
   * Completely independent of any preset or MIDI instrument buffer.
   */
  private getOrSynthesizeCustomBuffer(
    ctx: BaseAudioContext,
    track: TabTrack,
    cs: AiCustomSynthProfile,
    midi: number,
    palmMute: boolean,
    harmonic: boolean
  ): AudioBuffer {
    const tone = this.getEffectiveTrackTone(track);
    const bank = track.soundBankId ? this.soundBanksMap.get(track.soundBankId) : undefined;
    const bankChar = bank?.kind === 'builtin_character' ? bank.characterMode : 'studio_hd';
    const brightBucket = Math.round(tone.brightness / 25) * 25;
    const cacheKey = `${ctx.sampleRate}_custom_${cs.id}_${bankChar}_${midi}_${brightBucket}_${palmMute ? 1 : 0}_${harmonic ? 1 : 0}`;
    const cache = this.getBufferCacheForContext(ctx);
    const cached = cache.get(cacheKey);
    if (cached) return cached;

    const sampleRate = ctx.sampleRate;
    const effectiveMidi = harmonic ? midi + 12 : midi;
    const f0 = Math.max(30, Math.min(2400, midiToFreq(effectiveMidi)));
    const targetSustain = palmMute ? 0.34 : Math.max(0.5, Math.min(3.4, finite(cs.sustainSec, 1.9)));
    const durationSec = palmMute ? 0.36 : Math.min(3.5, targetSustain + 0.45);
    const totalSamples = Math.floor(sampleRate * durationSec);

    const buffer = ctx.createBuffer(1, totalSamples, sampleRate);
    const out = buffer.getChannelData(0);

    const brightNorm = tone.brightness / 100;
    const baseG = palmMute
      ? 0.56
      : Math.max(0.08, Math.min(0.65, finite(cs.loopDamping, 0.36) - brightNorm * 0.1));
    const pitchScale = Math.max(0.22, Math.min(1.0, 260 / Math.max(70, f0)));
    const lpCoeff = Math.max(0.08, Math.min(0.64, baseG * pitchScale));

    const lpPhaseDelay = lpCoeff / (1 - lpCoeff);
    const totalPeriodSamples = sampleRate / f0 - lpPhaseDelay;
    let delayInt = Math.max(4, Math.floor(totalPeriodSamples));
    let frac = totalPeriodSamples - delayInt;
    if (frac < 0.25 && delayInt > 4) {
      delayInt -= 1;
      frac += 1;
    }
    const allpassCoeff = (1 - frac) / (1 + frac);
    const delayLine = new Float32Array(delayInt);

    const weights =
      Array.isArray(cs.harmonicWeights) && cs.harmonicWeights.length > 0
        ? cs.harmonicWeights
        : [1, 0.6, 0.4, 0.25, 0.18, 0.12, 0.08, 0.05];
    const pluckPos = Math.max(0.05, Math.min(0.48, finite(cs.pluckPosition, 0.18)));
    const maxHarm = Math.min(28, Math.floor((sampleRate * 0.38) / f0));
    const twoPiOverN = (2 * Math.PI) / delayInt;

    for (let h = 1; h <= maxHarm; h++) {
      if (harmonic && h > 3) continue;
      const wIdx = Math.min(weights.length - 1, h - 1);
      const customW = Math.max(0, Math.min(1.5, finite(weights[wIdx], 1 / h)));
      const pluckShape = harmonic ? (h === 1 ? 1.0 : h === 2 ? 0.35 : 0.14) : Math.sin(Math.PI * h * pluckPos);
      const amp = harmonic ? pluckShape : customW * (0.45 + 0.55 * Math.abs(pluckShape));
      if (Math.abs(amp) < 0.002) continue;
      const phase = h * 0.72;
      const theta = twoPiOverN * h;
      const dSin = Math.sin(theta);
      const dCos = Math.cos(theta);
      let sinV = Math.sin(phase);
      let cosV = Math.cos(phase);
      for (let i = 0; i < delayInt; i++) {
        delayLine[i] += amp * sinV;
        const nextSin = sinV * dCos + cosV * dSin;
        cosV = cosV * dCos - sinV * dSin;
        sinV = nextSin;
      }
    }

    const noiseAmt = harmonic ? 0.01 : palmMute ? 0.12 : 0.04 + (tone.pickAttack / 100) * 0.11;
    let smoothN = 0;
    let nMean = 0;
    const noiseLayer = new Float32Array(delayInt);
    for (let i = 0; i < delayInt; i++) {
      smoothN = smoothN * 0.65 + (Math.random() * 2 - 1) * 0.35;
      noiseLayer[i] = smoothN;
      nMean += smoothN;
    }
    nMean /= delayInt;
    for (let i = 0; i < delayInt; i++) {
      delayLine[i] += (noiseLayer[i] - nMean) * noiseAmt;
    }

    const loopLoss = Math.exp(-3.2 / (Math.max(0.16, targetSustain) * f0));
    const clampedLoss = Math.max(0.955, Math.min(0.9995, loopLoss));

    let ptr = 0;
    let lpState = delayLine[delayInt - 1] * 0.5;
    let apPrevIn = 0;
    let apPrevOut = 0;

    const attackSamples = Math.min(
      totalSamples,
      Math.max(70, Math.floor((Math.max(1.5, finite(cs.attackMs, 4)) / 1000) * sampleRate))
    );
    const subMix = Math.max(0, Math.min(1, finite(cs.subOctaveMix, 0) / 100)) * 0.45;
    const shimmerMix = Math.max(0, Math.min(1, finite(cs.shimmerOctaveMix, 0) / 100)) * 0.32;
    const inharmNorm = Math.max(0, Math.min(1, finite(cs.inharmonicity, 0) / 100));
    const detuneNorm = Math.max(0, Math.min(1, finite(cs.detuneCents, 0) / 100));

    const omegaSub = (2 * Math.PI * (f0 * 0.5)) / sampleRate;
    const omegaShim = (2 * Math.PI * (f0 * 2.0 * (1 + inharmNorm * 0.015))) / sampleRate;
    const omegaDet = (2 * Math.PI * (f0 * Math.pow(2, (cs.detuneCents || 8) / 1200))) / sampleRate;
    const omegaModal = (2 * Math.PI * (f0 * (2.41 + inharmNorm * 1.15))) / sampleRate;

    let sumSq = 0;
    const rmsWindow = Math.min(totalSamples, Math.floor(sampleRate * 0.32));

    for (let i = 0; i < totalSamples; i++) {
      const cur = delayLine[ptr];
      const lpOut = (1 - lpCoeff) * cur + lpCoeff * lpState;
      lpState = lpOut;
      const apOut = allpassCoeff * (lpOut - apPrevOut) + apPrevIn;
      apPrevIn = lpOut;
      apPrevOut = apOut;
      delayLine[ptr] = apOut * clampedLoss;
      ptr++;
      if (ptr >= delayInt) ptr = 0;

      const tSec = i / sampleRate;
      const layerEnv = Math.exp(-tSec / Math.max(0.25, targetSustain * 0.72));

      let sample = apOut;
      if (subMix > 0.01) {
        sample += Math.sin(omegaSub * i) * subMix * layerEnv;
      }
      if (shimmerMix > 0.01) {
        sample += Math.sin(omegaShim * i) * shimmerMix * layerEnv;
      }
      if (cs.synthEngine === 'hybrid_layered' || detuneNorm > 0.02) {
        const blend = cs.synthEngine === 'hybrid_layered' ? 0.24 : 0.14;
        sample += Math.sin(omegaDet * i) * blend * layerEnv;
      }
      if (inharmNorm > 0.06) {
        const modalEnv = Math.exp(-tSec / Math.max(0.18, targetSustain * 0.42));
        sample += Math.sin(omegaModal * i) * (inharmNorm * 0.26) * modalEnv;
      }

      if (i < attackSamples) {
        sample *= i / attackSamples;
      }

      out[i] = sample;
      if (i < rmsWindow) {
        sumSq += sample * sample;
      }
    }

    // DC-blocker on custom waveguide buffers + RMS normalize
    let dcXPrev = 0;
    let dcYPrev = 0;
    const dcR = 0.996;
    sumSq = 0;
    for (let i = 0; i < totalSamples; i++) {
      const x = out[i];
      const y = x - dcXPrev + dcR * dcYPrev;
      dcXPrev = x;
      dcYPrev = y;
      out[i] = y;
      if (i < rmsWindow) sumSq += y * y;
    }

    const rms = Math.sqrt(sumSq / Math.max(1, rmsWindow));
    const targetRms = 0.115;
    const normGain = Math.min(2.1, targetRms / Math.max(0.015, rms));
    const fadeLen = Math.min(1600, Math.floor(totalSamples * 0.1));

    for (let i = 0; i < totalSamples; i++) {
      let s = out[i] * normGain;
      if (s > 0.72 || s < -0.72) s = Math.tanh(s);
      if (i > totalSamples - fadeLen) {
        s *= (totalSamples - i) / fadeLen;
      }
      out[i] = Number.isFinite(s) ? Math.max(-1.2, Math.min(1.2, s)) : 0;
    }

    if (cache.size > 640) {
      const firstKey = cache.keys().next().value;
      if (firstKey) cache.delete(firstKey);
    }
    cache.set(cacheKey, buffer);

    return buffer;
  }

  private triggerAnalogOscVoice(
    ctx: BaseAudioContext,
    dest: AudioNode,
    midi: number,
    vel: number,
    when: number,
    durationSec: number,
    tone: DspToneConfig,
    cs: AiCustomSynthProfile,
    note: TabNote,
    isFp = false,
    slideStartRatio?: number
  ) {
    const effMidi = midi + getHarmonicSemitoneOffset(note);
    const freq = midiToFreq(effMidi);
    const sustain = Math.max(
      0.045,
      note.staccato
        ? Math.min(0.11, Math.max(0.06, durationSec * 0.4))
        : note.palmMute
        ? Math.min(0.22, Math.max(0.12, durationSec * 0.52))
        : Math.max(durationSec * (note.letRing ? 2.0 : 1.15), Math.min(3.8, finite(cs.sustainSec, 1.4)))
    );
    const attackSec = Math.min(sustain * 0.75, Math.max(0.004, Math.min(0.45, finite(cs.attackMs, 16) / 1000)));

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    const peakCut = clampFreq(ctx, note.palmMute ? 760 : 1200 + (finite(tone.brightness, 55) / 100) * 5200, 3200);
    filter.frequency.setValueAtTime(peakCut, when);
    filter.frequency.exponentialRampToValueAtTime(clampFreq(ctx, Math.max(320, peakCut * 0.42), 1200), when + sustain);
    filter.Q.value = Math.max(0.4, Math.min(12, 1.6 + (finite(tone.bodyResonance, 50) / 100) * 2.4));

    const gain = ctx.createGain();
    const nodes: AudioScheduledSourceNode[] = [];
    const extraNodes: AudioNode[] = [filter, gain];
    const pitchTargets: AudioParam[] = [];
    const detuneTargets: AudioParam[] = [];
    const det = Math.max(2, finite(cs.detuneCents, 12));
    [-det, 0, det].forEach((cents, idx) => {
      const osc = ctx.createOscillator();
      osc.type = idx === 1 ? cs.waveform || 'sawtooth' : cs.waveform === 'square' ? 'sawtooth' : cs.waveform || 'triangle';
      osc.frequency.setValueAtTime(freq, when);
      osc.detune.value = cents;
      osc.connect(filter);
      osc.start(when);
      osc.stop(when + sustain + 0.05);
      nodes.push(osc);
      extraNodes.push(osc);
      if (idx === 1) pitchTargets.push(osc.frequency);
      detuneTargets.push(osc.detune);
    });

    if (cs.subOctaveMix > 8) {
      const subOsc = ctx.createOscillator();
      const subGain = ctx.createGain();
      subOsc.type = 'triangle';
      subOsc.frequency.setValueAtTime(Math.max(20, freq * 0.5), when);
      subGain.gain.value = (cs.subOctaveMix / 100) * 0.55;
      subOsc.connect(subGain);
      subGain.connect(filter);
      subOsc.start(when);
      subOsc.stop(when + sustain + 0.05);
      nodes.push(subOsc);
      extraNodes.push(subOsc, subGain);
    }

    if (cs.shimmerOctaveMix > 10) {
      const shimOsc = ctx.createOscillator();
      const shimGain = ctx.createGain();
      shimOsc.type = 'sine';
      shimOsc.frequency.setValueAtTime(Math.min(18000, freq * 2), when);
      shimGain.gain.value = (cs.shimmerOctaveMix / 100) * 0.35;
      shimOsc.connect(shimGain);
      shimGain.connect(filter);
      shimOsc.start(when);
      shimOsc.stop(when + sustain + 0.05);
      nodes.push(shimOsc);
      extraNodes.push(shimOsc, shimGain);
    }

    this.applyOscExpression(ctx, pitchTargets, detuneTargets, freq, note, when, sustain, gain, vel * 0.36, attackSec, isFp, extraNodes, slideStartRatio);
    filter.connect(gain);
    gain.connect(dest);
    this.registerActiveSynthVoice(ctx, gain, nodes, when + sustain + 0.05);
    this.scheduleAudioCleanup(ctx, nodes[0], extraNodes, when + sustain + 0.05);
  }

  private registerActiveSynthVoice(
    ctx: BaseAudioContext,
    gain: GainNode,
    nodes: AudioScheduledSourceNode[],
    endTime: number
  ) {
    if (ctx !== this.ctx) return;
    if (this.activeSynthVoices.length > 48) {
      const now = ctx.currentTime;
      this.activeSynthVoices = this.activeSynthVoices.filter((v) => v.endTime > now);
    }
    this.activeSynthVoices.push({ gain, nodes, endTime });
  }

  private triggerFmBellVoice(
    ctx: BaseAudioContext,
    dest: AudioNode,
    midi: number,
    vel: number,
    when: number,
    durationSec: number,
    tone: DspToneConfig,
    cs: AiCustomSynthProfile,
    note: TabNote,
    isFp = false,
    slideStartRatio?: number
  ) {
    const effMidi = midi + getHarmonicSemitoneOffset(note);
    const freq = midiToFreq(effMidi);
    const sustain = Math.max(
      0.045,
      note.staccato
        ? Math.min(0.11, Math.max(0.06, durationSec * 0.4))
        : note.palmMute
        ? Math.min(0.22, Math.max(0.12, durationSec * 0.52))
        : Math.max(durationSec * (note.letRing ? 2.0 : 1.35), Math.min(4.0, finite(cs.sustainSec, 1.9)))
    );
    const attackSec = Math.min(sustain * 0.75, Math.max(0.004, Math.min(0.45, finite(cs.attackMs, 24) / 1000)));
    const inharm = Math.max(0, Math.min(1, finite(cs.inharmonicity, 38) / 100));

    const carrier = ctx.createOscillator();
    carrier.type = cs.waveform === 'square' ? 'triangle' : cs.waveform || 'sine';
    carrier.frequency.setValueAtTime(freq, when);

    const mod = ctx.createOscillator();
    mod.type = 'sine';
    const modRatio = 1 + inharm * 2.414;
    mod.frequency.setValueAtTime(Math.min(18000, freq * modRatio), when);

    const modGain = ctx.createGain();
    const modDepth = Math.max(12, freq * (0.45 + (finite(tone.brightness, 55) / 100) * 2.2 + inharm * 1.4));
    modGain.gain.setValueAtTime(modDepth, when);
    modGain.gain.exponentialRampToValueAtTime(Math.max(8, modDepth * 0.14), when + Math.max(0.02, sustain * 0.8));

    const voiceGain = ctx.createGain();
    const pmFilter = ctx.createBiquadFilter();
    pmFilter.type = 'lowpass';
    pmFilter.frequency.setValueAtTime(clampFreq(ctx, note.palmMute ? 760 : 14000, 14000), when);

    mod.connect(modGain);
    modGain.connect(carrier.frequency);
    carrier.connect(pmFilter);
    pmFilter.connect(voiceGain);

    const nodes: AudioScheduledSourceNode[] = [mod, carrier];
    const extraNodes: AudioNode[] = [mod, modGain, carrier, pmFilter, voiceGain];

    if (cs.subOctaveMix > 10) {
      const subOsc = ctx.createOscillator();
      const subGain = ctx.createGain();
      subOsc.type = 'sine';
      subOsc.frequency.setValueAtTime(Math.max(20, freq * 0.5), when);
      subGain.gain.value = (cs.subOctaveMix / 100) * 0.42;
      subOsc.connect(subGain);
      subGain.connect(pmFilter);
      subOsc.start(when);
      subOsc.stop(when + sustain + 0.05);
      nodes.push(subOsc);
      extraNodes.push(subOsc, subGain);
    }

    if (cs.shimmerOctaveMix > 10) {
      const shimOsc = ctx.createOscillator();
      const shimGain = ctx.createGain();
      shimOsc.type = 'sine';
      shimOsc.frequency.setValueAtTime(Math.min(18000, freq * 2 * (1 + inharm * 0.01)), when);
      shimGain.gain.value = (cs.shimmerOctaveMix / 100) * 0.34;
      shimOsc.connect(shimGain);
      shimGain.connect(pmFilter);
      shimOsc.start(when);
      shimOsc.stop(when + sustain + 0.05);
      nodes.push(shimOsc);
      extraNodes.push(shimOsc, shimGain);
    }

    this.applyOscExpression(ctx, [carrier.frequency], [carrier.detune], freq, note, when, sustain, voiceGain, vel * 0.34, attackSec, isFp, extraNodes, slideStartRatio);
    voiceGain.connect(dest);
    mod.start(when);
    carrier.start(when);
    mod.stop(when + sustain + 0.05);
    carrier.stop(when + sustain + 0.05);
    this.registerActiveSynthVoice(ctx, voiceGain, nodes, when + sustain + 0.05);
    this.scheduleAudioCleanup(ctx, carrier, extraNodes, when + sustain + 0.05);
  }

  private triggerBowedStringVoice(
    ctx: BaseAudioContext,
    dest: AudioNode,
    midi: number,
    vel: number,
    when: number,
    durationSec: number,
    tone: DspToneConfig,
    cs: AiCustomSynthProfile,
    note: TabNote,
    isFp = false,
    slideStartRatio?: number
  ) {
    const effMidi = midi + getHarmonicSemitoneOffset(note);
    const freq = midiToFreq(effMidi);
    const sustain = Math.max(
      0.06,
      note.staccato
        ? Math.min(0.12, Math.max(0.07, durationSec * 0.42))
        : note.palmMute
        ? Math.min(0.24, Math.max(0.12, durationSec * 0.55))
        : Math.max(durationSec * (note.letRing ? 2.0 : 1.4), Math.min(4.2, finite(cs.sustainSec, 2.2)))
    );
    const attackSec = Math.min(sustain * 0.65, Math.max(0.015, Math.min(0.45, finite(cs.attackMs, 110) / 1000)));

    const bodyFilter = ctx.createBiquadFilter();
    bodyFilter.type = 'lowpass';
    const baseCut = clampFreq(ctx, note.palmMute ? 750 : 900 + (finite(tone.brightness, 55) / 100) * 3000, 2200);
    bodyFilter.frequency.setValueAtTime(clampFreq(ctx, baseCut * 0.55, 1100), when);
    bodyFilter.frequency.linearRampToValueAtTime(baseCut, when + attackSec);
    bodyFilter.frequency.exponentialRampToValueAtTime(clampFreq(ctx, baseCut * 0.48, 950), when + sustain);
    bodyFilter.Q.value = 1.8;

    const gain = ctx.createGain();
    const nodes: AudioScheduledSourceNode[] = [];
    const extraNodes: AudioNode[] = [bodyFilter, gain];
    const pitchTargets: AudioParam[] = [];
    const detuneTargets: AudioParam[] = [];
    const det = Math.max(4, finite(cs.detuneCents, 10));
    [-det, 0, det].forEach((cents, idx) => {
      const osc = ctx.createOscillator();
      osc.type = idx === 1 ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(freq, when);
      osc.detune.value = cents;
      osc.connect(bodyFilter);
      osc.start(when);
      osc.stop(when + sustain + 0.05);
      nodes.push(osc);
      extraNodes.push(osc);
      if (idx === 1) pitchTargets.push(osc.frequency);
      detuneTargets.push(osc.detune);
    });

    if (cs.subOctaveMix > 10) {
      const subOsc = ctx.createOscillator();
      const subGain = ctx.createGain();
      subOsc.type = 'sawtooth';
      subOsc.frequency.setValueAtTime(Math.max(20, freq * 0.5), when);
      subGain.gain.value = (cs.subOctaveMix / 100) * 0.38;
      subOsc.connect(subGain);
      subGain.connect(bodyFilter);
      subOsc.start(when);
      subOsc.stop(when + sustain + 0.05);
      nodes.push(subOsc);
      extraNodes.push(subOsc, subGain);
    }

    this.applyOscExpression(ctx, pitchTargets, detuneTargets, freq, note, when, sustain, gain, vel * 0.32, attackSec, isFp, extraNodes, slideStartRatio);
    bodyFilter.connect(gain);
    gain.connect(dest);
    this.registerActiveSynthVoice(ctx, gain, nodes, when + sustain + 0.05);
    this.scheduleAudioCleanup(ctx, nodes[0], extraNodes, when + sustain + 0.05);
  }

  private triggerSynthPadVoice(
    ctx: BaseAudioContext,
    dest: AudioNode,
    midi: number,
    vel: number,
    when: number,
    durationSec: number,
    tone: DspToneConfig,
    note: TabNote,
    isFp = false,
    slideStartRatio?: number
  ) {
    const effMidi = midi + getHarmonicSemitoneOffset(note);
    const freq = midiToFreq(effMidi);
    const sustain = Math.max(
      0.06,
      note.staccato
        ? Math.min(0.12, Math.max(0.07, durationSec * 0.42))
        : note.palmMute
        ? Math.min(0.24, Math.max(0.12, durationSec * 0.55))
        : Math.max(durationSec * (note.letRing ? 2.0 : 1.15), 0.75)
    );
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(
      clampFreq(ctx, note.palmMute ? 800 : 1100 + (finite(tone.brightness, 55) / 100) * 2400, 2200),
      when
    );

    const gain = ctx.createGain();
    const nodes: AudioScheduledSourceNode[] = [];
    const extraNodes: AudioNode[] = [filter, gain];
    const pitchTargets: AudioParam[] = [];
    const detuneTargets: AudioParam[] = [];
    [-6, 0, 6].forEach((detuneCents, idx) => {
      const osc = ctx.createOscillator();
      osc.type = idx === 1 ? 'triangle' : 'sawtooth';
      osc.frequency.setValueAtTime(freq, when);
      osc.detune.value = detuneCents;
      osc.connect(filter);
      osc.start(when);
      osc.stop(when + sustain + 0.04);
      nodes.push(osc);
      extraNodes.push(osc);
      if (idx === 1) pitchTargets.push(osc.frequency);
      detuneTargets.push(osc.detune);
    });

    this.applyOscExpression(ctx, pitchTargets, detuneTargets, freq, note, when, sustain, gain, vel * 0.3, 0.055, isFp, extraNodes, slideStartRatio);
    filter.connect(gain);
    gain.connect(dest);
    this.registerActiveSynthVoice(ctx, gain, nodes, when + sustain + 0.04);
    this.scheduleAudioCleanup(ctx, nodes[0], extraNodes, when + sustain + 0.04);
  }

  private triggerDrumVoice(
    ctx: BaseAudioContext,
    dest: AudioNode,
    noiseBuffer: AudioBuffer,
    midiNote: number,
    velocity: number,
    when: number,
    accent?: boolean
  ) {
    const vel = Math.min(1, Math.max(0.05, ((finite(velocity, 100)) / 127) * (accent ? 1.12 : 1)));

    if (midiNote === 36 || midiNote === 35) {
      const sub = ctx.createOscillator();
      const subGain = ctx.createGain();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(142, when);
      sub.frequency.exponentialRampToValueAtTime(46, when + 0.052);
      subGain.gain.setValueAtTime(0.64 * vel, when);
      subGain.gain.exponentialRampToValueAtTime(0.001, when + 0.24);
      sub.connect(subGain);
      subGain.connect(dest);
      sub.start(when);
      sub.stop(when + 0.26);
      this.scheduleAudioCleanup(ctx, sub, [sub, subGain], when + 0.26);

      const beater = ctx.createBufferSource();
      beater.buffer = noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(clampFreq(ctx, 2600, 2600), when);
      bp.Q.value = 1.6;
      const bg = ctx.createGain();
      bg.gain.setValueAtTime(0.16 * vel, when);
      bg.gain.exponentialRampToValueAtTime(0.001, when + 0.011);
      beater.connect(bp);
      bp.connect(bg);
      bg.connect(dest);
      beater.start(when);
      beater.stop(when + 0.016);
      this.scheduleAudioCleanup(ctx, beater, [beater, bp, bg], when + 0.016);
      return;
    }

    if (midiNote === 37 || midiNote === 38 || midiNote === 40) {
      const body = ctx.createOscillator();
      const bodyGain = ctx.createGain();
      body.type = 'triangle';
      body.frequency.setValueAtTime(188, when);
      body.frequency.exponentialRampToValueAtTime(132, when + 0.048);
      bodyGain.gain.setValueAtTime(0.36 * vel, when);
      bodyGain.gain.exponentialRampToValueAtTime(0.001, when + 0.11);
      body.connect(bodyGain);
      bodyGain.connect(dest);
      body.start(when);
      body.stop(when + 0.13);

      const shell = ctx.createOscillator();
      const shellGain = ctx.createGain();
      shell.type = 'sine';
      shell.frequency.setValueAtTime(322, when);
      shellGain.gain.setValueAtTime(0.18 * vel, when);
      shellGain.gain.exponentialRampToValueAtTime(0.001, when + 0.08);
      shell.connect(shellGain);
      shellGain.connect(dest);
      shell.start(when);
      shell.stop(when + 0.09);

      const wires = ctx.createBufferSource();
      wires.buffer = noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(clampFreq(ctx, midiNote === 37 ? 2600 : 3200, 3000), when);
      bp.Q.value = 0.72;
      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime((midiNote === 37 ? 0.18 : 0.28) * vel, when);
      nGain.gain.exponentialRampToValueAtTime(0.001, when + (midiNote === 37 ? 0.05 : 0.14));
      wires.connect(bp);
      bp.connect(nGain);
      nGain.connect(dest);
      wires.start(when);
      wires.stop(when + 0.16);
      this.scheduleAudioCleanup(
        ctx,
        wires,
        [body, bodyGain, shell, shellGain, wires, bp, nGain],
        when + 0.16
      );
      return;
    }

    if (
      midiNote === 42 ||
      midiNote === 44 ||
      midiNote === 46 ||
      midiNote === 49 ||
      midiNote === 51 ||
      midiNote === 52 ||
      midiNote === 57
    ) {
      const isCrash = midiNote === 49 || midiNote === 57 || midiNote === 52;
      const isRide = midiNote === 51;
      const isOpen = midiNote === 46 || isRide;
      const dur = isCrash ? 0.92 : isOpen ? 0.34 : 0.058;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(clampFreq(ctx, isCrash ? 7400 : isRide ? 8200 : 9400, 8200), when);
      bp.Q.value = isCrash ? 0.95 : 1.35;

      const cymGain = ctx.createGain();
      cymGain.gain.setValueAtTime((isCrash ? 0.17 : 0.13) * vel, when);
      cymGain.gain.exponentialRampToValueAtTime(0.001, when + dur);

      const air = ctx.createBufferSource();
      air.buffer = noiseBuffer;
      air.connect(bp);
      bp.connect(cymGain);
      cymGain.connect(dest);
      air.start(when);
      air.stop(when + dur + 0.03);

      // Clean 6-partial bronze cluster strictly highpassed above 6.8kHz (avoids low square-wave buzz)
      const metalHp = ctx.createBiquadFilter();
      metalHp.type = 'highpass';
      metalHp.frequency.setValueAtTime(clampFreq(ctx, isCrash ? 6200 : 7600, 7000), when);
      const metalGain = ctx.createGain();
      metalGain.gain.setValueAtTime((isCrash ? 0.075 : isRide ? 0.07 : 0.05) * vel, when);
      metalGain.gain.exponentialRampToValueAtTime(0.0005, when + dur * 0.9);
      metalHp.connect(metalGain);
      metalGain.connect(dest);

      const ratios = isRide
        ? [240, 355, 512, 688]
        : isCrash
        ? [205.3, 304.4, 369.6, 522.7, 800.0]
        : [263, 392, 540, 818];
      const metalNodes: AudioNode[] = [air, bp, cymGain, metalHp, metalGain];
      for (const hz of ratios) {
        const osc = ctx.createOscillator();
        osc.type = 'square';
        osc.frequency.setValueAtTime(hz, when);
        osc.connect(metalHp);
        osc.start(when);
        osc.stop(when + dur + 0.02);
        metalNodes.push(osc);
      }

      this.scheduleAudioCleanup(ctx, air, metalNodes, when + dur + 0.03);
      return;
    }

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    const startHz = midiNote >= 48 ? 195 : midiNote >= 45 ? 148 : 112;
    osc.frequency.setValueAtTime(startHz, when);
    osc.frequency.exponentialRampToValueAtTime(startHz * 0.56, when + 0.13);
    gain.gain.setValueAtTime(0.46 * vel, when);
    gain.gain.exponentialRampToValueAtTime(0.001, when + 0.22);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(when);
    osc.stop(when + 0.24);

    const stick = ctx.createOscillator();
    const stickG = ctx.createGain();
    stick.type = 'triangle';
    stick.frequency.setValueAtTime(startHz * 3.1, when);
    stickG.gain.setValueAtTime(0.14 * vel, when);
    stickG.gain.exponentialRampToValueAtTime(0.001, when + 0.018);
    stick.connect(stickG);
    stickG.connect(dest);
    stick.start(when);
    stick.stop(when + 0.022);

    this.scheduleAudioCleanup(ctx, osc, [osc, gain, stick, stickG], when + 0.24);
  }

  private async renderSoftwareMixFallback(
    project: TabProject,
    compiled: CompiledTimeline,
    sampleRate: number,
    offlineCtx?: OfflineAudioContext,
    options?: { soloTrackIndex?: number }
  ): Promise<AudioBuffer> {
    const tailPad = compiled.globalCutoffSec !== null ? 0.25 : 1.8;
    const paddedSec = Math.min(360, Math.max(1.2, compiled.totalSec + tailPad));
    const totalSamples = Math.ceil(paddedSec * sampleRate);
    const left = new Float32Array(totalSamples);
    const right = new Float32Array(totalSamples);
    const anySolo = project.tracks.some((t) => t.solo);
    const hasSoloIndex = typeof options?.soloTrackIndex === 'number';
    const unisonEnabled = Boolean(project.unisonMixEnabled);

    const OfflineCtor =
      typeof OfflineAudioContext !== 'undefined'
        ? OfflineAudioContext
        : (globalThis as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
            .webkitOfflineAudioContext;

    const bufCtx: BaseAudioContext =
      offlineCtx ||
      (OfflineCtor
        ? new OfflineCtor(2, 64, sampleRate)
        : ({
            sampleRate,
            createBuffer(channels: number, length: number, sr: number) {
              const arrays = Array.from({ length: channels }, () => new Float32Array(length));
              return {
                numberOfChannels: channels,
                length,
                sampleRate: sr,
                duration: length / sr,
                getChannelData: (c: number) => arrays[c] || arrays[0],
              } as unknown as AudioBuffer;
            },
          } as unknown as BaseAudioContext));

    const len = compiled.trackEvents.length;
    let sliceStart = typeof performance !== 'undefined' ? performance.now() : Date.now();

    for (let i = 0; i < len; i++) {
      const ev = compiled.trackEvents[i];
      if (hasSoloIndex && ev.trackIndex !== options?.soloTrackIndex) continue;
      const track = project.tracks[ev.trackIndex];
      if (!track) continue;
      const isAudible = hasSoloIndex || (!track.muted && (!anySolo || track.solo));
      if (!isAudible) continue;

      const vol = computeEffectiveTrackGain(track, unisonEnabled) * 0.88;
      const trackCutoff = compiled.trackCutoffs[ev.trackIndex];
      const maxCutoffSample =
        trackCutoff !== undefined ? Math.min(totalSamples, Math.floor((0.03 + trackCutoff) * sampleRate)) : totalSamples;
      const fadeSamples = Math.floor(0.016 * sampleRate);

      const pan = Math.max(-1, Math.min(1, finite(track.pan, 0) / 100));
      const panL = Math.cos(((pan + 1) * Math.PI) / 4);
      const panR = Math.sin(((pan + 1) * Math.PI) / 4);
      const tone = this.getEffectiveTrackTone(track);
      const velMult = ev.velocityMultiplier ?? 1.0;

      const sortedNotes = [...ev.beat.notes].sort((a, b) =>
        ev.beat.brush === 'up' ? a.string - b.string : b.string - a.string
      );
      const stagger = ev.beat.brush ? 0.024 : 0.002;

      for (let nIdx = 0; nIdx < sortedNotes.length; nIdx++) {
        const note = sortedNotes[nIdx];
        if (ev.skipTiedStrings?.includes(note.string)) continue;
        const baseFallbackVel = (finite(note.velocity, 94) / 127) * 0.76 * (note.ghost ? 0.36 : 1.0);
        const accMult = note.heavyAccent ? 1.45 : note.accent ? 1.25 : 1.0;
        const vel = Math.max(0.12, Math.min(1.15, baseFallbackVel * accMult * velMult));
        const startSample = Math.max(0, Math.floor((0.03 + ev.timeSec + nIdx * stagger) * sampleRate));
        if (startSample >= maxCutoffSample) continue;

        if (track.instrument === 'drums') {
          const drumDur = note.fret === 49 || note.fret === 57 ? 0.75 : note.fret === 46 || note.fret === 51 ? 0.35 : 0.24;
          const drumLen = Math.min(maxCutoffSample - startSample, Math.floor(drumDur * sampleRate));
          const isKick = note.fret === 36 || note.fret === 35;
          const isSnare = note.fret === 37 || note.fret === 38 || note.fret === 40;
          for (let s = 0; s < drumLen; s++) {
            const t = s / sampleRate;
            let sample = 0;
            if (isKick) {
              const f = 45 + 85 * Math.exp(-t * 32);
              sample = Math.sin(2 * Math.PI * f * t) * Math.exp(-t * 11) * 0.85;
            } else if (isSnare) {
              sample = (Math.sin(2 * Math.PI * 185 * t) * 0.35 + (Math.random() * 2 - 1) * 0.55) * Math.exp(-t * 15);
            } else {
              sample = (Math.random() * 2 - 1) * 0.3 * Math.exp(-t * (note.fret === 49 ? 3.8 : 24));
            }
            const absIdx = startSample + s;
            const cutEnv =
              trackCutoff !== undefined && absIdx > maxCutoffSample - fadeSamples
                ? Math.max(0, (maxCutoffSample - absIdx) / Math.max(1, fadeSamples))
                : 1;
            const amp = sample * vel * vol * cutEnv;
            left[absIdx] += amp * panL;
            right[absIdx] += amp * panR;
          }
          continue;
        }

        if (note.dead) {
          const deadLen = Math.min(maxCutoffSample - startSample, Math.floor(0.055 * sampleRate));
          for (let s = 0; s < deadLen; s++) {
            const t = s / sampleRate;
            const chuck = ((Math.random() * 2 - 1) * 0.38 + Math.sin(2 * Math.PI * 155 * t) * 0.26) * Math.exp(-t * 48);
            const absIdx = startSample + s;
            const amp = chuck * vel * vol;
            left[absIdx] += amp * panL;
            right[absIdx] += amp * panR;
          }
          continue;
        }
        const capoOffset = finite(track.capo, 0);
        const openMidi = finite(track.tuning?.[note.string], 52);
        const midi = openMidi + capoOffset + finite(note.fret, 0);
        const harmOffset = getHarmonicSemitoneOffset(note);
        const harmTargetMidi = midi + harmOffset;
        const prevMidiSlide = ev.prevMidiByString?.[note.string];
        const cs = tone.customSynth;
        const isHarm = Boolean(note.harmonic || note.pinchHarmonic);
        const bankZone = resolveSoundBankZone(
          this.soundBanksMap,
          track.soundBankId,
          track.soundBankPreset,
          midi
        );
        const noteBuf = !bankZone
          ? cs
            ? this.getOrSynthesizeCustomBuffer(bufCtx, track, cs, note.harmonic ? harmTargetMidi - 12 : note.pinchHarmonic ? midi + 7 : midi, Boolean(note.palmMute), isHarm)
            : this.getOrSynthesizeStringBuffer(bufCtx, track, note.harmonic ? harmTargetMidi - 12 : note.pinchHarmonic ? midi + 7 : midi, Boolean(note.palmMute), isHarm)
          : null;
        const chan = bankZone ? bankZone.samples : noteBuf!.getChannelData(0);
        const bufSampleRate = bankZone ? bankZone.sampleRate : sampleRate;
        const basePitchRate = bankZone
          ? Math.pow(2, (harmTargetMidi - bankZone.rootMidi + (bankZone.fineTuneCents || 0) / 100) / 12)
          : 1.0;

        const totalNoteDur = ev.durationSec + (ev.tiedDurationByString?.[note.string] ?? 0);
        const targetDur = note.staccato
          ? Math.min(0.1, totalNoteDur * 0.38)
          : note.palmMute
          ? Math.min(0.22, totalNoteDur * 0.5)
          : totalNoteDur * (note.letRing ? 2.1 : 1.35);
        const cappedDur =
          ev.maxEndSec !== undefined ? Math.min(targetDur, Math.max(0.03, ev.maxEndSec - ev.timeSec)) : targetDur;
        const maxLen = Math.min(
          maxCutoffSample - startSample,
          Math.floor(Math.max(0.06, cappedDur) * sampleRate)
        );
        const driveGain = tone.drive > 25 ? 1 + (tone.drive / 100) * 1.4 : 1;
        const hasPitchMod = Boolean(note.bend || note.slide || note.slideIn || note.slideOut || note.whammy || note.trill || note.vibrato || note.wideVibrato);
        const isLoopedBank = Boolean(bankZone && (bankZone.loopMode === 1 || bankZone.loopMode === 3));

        let readPos = 0;
        const attackFadeSamples = Math.max(32, Math.floor(0.005 * sampleRate));
        for (let s = 0; s < maxLen; s++) {
          let rate = basePitchRate * (bufSampleRate / sampleRate);
          if (hasPitchMod) {
            const tSec = s / sampleRate;
            if (note.slide || note.slideIn) {
              const frac = Math.min(1, tSec / (note.slideIn ? 0.12 : 0.15));
              const startR = note.slideIn
                ? 0.794
                : prevMidiSlide !== undefined && prevMidiSlide !== midi
                ? Math.max(0.25, Math.min(4.0, Math.pow(2, (prevMidiSlide - midi) / 12)))
                : 0.891;
              rate *= startR * (1 - frac) + frac;
            }
            if (note.bend && note.bend > 0) {
              const frac = Math.min(1, Math.max(0, (tSec - 0.05) / 0.2));
              rate *= Math.pow(2, (note.bend * frac) / 12);
            }
            if (note.slideOut && tSec > cappedDur * 0.6) {
              const outFrac = Math.min(1, (tSec - cappedDur * 0.6) / Math.max(0.03, cappedDur * 0.4));
              rate *= 1 - outFrac * 0.25;
            }
            if (note.whammy) {
              const diveFrac = tSec < 0.16 ? tSec / 0.16 : Math.max(0, 1 - (tSec - 0.18) / 0.2);
              rate *= Math.pow(2, (-7 * Math.max(0, Math.min(1, diveFrac))) / 12);
            }
            if (note.trill) {
              const stepIdx = Math.floor(tSec / 0.068);
              rate *= stepIdx % 2 === 0 ? Math.pow(2, 2 / 12) : 1;
            } else if (note.wideVibrato || note.vibrato) {
              const cents = (note.wideVibrato ? 82 : 38) * Math.sin(2 * Math.PI * (note.wideVibrato ? 4.3 : 5.6) * tSec);
              rate *= Math.pow(2, cents / 1200);
            }
          }

          let idxPos = readPos;
          if (isLoopedBank && bankZone && bankZone.loopEnd > bankZone.loopStart + 16 && idxPos >= bankZone.loopEnd) {
            const loopLen = bankZone.loopEnd - bankZone.loopStart;
            idxPos = bankZone.loopStart + ((idxPos - bankZone.loopStart) % loopLen);
          }
          const idx0 = Math.floor(idxPos);
          if (idx0 >= chan.length - 1) break;
          const frac = idxPos - idx0;
          const rawSample = chan[idx0] * (1 - frac) + chan[idx0 + 1] * frac;
          readPos += rate;

          let v = rawSample * driveGain;
          if (driveGain > 1.15) v = Math.tanh(v);
          if (note.tremolo) {
            const phase = ((s / sampleRate) % 0.072) / 0.072;
            const trem = phase < 0.12 ? phase / 0.12 : Math.max(0.24, 1 - (phase - 0.12) * 0.85);
            v *= trem;
          }
          const atkEnv = s < attackFadeSamples ? s / attackFadeSamples : 1;
          const swellEnv = note.fadeIn ? Math.min(1, s / Math.max(1, Math.floor(0.35 * sampleRate))) : 1;
          const fpEnv = ev.dynamicMark === 'fp' && s > sampleRate * 0.065 ? 0.35 : 1;
          const env = s > maxLen - 600 ? (maxLen - s) / 600 : 1;
          const absIdx = startSample + s;
          const cutEnv =
            trackCutoff !== undefined && absIdx > maxCutoffSample - fadeSamples
              ? Math.max(0, (maxCutoffSample - absIdx) / Math.max(1, fadeSamples))
              : 1;
          const amp = v * atkEnv * swellEnv * fpEnv * env * cutEnv * vel * vol;
          left[absIdx] += amp * panL;
          right[absIdx] += amp * panR;
        }
      }

      const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (nowMs - sliceStart > 14) {
        await new Promise<void>((r) => window.setTimeout(r, 0));
        sliceStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
      }
    }

    // Soft master limiting
    for (let i = 0; i < totalSamples; i++) {
      const l = left[i];
      const r = right[i];
      left[i] = Math.abs(l) > 0.9 ? Math.tanh(l) * 0.96 : l;
      right[i] = Math.abs(r) > 0.9 ? Math.tanh(r) * 0.96 : r;
    }

    const outBuffer = bufCtx.createBuffer(2, totalSamples, sampleRate);
    outBuffer.getChannelData(0).set(left);
    outBuffer.getChannelData(1).set(right);
    return outBuffer;
  }

  public async renderProjectToAudioBuffer(
    project: TabProject,
    sampleRate = 44100,
    options?: { soloTrackIndex?: number }
  ): Promise<AudioBuffer> {
    const compiled = this.compileTimeline(project, true);
    const tailPad = compiled.globalCutoffSec !== null ? 0.3 : 2.0;
    const paddedSec = Math.min(360, Math.max(1.2, compiled.totalSec + tailPad));
    const OfflineCtor =
      typeof OfflineAudioContext !== 'undefined'
        ? OfflineAudioContext
        : (globalThis as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
            .webkitOfflineAudioContext;
    if (!OfflineCtor) {
      return this.renderSoftwareMixFallback(project, compiled, sampleRate, undefined, options);
    }
    const offlineCtx = new OfflineCtor(2, Math.ceil(paddedSec * sampleRate), sampleRate);
    const anySolo = project.tracks.some((t) => t.solo);
    const hasSoloIndex = typeof options?.soloTrackIndex === 'number';
    const unisonEnabled = Boolean(project.unisonMixEnabled);

    // Pre-synthesize string/custom buffers in async 12ms slices so UI never freezes during export
    let sliceStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
    for (let i = 0; i < compiled.trackEvents.length; i++) {
      const ev = compiled.trackEvents[i];
      if (hasSoloIndex && ev.trackIndex !== options?.soloTrackIndex) continue;
      const track = project.tracks[ev.trackIndex];
      if (!track || (!hasSoloIndex && (track.muted || (anySolo && !track.solo))) || track.instrument === 'drums') {
        continue;
      }
      const cs = track.tone?.customSynth;
      const needsBuffer =
        (!cs && track.instrument !== 'synth_pad') ||
        (cs && (cs.synthEngine === 'plucked_waveguide' || cs.synthEngine === 'hybrid_layered'));
      if (needsBuffer) {
        const capoOffset = finite(track.capo, 0);
        for (const note of ev.beat.notes) {
          if (note.dead) continue;
          const openMidi = finite(track.tuning?.[note.string], 52);
          const midi = openMidi + capoOffset + finite(note.fret, 0);
          const isHarm = Boolean(note.harmonic || note.pinchHarmonic);
          const harmTarget = midi + getHarmonicSemitoneOffset(note);
          const synthMidi = note.harmonic ? harmTarget - 12 : note.pinchHarmonic ? midi + 7 : midi;
          if (cs) {
            this.getOrSynthesizeCustomBuffer(offlineCtx, track, cs, synthMidi, Boolean(note.palmMute), isHarm);
          } else {
            this.getOrSynthesizeStringBuffer(offlineCtx, track, synthMidi, Boolean(note.palmMute), isHarm);
          }
        }
      }
      const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (nowMs - sliceStart > 12) {
        await new Promise<void>((r) => window.setTimeout(r, 0));
        sliceStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
      }
    }

    try {
      const { masterGain, reverbNode, noiseBuffer } = this.setupMasterGraph(offlineCtx);
      const offlineChains = new Map<string, GainNode>();
      project.tracks.forEach((track, tIdx) => {
        if (hasSoloIndex && tIdx !== options?.soloTrackIndex) return;
        const isAudible = hasSoloIndex || (!track.muted && (!anySolo || track.solo));
        if (!isAudible) return;
        const chain = this.buildTrackChain(
          offlineCtx,
          track,
          masterGain,
          reverbNode,
          anySolo,
          unisonEnabled,
          hasSoloIndex
        );
        const cutoffSec = compiled.trackCutoffs[tIdx];
        if (cutoffSec !== undefined) {
          this.applyCutoffRampToChain(
            chain,
            computeEffectiveTrackGain(track, unisonEnabled),
            0.04 + cutoffSec,
            0
          );
        }
        offlineChains.set(track.id, chain.input);
      });

      for (let i = 0; i < compiled.trackEvents.length; i++) {
        const ev = compiled.trackEvents[i];
        if (hasSoloIndex && ev.trackIndex !== options?.soloTrackIndex) continue;
        const track = project.tracks[ev.trackIndex];
        const input = track ? offlineChains.get(track.id) : null;
        if (!track || !input) continue;

        const sortedNotes = [...ev.beat.notes].sort((a, b) =>
          ev.beat.brush === 'up' ? a.string - b.string : b.string - a.string
        );
        const stagger = ev.beat.brush ? 0.024 : 0.002;
        const velBoost = ev.velocityMultiplier ?? 1.0;

        sortedNotes.forEach((note, idx) => {
          if (ev.skipTiedStrings?.includes(note.string)) return;
          const scaledNote =
            velBoost !== 1.0
              ? {
                  ...note,
                  velocity: Math.max(16, Math.min(127, Math.round((note.velocity ?? 94) * velBoost))),
                }
              : note;
          const maxAllowedDur =
            ev.maxEndSec !== undefined ? Math.max(0.025, ev.maxEndSec - ev.timeSec) : undefined;
          const totalNoteDur = ev.durationSec + (ev.tiedDurationByString?.[note.string] ?? 0);
          this.triggerNoteOnGraph(
            offlineCtx,
            input,
            noiseBuffer,
            track,
            scaledNote,
            0.04 + ev.timeSec + idx * stagger,
            maxAllowedDur !== undefined ? Math.min(totalNoteDur, maxAllowedDur) : totalNoteDur,
            false,
            maxAllowedDur,
            ev.dynamicMark === 'fp',
            ev.prevMidiByString?.[note.string]
          );
        });
      }

      const timeoutMs = Math.min(12000, Math.max(4500, Math.round(paddedSec * 250)));
      const rendered = await Promise.race<AudioBuffer | null>([
        offlineCtx.startRendering(),
        new Promise<null>((resolve) => window.setTimeout(() => resolve(null), timeoutMs)),
      ]);
      if (rendered && rendered.length > 0) {
        return rendered;
      }
      console.warn('[AudioEngine] OfflineAudioContext stalled; using pure-JS PCM fallback.');
      return await this.renderSoftwareMixFallback(project, compiled, sampleRate, offlineCtx, options);
    } catch (err) {
      console.warn('[AudioEngine] OfflineAudioContext failed; using pure-JS PCM fallback:', err);
      return await this.renderSoftwareMixFallback(project, compiled, sampleRate, offlineCtx, options);
    }
  }
}

export const audioEngine = new LuthierAudioEngine();
