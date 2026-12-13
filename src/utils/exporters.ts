import { Settings, exporter, importer, model } from '@coderline/alphatab';
import { audioEngine } from '../audio/AudioEngine';
import { DEFAULT_TONES, DRUM_TUNING } from '../data/presets';
import {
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
  beatDurationToQuarterBeats,
  consolidateRestsInMeasure,
  createId,
  getEffectiveTuplet,
  midiToPitchClass,
} from '../types/music';

const TRACK_COLORS = ['#F59E0B', '#10B981', '#38BDF8', '#A78BFA', '#F43F5E', '#EC4899'];

function writeVarLen(value: number): number[] {
  let buffer = value & 0x7f;
  const out: number[] = [];
  while ((value >>= 7) > 0) {
    buffer <<= 8;
    buffer |= (value & 0x7f) | 0x80;
  }
  while (true) {
    out.push(buffer & 0xff);
    if (buffer & 0x80) buffer >>= 8;
    else break;
  }
  return out;
}

function getGmProgram(instrument: InstrumentType): number {
  switch (instrument) {
    case 'acoustic_nylon':
      return 24;
    case 'acoustic_steel':
      return 25;
    case 'electric_clean':
      return 27;
    case 'electric_crunch':
      return 29;
    case 'electric_metal':
      return 30;
    case 'bass_finger':
      return 33;
    case 'bass_slap':
      return 36;
    case 'synth_pad':
      return 89;
    default:
      return 25;
  }
}

function mapGmProgramToInstrument(program: number, isPercussion: boolean): InstrumentType {
  if (isPercussion) return 'drums';
  if (program === 24) return 'acoustic_nylon';
  if (program === 25 || program === 26) return 'acoustic_steel';
  if (program === 27 || program === 28) return 'electric_clean';
  if (program === 29) return 'electric_crunch';
  if (program === 30 || program === 31) return 'electric_metal';
  if (program >= 32 && program <= 35) return 'bass_finger';
  if (program >= 36 && program <= 39) return 'bass_slap';
  if (program >= 80 && program <= 103) return 'synth_pad';
  return 'electric_crunch';
}

function mapAlphaTabDuration(dur: number): NoteDuration {
  switch (dur) {
    case -2:
      return '0';
    case 1:
      return '1';
    case 2:
      return '2';
    case 4:
      return '4';
    case 8:
      return '8';
    case 16:
      return '16';
    case 32:
      return '32';
    case 64:
      return '64';
    case 128:
      return '128';
    default:
      return '4';
  }
}

function mapToAlphaTabDuration(dur: NoteDuration): model.Duration {
  switch (dur) {
    case '0':
      return model.Duration.DoubleWhole;
    case '1':
      return model.Duration.Whole;
    case '2':
      return model.Duration.Half;
    case '4':
      return model.Duration.Quarter;
    case '8':
      return model.Duration.Eighth;
    case '16':
      return model.Duration.Sixteenth;
    case '32':
      return model.Duration.ThirtySecond;
    case '64':
      return model.Duration.SixtyFourth;
    case '128':
      return model.Duration.OneHundredTwentyEighth;
    default:
      return model.Duration.Quarter;
  }
}

function mapAlphaTabDynamic(dyn: model.DynamicValue | undefined): DynamicMark | undefined {
  switch (dyn) {
    case model.DynamicValue.PPP:
      return 'ppp';
    case model.DynamicValue.PP:
      return 'pp';
    case model.DynamicValue.P:
      return 'p';
    case model.DynamicValue.MP:
      return 'mp';
    case model.DynamicValue.MF:
      return 'mf';
    case model.DynamicValue.F:
      return 'f';
    case model.DynamicValue.FF:
      return 'ff';
    case model.DynamicValue.FFF:
      return 'fff';
    case model.DynamicValue.FP:
      return 'fp';
    case model.DynamicValue.SFZ:
      return 'sfz';
    default:
      return undefined;
  }
}

function mapToAlphaTabDynamic(dyn: DynamicMark | null | undefined): model.DynamicValue {
  switch (dyn) {
    case 'ppp':
      return model.DynamicValue.PPP;
    case 'pp':
      return model.DynamicValue.PP;
    case 'p':
      return model.DynamicValue.P;
    case 'mp':
      return model.DynamicValue.MP;
    case 'mf':
      return model.DynamicValue.MF;
    case 'f':
      return model.DynamicValue.F;
    case 'ff':
      return model.DynamicValue.FF;
    case 'fff':
      return model.DynamicValue.FFF;
    case 'fp':
      return model.DynamicValue.FP;
    case 'sfz':
      return model.DynamicValue.SFZ;
    default:
      return model.DynamicValue.MF;
  }
}

function mapDrumArticulationToGm(note: model.Note): number {
  const art = note.percussionArticulation;
  if (art >= 27 && art <= 87) return art;
  if (note.fret >= 27 && note.fret <= 87) return note.fret;
  return 36;
}

function extractBeatNotesFromAlphaTab(
  gpBeat: model.Beat,
  isPercussion: boolean,
  stringsCount: number
): TabNote[] {
  const pickStroke: 'down' | 'up' | null =
    gpBeat.pickStroke === model.PickStroke.Down
      ? 'down'
      : gpBeat.pickStroke === model.PickStroke.Up
      ? 'up'
      : null;
  const beatTremolo = Boolean(gpBeat.tremoloSpeed !== null && gpBeat.tremoloSpeed !== undefined);
  const beatFadeIn = Boolean(
    gpBeat.fade === model.FadeType.FadeIn || gpBeat.fade === model.FadeType.VolumeSwell
  );
  const beatWhammy = Boolean(gpBeat.whammyBarPoints && gpBeat.whammyBarPoints.length > 0);
  const beatSlap = Boolean(gpBeat.slap);
  const beatPop = Boolean(gpBeat.pop);

  return (gpBeat.notes || []).map((n) => {
    const drumMidi = isPercussion ? mapDrumArticulationToGm(n) : 0;
    let strIdx = 0;
    if (isPercussion) {
      strIdx =
        drumMidi === 49 || drumMidi === 57
          ? 0
          : drumMidi === 42 || drumMidi === 44
          ? 1
          : drumMidi === 46 || drumMidi === 51
          ? 2
          : drumMidi === 38 || drumMidi === 40
          ? 3
          : drumMidi === 45 || drumMidi === 47 || drumMidi === 48
          ? 4
          : 5;
    } else {
      strIdx = Math.max(0, Math.min(stringsCount - 1, stringsCount - (n.string || 1)));
    }

    const bendMax = n.maxBendPoint?.value ?? 0;
    const bendSemitones = bendMax > 0 ? Math.max(0.5, Math.round(bendMax) / 2) : undefined;
    const resolvedFret = n.isTieDestination ? (n.tieOrigin?.fret ?? n.fret ?? 0) : (n.fret || 0);
    const isHeavy = n.accentuated === model.AccentuationType.Heavy;
    const isNormalAccent = n.accentuated === model.AccentuationType.Normal;
    const isWideVib =
      n.vibrato === model.VibratoType.Wide || gpBeat.vibrato === model.VibratoType.Wide;
    const isSlightVib =
      !isWideVib &&
      (n.vibrato === model.VibratoType.Slight || gpBeat.vibrato === model.VibratoType.Slight);
    const isPinch = n.harmonicType === model.HarmonicType.Pinch;
    const isNatHarm = !isPinch && n.harmonicType !== model.HarmonicType.None;
    const hasSlideOutExit =
      n.slideOutType === model.SlideOutType.OutDown ||
      n.slideOutType === model.SlideOutType.OutUp ||
      n.slideOutType === model.SlideOutType.PickSlideDown ||
      n.slideOutType === model.SlideOutType.PickSlideUp;
    const hasShiftSlide =
      n.slideOutType === model.SlideOutType.Shift || n.slideOutType === model.SlideOutType.Legato;

    const hopoOrigin = Boolean(n.isHammerPullOrigin);
    const hopoDestFret = n.hammerPullDestination?.fret;
    const isPullFromOrigin = hopoOrigin && typeof hopoDestFret === 'number' && hopoDestFret < (n.fret || 0);
    const isHammerFromOrigin = hopoOrigin && !isPullFromOrigin;

    return {
      string: strIdx,
      fret: isPercussion ? drumMidi : Math.max(0, Math.min(24, resolvedFret)),
      velocity: n.isGhost ? 56 : isHeavy ? 124 : isNormalAccent ? 114 : 94,
      palmMute: Boolean(n.isPalmMute || gpBeat.isPalmMute),
      hammerOn: isHammerFromOrigin,
      pullOff: isPullFromOrigin,
      slide: hasShiftSlide,
      slideIn: Boolean(n.slideInType !== model.SlideInType.None),
      slideOut: hasSlideOutExit,
      bend: bendSemitones,
      vibrato: isSlightVib,
      wideVibrato: isWideVib,
      harmonic: isNatHarm,
      pinchHarmonic: isPinch,
      tap: Boolean(n.isLeftHandTapped || gpBeat.tap),
      letRing: Boolean(n.isLetRing || gpBeat.isLetRing),
      staccato: Boolean(n.isStaccato),
      dead: Boolean(n.isDead),
      accent: isNormalAccent,
      heavyAccent: isHeavy,
      ghost: Boolean(n.isGhost),
      tie: Boolean(n.isTieDestination),
      trill: Boolean(n.trillValue && n.trillValue > 0),
      tremolo: beatTremolo,
      fadeIn: beatFadeIn,
      whammy: beatWhammy,
      slap: beatSlap,
      pop: beatPop,
      pickStroke,
    };
  });
}

function getMasterBarTempo(mb: model.MasterBar | undefined, bar: model.Bar | undefined): number | undefined {
  const automations = (mb?.tempoAutomations || []).filter((a) => a && Number.isFinite(a.value) && a.value > 0);
  if (automations.length > 0) {
    const sorted = [...automations].sort((a, b) => (a.ratioPosition || 0) - (b.ratioPosition || 0));
    return Math.max(30, Math.min(300, Math.round(sorted[0].value)));
  }
  const legacy = mb?.tempoAutomation;
  if (legacy && Number.isFinite(legacy.value) && legacy.value > 0) {
    return Math.max(30, Math.min(300, Math.round(legacy.value)));
  }
  const voices = bar?.voices || [];
  for (const v of voices) {
    for (const b of v?.beats || []) {
      const tempoAuto = (b?.automations || []).find(
        (a) => a && a.type === model.AutomationType.Tempo && Number.isFinite(a.value) && a.value > 0
      );
      if (tempoAuto) {
        return Math.max(30, Math.min(300, Math.round(tempoAuto.value)));
      }
    }
  }
  return undefined;
}

// Import .gp, .gp3, .gp4, .gp5, .gpx, .musicxml, .xml, .cap, .tex via alphaTab ScoreLoader
function parseGuitarProToProject(bytes: Uint8Array, filename: string, ownerId: string): TabProject {
  const settings = new Settings();
  const score = importer.ScoreLoader.loadScoreFromBytes(bytes, settings);
  if (!score || !score.tracks || score.tracks.length === 0) {
    throw new Error('No se encontraron pistas válidas en el archivo Guitar Pro.');
  }

  const masterBars = score.masterBars || [];
  const baseNumerator = masterBars[0]?.timeSignatureNumerator || 4;
  const baseDenominator = ([2, 4, 8, 16].includes(masterBars[0]?.timeSignatureDenominator)
    ? masterBars[0].timeSignatureDenominator
    : 4) as 2 | 4 | 8 | 16;

  // Precompute master tempo changes per bar across primary track bars too
  const masterBarTempos: (number | undefined)[] = masterBars.map((mb, idx) =>
    getMasterBarTempo(mb, score.tracks[0]?.staves?.[0]?.bars?.[idx])
  );
  const initialBpm = Math.max(
    30,
    Math.min(300, Math.round(masterBarTempos[0] || score.tempo || 120))
  );

  const tracks: TabTrack[] = score.tracks.slice(0, 12).map((gpTrack, tIdx) => {
    const staff = gpTrack.staves[0];
    const isPercussion = Boolean(gpTrack.isPercussion || staff?.isPercussion);
    const program = gpTrack.playbackInfo?.program ?? 25;
    const instrument = mapGmProgramToInstrument(program, isPercussion);

    const rawTuning = staff?.tuning && staff.tuning.length > 0 ? [...staff.tuning] : null;
    const tuning = isPercussion
      ? [...DRUM_TUNING]
      : rawTuning || (instrument.startsWith('bass') ? [43, 38, 33, 28] : [64, 59, 55, 50, 45, 40]);

    const stringsCount = tuning.length;
    const bars = staff?.bars || [];
    const maxBars = Math.min(360, Math.max(bars.length, masterBars.length));

    const measures: TabMeasure[] = [];
    for (let mIdx = 0; mIdx < maxBars; mIdx++) {
      const mb = masterBars[mIdx];
      const bar = bars[mIdx];
      const allVoices = (bar?.voices || []).filter((v) => v && Array.isArray(v.beats) && v.beats.length > 0);
      const voiceWithNotes = allVoices.find((v) =>
        v.beats.some((b) => !b.isRest && (b.notes || []).some((n) => !n.isTieDestination))
      );
      const primaryVoice = voiceWithNotes && allVoices[0]?.beats.every((b) => b.isRest || b.notes.length === 0)
        ? voiceWithNotes
        : allVoices[0];
      const gpBeats = primaryVoice?.beats || [];

      const numerator = mb?.timeSignatureNumerator || baseNumerator;
      const denominator = ([2, 4, 8, 16].includes(mb?.timeSignatureDenominator)
        ? mb.timeSignatureDenominator
        : baseDenominator) as 2 | 4 | 8 | 16;

      const beats: TabBeat[] =
        gpBeats.length > 0
          ? gpBeats.map((gpBeat) => {
              const duration = mapAlphaTabDuration(Number(gpBeat.duration));
              const dots = gpBeat.dots || 0;
              const dotted = dots === 1;
              const doubleDotted = dots >= 2;
              const tupletNum = gpBeat.tupletNumerator || 1;
              const tupletDen = gpBeat.tupletDenominator || 1;
              const hasTuplet = tupletNum > 1 && tupletDen > 0 && tupletNum !== tupletDen;
              const tuplet = hasTuplet ? { actual: tupletNum, normal: tupletDen } : undefined;
              const triplet = tupletNum === 3 && tupletDen === 2;
              const chordName = gpBeat.chord?.name || undefined;
              const brush =
                gpBeat.brushType === model.BrushType.BrushDown ||
                gpBeat.brushType === model.BrushType.ArpeggioDown
                  ? 'down'
                  : gpBeat.brushType === model.BrushType.BrushUp ||
                    gpBeat.brushType === model.BrushType.ArpeggioUp
                  ? 'up'
                  : null;

              const dynamicMark = mapAlphaTabDynamic(gpBeat.dynamics);
              const dynamicChange: DynamicChange | undefined =
                gpBeat.crescendo === model.CrescendoType.Crescendo
                  ? 'crescendo'
                  : gpBeat.crescendo === model.CrescendoType.Decrescendo
                  ? 'diminuendo'
                  : undefined;

              const beatText = (gpBeat.text || '').toLowerCase();
              let tempoMarking: TempoMarking | undefined;
              if (gpBeat.fermata) tempoMarking = 'fermata';
              else if (beatText.includes('accel')) tempoMarking = 'accelerando';
              else if (beatText.includes('rit')) tempoMarking = 'ritardando';
              else if (beatText.includes('a tempo')) tempoMarking = 'a_tempo';

              const notes = extractBeatNotesFromAlphaTab(gpBeat, isPercussion, stringsCount);

              return {
                id: createId('b'),
                duration,
                dotted: dotted || undefined,
                doubleDotted: doubleDotted || undefined,
                triplet: triplet || undefined,
                tuplet,
                isRest: Boolean(gpBeat.isRest) || notes.length === 0,
                brush,
                chordName,
                dynamicMark,
                dynamicChange,
                tempoMarking,
                notes,
              };
            })
          : [
              {
                id: createId('b'),
                duration: '1',
                isRest: true,
                notes: [],
              },
            ];

      // Merge notes from secondary voices (Voice 2+) at aligned beat quarter positions so no notes are dropped
      if (allVoices.length > 1 && beats.length > 0) {
        const primaryOffsets: number[] = [];
        let accQ = 0;
        beats.forEach((b) => {
          primaryOffsets.push(accQ);
          accQ += beatDurationToQuarterBeats(b);
        });

        for (const extraVoice of allVoices) {
          if (extraVoice === primaryVoice) continue;
          let vOff = 0;
          for (const extraBeat of extraVoice.beats) {
            const dur = mapAlphaTabDuration(Number(extraBeat.duration));
            const dots = extraBeat.dots || 0;
            const tupletNum = extraBeat.tupletNumerator || 1;
            const tupletDen = extraBeat.tupletDenominator || 1;
            const extraTuplet = tupletNum > 1 && tupletDen > 0 ? { actual: tupletNum, normal: tupletDen } : null;
            const extraNotes = !extraBeat.isRest
              ? extractBeatNotesFromAlphaTab(extraBeat, isPercussion, stringsCount)
              : [];

            if (extraNotes.length > 0) {
              let bestBeatIdx = 0;
              let bestDist = Infinity;
              primaryOffsets.forEach((po, bIdx) => {
                const dist = Math.abs(po - vOff);
                if (dist < bestDist) {
                  bestDist = dist;
                  bestBeatIdx = bIdx;
                }
              });
              const targetBeat = beats[bestBeatIdx];
              if (targetBeat) {
                for (const en of extraNotes) {
                  if (!targetBeat.notes.some((existing) => existing.string === en.string)) {
                    targetBeat.notes.push(en);
                  }
                }
                if (targetBeat.notes.length > 0) targetBeat.isRest = false;
              }
            }
            vOff += beatDurationToQuarterBeats({
              duration: dur,
              dotted: dots === 1,
              doubleDotted: dots >= 2,
              tuplet: extraTuplet,
            });
          }
        }
      }

      const barTempo = masterBarTempos[mIdx] ?? getMasterBarTempo(mb, bar);

      measures.push({
        id: createId('m'),
        number: mIdx + 1,
        section: mb?.section?.text || undefined,
        timeSignature: { numerator, denominator },
        tempo: barTempo,
        repeatStart: Boolean(mb?.isRepeatStart),
        repeatEnd: mb?.isRepeatEnd ? mb.repeatCount || 2 : undefined,
        beats: consolidateRestsInMeasure(beats, { numerator, denominator }),
      });
    }

    const rawVol = gpTrack.playbackInfo?.volume ?? 12;
    const normVol = Math.max(35, Math.min(100, Math.round((rawVol / 16) * 100)));
    const rawBal = gpTrack.playbackInfo?.balance ?? 8;
    const normPan = Math.max(-100, Math.min(100, Math.round(((rawBal - 8) / 8) * 100)));

    return {
      id: createId('trk'),
      name: (gpTrack.name || `Pista ${tIdx + 1}`).slice(0, 48),
      instrument,
      tuning,
      strings: stringsCount,
      capo: staff?.capo || 0,
      volume: normVol,
      pan: normPan,
      muted: Boolean(gpTrack.playbackInfo?.isMute),
      solo: Boolean(gpTrack.playbackInfo?.isSolo),
      color: TRACK_COLORS[tIdx % TRACK_COLORS.length],
      tone: { ...DEFAULT_TONES[instrument] },
      measures,
    };
  });

  const cleanTitle =
    (score.title || filename.replace(/\.(gp[345x]?|gp|musicxml|xml|cap|tex)$/i, '')).trim() ||
    'Tablatura Guitar Pro';

  return {
    id: createId('proj'),
    ownerId,
    title: cleanTitle.slice(0, 120),
    artist: (score.artist || 'Guitar Pro Import').slice(0, 100),
    bpm: initialBpm,
    keySignature: 'Em',
    timeSignature: { numerator: baseNumerator, denominator: baseDenominator },
    tracks,
    updatedAtMs: Date.now(),
    syncStatus: 'local',
  };
}

// 1. Standard MIDI File Format 1 Multi-Track Binary Export
export function exportToMidiBlob(project: TabProject): Blob {
  const PPQ = 480;
  const trackChunks: Uint8Array[] = [];

  const metaTrackEvents: { tick: number; bytes: number[] }[] = [];
  const initMpqn = Math.round(60000000 / Math.max(30, project.bpm));
  metaTrackEvents.push({
    tick: 0,
    bytes: [0xff, 0x51, 0x03, (initMpqn >> 16) & 0xff, (initMpqn >> 8) & 0xff, initMpqn & 0xff],
  });
  const initDenomPow = Math.round(Math.log2(project.timeSignature.denominator || 4));
  metaTrackEvents.push({
    tick: 0,
    bytes: [0xff, 0x58, 0x04, project.timeSignature.numerator, initDenomPow, 24, 8],
  });

  const refTrack = project.tracks[0];
  if (refTrack) {
    let metaTick = 0;
    let prevTempo = project.bpm;
    let prevNum = project.timeSignature.numerator;
    let prevDen = project.timeSignature.denominator;
    refTrack.measures.forEach((m, mIdx) => {
      const mTempo = m.tempo || prevTempo;
      if (mIdx > 0 && m.tempo && m.tempo !== prevTempo) {
        const mpqn = Math.round(60000000 / Math.max(30, mTempo));
        metaTrackEvents.push({
          tick: metaTick,
          bytes: [0xff, 0x51, 0x03, (mpqn >> 16) & 0xff, (mpqn >> 8) & 0xff, mpqn & 0xff],
        });
        prevTempo = mTempo;
      }
      const mNum = m.timeSignature?.numerator ?? prevNum;
      const mDen = m.timeSignature?.denominator ?? prevDen;
      if (mIdx > 0 && (mNum !== prevNum || mDen !== prevDen)) {
        metaTrackEvents.push({
          tick: metaTick,
          bytes: [0xff, 0x58, 0x04, mNum, Math.round(Math.log2(mDen || 4)), 24, 8],
        });
        prevNum = mNum;
        prevDen = mDen;
      }
      m.beats.forEach((b) => {
        metaTick += Math.max(15, Math.round(beatDurationToQuarterBeats(b) * PPQ));
      });
    });
  }

  metaTrackEvents.sort((a, b) => a.tick - b.tick);
  const metaEvents: number[] = [];
  let lastMetaTick = 0;
  for (const ev of metaTrackEvents) {
    metaEvents.push(...writeVarLen(Math.max(0, ev.tick - lastMetaTick)), ...ev.bytes);
    lastMetaTick = ev.tick;
  }
  metaEvents.push(...writeVarLen(0), 0xff, 0x2f, 0x00);

  trackChunks.push(buildMidiTrackChunk(metaEvents));

  let melChannel = 0;
  project.tracks.forEach((track) => {
    const isDrums = track.instrument === 'drums';
    const channel = isDrums ? 9 : melChannel === 9 ? 10 : melChannel;
    if (!isDrums) melChannel = channel + 1;

    const events: { tick: number; bytes: number[] }[] = [];
    if (!isDrums) {
      events.push({ tick: 0, bytes: [0xc0 | (channel & 0x0f), getGmProgram(track.instrument)] });
    }

    let currentTick = 0;
    track.measures.forEach((measure) => {
      measure.beats.forEach((beat) => {
        const qBeats = beatDurationToQuarterBeats(beat);
        const durTicks = Math.max(15, Math.round(qBeats * PPQ));

        if (!beat.isRest && beat.notes.length > 0) {
          beat.notes.forEach((note, idx) => {
            if (note.dead) return;
            const midi = isDrums
              ? note.fret
              : (track.tuning[note.string] ?? 52) + note.fret + (note.harmonic ? 12 : 0);
            const clampedMidi = Math.max(0, Math.min(127, Math.round(midi)));
            const velocity = Math.max(1, Math.min(127, note.velocity ?? (note.accent ? 118 : 94)));
            const staggerTick = beat.brush ? idx * 12 : 0;

            events.push({
              tick: currentTick + staggerTick,
              bytes: [0x90 | (channel & 0x0f), clampedMidi, velocity],
            });
            if (note.bend && note.bend > 0 && !isDrums) {
              const bendVal = Math.min(16383, 8192 + note.bend * 4096);
              events.push({
                tick: currentTick + staggerTick + Math.round(durTicks * 0.35),
                bytes: [0xe0 | (channel & 0x0f), bendVal & 0x7f, (bendVal >> 7) & 0x7f],
              });
              events.push({
                tick: currentTick + durTicks - 5,
                bytes: [0xe0 | (channel & 0x0f), 0x00, 0x40],
              });
            }
            events.push({
              tick: currentTick + durTicks - 4,
              bytes: [0x80 | (channel & 0x0f), clampedMidi, 0],
            });
          });
        }
        currentTick += durTicks;
      });
    });

    events.sort((a, b) => a.tick - b.tick);
    const bytes: number[] = [];
    let lastTick = 0;
    for (const ev of events) {
      const delta = Math.max(0, ev.tick - lastTick);
      bytes.push(...writeVarLen(delta), ...ev.bytes);
      lastTick = ev.tick;
    }
    bytes.push(...writeVarLen(0), 0xff, 0x2f, 0x00);
    trackChunks.push(buildMidiTrackChunk(bytes));
  });

  const header = new Uint8Array(14);
  header.set([0x4d, 0x54, 0x68, 0x64, 0x00, 0x00, 0x00, 0x06, 0x00, 0x01]);
  header[10] = (trackChunks.length >> 8) & 0xff;
  header[11] = trackChunks.length & 0xff;
  header[12] = (PPQ >> 8) & 0xff;
  header[13] = PPQ & 0xff;

  const totalSize = header.length + trackChunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Uint8Array(totalSize);
  out.set(header, 0);
  let offset = header.length;
  for (const chunk of trackChunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }

  return new Blob([out], { type: 'audio/midi' });
}

function buildMidiTrackChunk(trackBytes: number[]): Uint8Array {
  const len = trackBytes.length;
  const chunk = new Uint8Array(8 + len);
  chunk.set([0x4d, 0x54, 0x72, 0x6b], 0);
  chunk[4] = (len >>> 24) & 0xff;
  chunk[5] = (len >>> 16) & 0xff;
  chunk[6] = (len >>> 8) & 0xff;
  chunk[7] = len & 0xff;
  chunk.set(trackBytes, 8);
  return chunk;
}

// 2. Lossless WAV Export (16-bit or 24-bit Stereo PCM)
export async function exportToWavBlob(
  project: TabProject,
  bitDepth: 16 | 24 = 16,
  options?: { soloTrackIndex?: number }
): Promise<Blob> {
  const buffer = await audioEngine.renderProjectToAudioBuffer(project, 44100, options);
  return audioBufferToWavBlob(buffer, bitDepth);
}

export function audioBufferToWavBlob(buffer: AudioBuffer, bitDepth: 16 | 24 = 16): Blob {
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const sampleRate = buffer.sampleRate;
  const numSamples = buffer.length;
  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;
  const dataByteLength = numSamples * blockAlign;
  const arrayBuffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(arrayBuffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeStr(36, 'data');
  view.setUint32(40, dataByteLength, true);

  const channels = Array.from({ length: numChannels }, (_, i) => buffer.getChannelData(i));
  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = Math.max(-1, Math.min(1, channels[ch][i]));
      if (bitDepth === 16) {
        view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
        offset += 2;
      } else {
        const val = Math.round(sample < 0 ? sample * 0x800000 : sample * 0x7fffff);
        view.setUint8(offset, val & 0xff);
        view.setUint8(offset + 1, (val >> 8) & 0xff);
        view.setUint8(offset + 2, (val >> 16) & 0xff);
        offset += 3;
      }
    }
  }

  return new Blob([arrayBuffer], { type: 'audio/wav' });
}

// 3. Compressed Web Audio Recording Export (.webm / .ogg / .mp4)
export async function exportToEncodedAudioBlob(
  project: TabProject,
  preferredMime: 'audio/webm;codecs=opus' | 'audio/ogg;codecs=opus' | 'audio/mp4',
  options?: { soloTrackIndex?: number }
): Promise<{ blob: Blob; ext: string }> {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('Tu navegador no admite grabación MediaRecorder. Usa exportación WAV.');
  }

  const rendered = await audioEngine.renderProjectToAudioBuffer(project, 44100, options);
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();

  try {
    if (ctx.state !== 'running') {
      await ctx.resume();
    }
  } catch {
    // Continue; Chrome may resume once MediaStreamDestination is attached
  }

  const dest = ctx.createMediaStreamDestination();
  const source = ctx.createBufferSource();
  source.buffer = rendered;
  source.connect(dest);

  const candidates = [
    preferredMime,
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4',
  ];
  const mimeToUse = candidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';

  const recorder = mimeToUse
    ? new MediaRecorder(dest.stream, { mimeType: mimeToUse })
    : new MediaRecorder(dest.stream);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  return await new Promise((resolve, reject) => {
    let settled = false;
    const maxWaitMs = Math.ceil(rendered.duration * 1000) + 3500;
    const safetyTimer = window.setTimeout(() => {
      if (settled) return;
      try {
        if (recorder.state !== 'inactive') recorder.stop();
      } catch {
        settled = true;
        void ctx.close().catch(() => undefined);
        reject(new Error('Tiempo agotado al codificar el audio. Prueba formato WAV.'));
      }
    }, maxWaitMs);

    recorder.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(safetyTimer);
      void ctx.close().catch(() => undefined);
      reject(new Error('No se pudo codificar el flujo de audio comprimido.'));
    };

    recorder.onstop = () => {
      if (settled) return;
      settled = true;
      clearTimeout(safetyTimer);
      void ctx.close().catch(() => undefined);
      const finalType = mimeToUse || recorder.mimeType || 'audio/webm';
      const ext = finalType.includes('ogg') ? 'ogg' : finalType.includes('mp4') ? 'm4a' : 'webm';
      const blob = new Blob(chunks, { type: finalType });
      if (blob.size === 0) {
        reject(new Error('El audio grabado resultó vacío en este dispositivo. Usa exportación WAV.'));
        return;
      }
      resolve({ blob, ext });
    };

    recorder.start(250);
    source.start(0);
    source.onended = () => {
      window.setTimeout(() => {
        if (recorder.state !== 'inactive') {
          recorder.stop();
        }
      }, 180);
    };
  });
}

// 4. MusicXML 3.1 Export
export function exportToMusicXmlBlob(project: TabProject): Blob {
  const divisions = 32;
  const durMap: Record<NoteDuration, number> = {
    '0': 256,
    '1': 128,
    '2': 64,
    '4': 32,
    '8': 16,
    '16': 8,
    '32': 4,
    '64': 2,
    '128': 1,
  };
  const typeMap: Record<NoteDuration, string> = {
    '0': 'breve',
    '1': 'whole',
    '2': 'half',
    '4': 'quarter',
    '8': 'eighth',
    '16': '16th',
    '32': '32nd',
    '64': '64th',
    '128': '128th',
  };

  const escapeXml = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const partList = project.tracks
    .map((t, idx) => `<score-part id="P${idx + 1}"><part-name>${escapeXml(t.name)}</part-name></score-part>`)
    .join('\n    ');

  const parts = project.tracks
    .map((track, idx) => {
      let prevNum = project.timeSignature.numerator;
      let prevDen = project.timeSignature.denominator;
      let prevTempo = project.bpm;

      const measuresXml = track.measures
        .map((m, mIdx) => {
          const curNum = m.timeSignature?.numerator ?? prevNum;
          const curDen = m.timeSignature?.denominator ?? prevDen;
          const timeChanged = mIdx > 0 && (curNum !== prevNum || curDen !== prevDen);
          prevNum = curNum;
          prevDen = curDen;

          const attr =
            mIdx === 0
              ? `<attributes>
        <divisions>${divisions}</divisions>
        <time><beats>${curNum}</beats><beat-type>${curDen}</beat-type></time>
        <clef><sign>TAB</sign><line>5</line></clef>
        <staff-details>
          <staff-lines>${track.strings}</staff-lines>
          ${track.tuning
            .slice()
            .reverse()
            .map((midi, sIdx) => {
              const step = midiToPitchClass(midi).replace('#', '');
              const alter = midiToPitchClass(midi).includes('#') ? '<tuning-alter>1</tuning-alter>' : '';
              const octave = Math.floor(midi / 12) - 1;
              return `<staff-tuning line="${sIdx + 1}"><tuning-step>${step}</tuning-step>${alter}<tuning-octave>${octave}</tuning-octave></staff-tuning>`;
            })
            .join('')}
        </staff-details>
      </attributes>`
              : timeChanged
              ? `<attributes><time><beats>${curNum}</beats><beat-type>${curDen}</beat-type></time></attributes>`
              : '';

          const curTempo = m.tempo || prevTempo;
          const tempoTag =
            mIdx === 0 || (m.tempo && m.tempo !== prevTempo)
              ? `<direction placement="above"><sound tempo="${curTempo}"/></direction>`
              : '';
          prevTempo = curTempo;

          const beatsXml = m.beats
            .map((b) => {
              const effTuplet = getEffectiveTuplet(b);
              const dotMult = b.doubleDotted ? 1.75 : b.dotted ? 1.5 : 1;
              const tupMult = effTuplet ? effTuplet.normal / effTuplet.actual : 1;
              const rawDiv = (durMap[b.duration] ?? 32) * dotMult * tupMult;
              const dur = Math.max(1, Math.round(rawDiv));
              const dotTags = b.doubleDotted ? '<dot/><dot/>' : b.dotted ? '<dot/>' : '';
              const timeMod = effTuplet
                ? `<time-modification><actual-notes>${effTuplet.actual}</actual-notes><normal-notes>${effTuplet.normal}</normal-notes></time-modification>`
                : '';
              const dynDir = b.dynamicMark
                ? `<direction placement="below"><direction-type><dynamics><${b.dynamicMark}/></dynamics></direction-type></direction>\n      `
                : '';
              if (b.isRest || b.notes.length === 0) {
                return `${dynDir}<note><rest/><duration>${dur}</duration><type>${typeMap[b.duration] || 'quarter'}</type>${dotTags}${timeMod}</note>`;
              }
              return (
                dynDir +
                b.notes
                  .map((n, nIdx) => {
                    const midi = (track.tuning[n.string] ?? 52) + n.fret;
                    const pc = midiToPitchClass(midi);
                    const step = pc.replace('#', '');
                    const alter = pc.includes('#') ? '<alter>1</alter>' : '';
                    const octave = Math.floor(midi / 12) - 1;
                    // Check if immediately following note on same string (even in next measure) ties from this note
                    let isTieStart = false;
                    outerTieSearch: for (let tm = mIdx; tm < track.measures.length; tm++) {
                      const candM = track.measures[tm];
                      const startB = tm === mIdx ? m.beats.indexOf(b) + 1 : 0;
                      for (let tb = startB; tb < candM.beats.length; tb++) {
                        const nextB = candM.beats[tb];
                        if (nextB.isRest || nextB.notes.length === 0) break outerTieSearch;
                        const matchNext = nextB.notes.find((nn) => nn.string === n.string);
                        if (matchNext?.tie) isTieStart = true;
                        break outerTieSearch;
                      }
                    }
                    const tieStartTag = isTieStart ? '<tie type="start"/>' : '';
                    const tieStopTag = n.tie ? '<tie type="stop"/>' : '';
                    const tiedStartNotations = isTieStart ? '<tied type="start"/>' : '';
                    const tiedStopNotations = n.tie ? '<tied type="stop"/>' : '';
                    return `<note>
          ${nIdx > 0 ? '<chord/>' : ''}
          <pitch><step>${step}</step>${alter}<octave>${octave}</octave></pitch>
          <duration>${dur}</duration>${tieStartTag}${tieStopTag}
          <type>${typeMap[b.duration] || 'quarter'}</type>${dotTags}${timeMod}
          <notations>${tiedStartNotations}${tiedStopNotations}<technical><string>${n.string + 1}</string><fret>${n.fret}</fret></technical></notations>
        </note>`;
                  })
                  .join('\n        ')
              );
            })
            .join('\n      ');

          return `<measure number="${m.number}">
      ${attr}
      ${tempoTag}
      ${beatsXml}
    </measure>`;
        })
        .join('\n    ');

      return `<part id="P${idx + 1}">
    ${measuresXml}
  </part>`;
    })
    .join('\n  ');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="3.1">
  <work><work-title>${escapeXml(project.title)}</work-title></work>
  <identification><creator type="composer">${escapeXml(project.artist || 'RiffStudio')}</creator></identification>
  <part-list>
    ${partList}
  </part-list>
  ${parts}
</score-partwise>`;

  return new Blob([xml], { type: 'application/vnd.recordare.musicxml+xml' });
}

// 5. ASCII Tablature Export
export function exportToAsciiTabBlob(project: TabProject): Blob {
  const lines: string[] = [
    `${project.title} — ${project.artist || 'RiffStudio'}`,
    `Tempo: ${project.bpm} BPM | Compás: ${project.timeSignature.numerator}/${project.timeSignature.denominator} | Tonalidad: ${project.keySignature}`,
    '',
  ];

  project.tracks.forEach((track) => {
    lines.push(`=== PISTA: ${track.name} ===`);
    const stringLines = Array.from(
      { length: track.strings },
      (_, s) => `${midiToPitchClass(track.tuning[s] ?? 64).padEnd(2, ' ')}|`
    );
    track.measures.forEach((m) => {
      m.beats.forEach((b) => {
        for (let s = 0; s < track.strings; s++) {
          const note = b.notes.find((n) => n.string === s);
          const token = note ? (note.dead ? 'x' : String(note.fret)) : '-';
          stringLines[s] += token.padEnd(3, '-');
        }
      });
      for (let s = 0; s < track.strings; s++) stringLines[s] += '|';
    });
    lines.push(...stringLines, '');
  });

  return new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
}

// 5.5 Genuine Guitar Pro (.gp) Binary Export via AlphaTab Gp7Exporter
export function exportToGuitarProBlob(project: TabProject): Blob {
  const settings = new Settings();
  const score = new model.Score();
  score.title = project.title || 'RiffStudio';
  score.artist = project.artist || 'RiffStudio';
  const initialTempo = Math.max(30, Math.min(300, Math.round(project.bpm || 120)));

  const maxMeasures = Math.max(1, ...project.tracks.map((t) => t.measures.length));
  const refTrack = project.tracks[0];
  let prevNum = project.timeSignature.numerator || 4;
  let prevDen = project.timeSignature.denominator || 4;
  let prevTempo = initialTempo;

  for (let mIdx = 0; mIdx < maxMeasures; mIdx++) {
    const mb = new model.MasterBar();
    const refM = refTrack?.measures[mIdx];
    const num = refM?.timeSignature?.numerator || prevNum;
    const den = refM?.timeSignature?.denominator || prevDen;
    mb.timeSignatureNumerator = num;
    mb.timeSignatureDenominator = den;
    prevNum = num;
    prevDen = den;

    if (refM?.repeatStart) mb.isRepeatStart = true;
    if (refM?.repeatEnd && refM.repeatEnd > 1) mb.repeatCount = Math.min(8, refM.repeatEnd);
    if (refM?.section) {
      const sec = new model.Section();
      sec.text = refM.section;
      mb.section = sec;
    }

    let barTempo = refM?.tempo;
    if (!barTempo) {
      for (const trk of project.tracks) {
        if (trk.measures[mIdx]?.tempo) {
          barTempo = trk.measures[mIdx].tempo;
          break;
        }
      }
    }
    const effectiveBarTempo = mIdx === 0 ? barTempo || initialTempo : barTempo;
    if (effectiveBarTempo && (mIdx === 0 || effectiveBarTempo !== prevTempo)) {
      const auto = new model.Automation();
      auto.type = model.AutomationType.Tempo;
      auto.value = Math.max(30, Math.min(300, Math.round(effectiveBarTempo)));
      auto.ratioPosition = 0;
      mb.tempoAutomations.push(auto);
      prevTempo = auto.value;
    }

    score.addMasterBar(mb);
  }

  project.tracks.forEach((track, tIdx) => {
    const gpTrack = new model.Track();
    gpTrack.name = track.name || `Pista ${tIdx + 1}`;
    gpTrack.shortName = gpTrack.name.slice(0, 8);
    const isPerc = track.instrument === 'drums';

    gpTrack.playbackInfo.program = isPerc ? 0 : getGmProgram(track.instrument);
    gpTrack.playbackInfo.volume = Math.max(0, Math.min(16, Math.round((track.volume / 100) * 16)));
    gpTrack.playbackInfo.balance = Math.max(0, Math.min(16, Math.round((track.pan / 100) * 8 + 8)));
    gpTrack.playbackInfo.primaryChannel = isPerc ? 9 : (tIdx >= 9 ? tIdx + 1 : tIdx) % 16;
    gpTrack.playbackInfo.secondaryChannel = gpTrack.playbackInfo.primaryChannel;
    gpTrack.playbackInfo.isMute = Boolean(track.muted);
    gpTrack.playbackInfo.isSolo = Boolean(track.solo);

    const staff = new model.Staff();
    staff.isPercussion = isPerc;
    staff.showTablature = true;
    staff.showStandardNotation = true;
    staff.capo = track.capo || 0;
    staff.stringTuning.tunings = isPerc
      ? [64, 59, 55, 50, 45, 40]
      : [...(track.tuning.length ? track.tuning : [64, 59, 55, 50, 45, 40])];

    const registeredChords = new Map<string, string>();
    const lastGpNoteByString = new Map<number, model.Note>();
    for (let mIdx = 0; mIdx < maxMeasures; mIdx++) {
      const bar = new model.Bar();
      bar.clef = isPerc ? model.Clef.Neutral : track.instrument.startsWith('bass') ? model.Clef.F4 : model.Clef.G2;
      const voice = new model.Voice();
      const m = track.measures[mIdx];
      const beats = m?.beats?.length ? m.beats : [{ id: createId('b'), duration: '1' as NoteDuration, isRest: true, notes: [] }];

      for (const b of beats) {
        const gpBeat = new model.Beat();
        gpBeat.duration = mapToAlphaTabDuration(b.duration);
        gpBeat.dots = b.doubleDotted ? 2 : b.dotted ? 1 : 0;

        const effTuplet = getEffectiveTuplet(b);
        if (effTuplet) {
          gpBeat.tupletNumerator = effTuplet.actual;
          gpBeat.tupletDenominator = effTuplet.normal;
        }

        if (b.chordName) {
          let chordId = registeredChords.get(b.chordName);
          if (!chordId) {
            chordId = `ch_${registeredChords.size + 1}`;
            const ch = new model.Chord();
            ch.name = b.chordName;
            staff.addChord(chordId, ch);
            registeredChords.set(b.chordName, chordId);
          }
          gpBeat.chordId = chordId;
        }
        if (b.brush === 'down') gpBeat.brushType = model.BrushType.BrushDown;
        else if (b.brush === 'up') gpBeat.brushType = model.BrushType.BrushUp;

        if (b.dynamicMark) {
          gpBeat.dynamics = mapToAlphaTabDynamic(b.dynamicMark);
        }
        if (b.dynamicChange === 'crescendo') {
          gpBeat.crescendo = model.CrescendoType.Crescendo;
        } else if (b.dynamicChange === 'diminuendo') {
          gpBeat.crescendo = model.CrescendoType.Decrescendo;
        }

        if (b.tempoMarking === 'fermata') {
          const fermata = new model.Fermata();
          fermata.type = model.FermataType.Medium;
          gpBeat.fermata = fermata;
        } else if (b.tempoMarking === 'accelerando') {
          gpBeat.text = 'accel.';
        } else if (b.tempoMarking === 'ritardando') {
          gpBeat.text = 'rit.';
        } else if (b.tempoMarking === 'a_tempo') {
          gpBeat.text = 'a tempo';
        }

        if (b.isRest || !b.notes || b.notes.length === 0) {
          gpBeat.isEmpty = false;
          lastGpNoteByString.clear();
        } else {
          if (b.notes.some((n) => n.tremolo)) gpBeat.tremoloSpeed = model.Duration.ThirtySecond;
          if (b.notes.some((n) => n.fadeIn)) gpBeat.fade = model.FadeType.FadeIn;
          if (b.notes.some((n) => n.slap)) gpBeat.slap = true;
          if (b.notes.some((n) => n.pop)) gpBeat.pop = true;
          if (b.notes.some((n) => n.whammy)) {
            gpBeat.whammyBarPoints = [
              new model.BendPoint(0, 0),
              new model.BendPoint(30, -4),
              new model.BendPoint(60, 0),
            ];
          }
          const strokeNote = b.notes.find((n) => n.pickStroke);
          if (strokeNote?.pickStroke === 'down') gpBeat.pickStroke = model.PickStroke.Down;
          else if (strokeNote?.pickStroke === 'up') gpBeat.pickStroke = model.PickStroke.Up;

          const activeStrings = new Set<number>();
          for (const n of b.notes) {
            activeStrings.add(n.string);
            const gpNote = new model.Note();
            if (isPerc) {
              gpNote.percussionArticulation = Math.max(27, Math.min(87, Math.round(n.fret || 36)));
              gpNote.string = Math.max(1, staff.tuning.length - n.string);
              gpNote.fret = 0;
            } else {
              gpNote.string = Math.max(1, Math.min(staff.tuning.length, staff.tuning.length - n.string));
              gpNote.fret = Math.max(0, Math.min(24, Math.round(n.fret || 0)));
            }
            if (n.tie && lastGpNoteByString.has(n.string)) {
              const prevGpNote = lastGpNoteByString.get(n.string)!;
              gpNote.isTieDestination = true;
              gpNote.tieOrigin = prevGpNote;
              prevGpNote.tieDestination = gpNote;
              gpNote.fret = prevGpNote.fret;
            }
            lastGpNoteByString.set(n.string, gpNote);

            if (n.palmMute) gpNote.isPalmMute = true;
            if (n.letRing) gpNote.isLetRing = true;
            if (n.staccato) gpNote.isStaccato = true;
            if (n.dead) gpNote.isDead = true;
            if (n.ghost) gpNote.isGhost = true;
            if (n.hammerOn || n.pullOff) gpNote.isHammerPullOrigin = true;
            if (n.wideVibrato) gpNote.vibrato = model.VibratoType.Wide;
            else if (n.vibrato) gpNote.vibrato = model.VibratoType.Slight;
            if (n.heavyAccent) gpNote.accentuated = model.AccentuationType.Heavy;
            else if (n.accent) gpNote.accentuated = model.AccentuationType.Normal;
            if (n.pinchHarmonic) gpNote.harmonicType = model.HarmonicType.Pinch;
            else if (n.harmonic) gpNote.harmonicType = model.HarmonicType.Natural;
            if (n.tap) gpNote.isLeftHandTapped = true;
            if (n.trill && !isPerc) {
              gpNote.trillValue = Math.min(127, (track.tuning[n.string] ?? 52) + gpNote.fret + 2);
            }
            if (n.slideIn) gpNote.slideInType = model.SlideInType.IntoFromBelow;
            if (n.slideOut) gpNote.slideOutType = model.SlideOutType.OutDown;
            else if (n.slide) gpNote.slideOutType = model.SlideOutType.Shift;
            if (n.bend && n.bend > 0) {
              const quarterVal = Math.min(12, Math.max(1, Math.round(n.bend * 2)));
              const bp0 = new model.BendPoint(0, 0);
              const bp1 = new model.BendPoint(30, quarterVal);
              const bp2 = new model.BendPoint(60, quarterVal);
              gpNote.addBendPoint(bp0);
              gpNote.addBendPoint(bp1);
              gpNote.addBendPoint(bp2);
            }
            gpBeat.addNote(gpNote);
          }
          for (const prevStr of Array.from(lastGpNoteByString.keys())) {
            if (!activeStrings.has(prevStr)) lastGpNoteByString.delete(prevStr);
          }
        }
        voice.addBeat(gpBeat);
      }

      bar.addVoice(voice);
      staff.addBar(bar);
    }

    gpTrack.addStaff(staff);
    score.addTrack(gpTrack);
  });

  score.finish(settings);
  const gpExporter = new exporter.Gp7Exporter();
  const bytes = gpExporter.export(score, settings);
  return new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
    type: 'application/octet-stream',
  });
}

class Gp5BinaryWriter {
  private buf: number[] = [];

  writeU8(v: number) {
    this.buf.push(v & 0xff);
  }

  writeI8(v: number) {
    this.buf.push((v < 0 ? 256 + v : v) & 0xff);
  }

  writeI16LE(v: number) {
    const val = v & 0xffff;
    this.buf.push(val & 0xff, (val >> 8) & 0xff);
  }

  writeI32LE(v: number) {
    this.buf.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff);
  }

  writeZeros(count: number) {
    for (let i = 0; i < count; i++) this.buf.push(0);
  }

  private encodeLatinBytes(text: string, maxLen: number): number[] {
    const clean = (text || '').slice(0, maxLen);
    const out: number[] = [];
    for (let i = 0; i < clean.length; i++) {
      const code = clean.charCodeAt(i);
      out.push(code <= 255 ? code : 63);
    }
    return out;
  }

  writeStringByteLength(text: string, fieldLen: number) {
    const bytes = this.encodeLatinBytes(text, fieldLen);
    this.writeU8(bytes.length);
    for (const b of bytes) this.writeU8(b);
    for (let i = bytes.length; i < fieldLen; i++) this.writeU8(0);
  }

  writeStringIntUnused(text: string) {
    const bytes = this.encodeLatinBytes(text, 240);
    this.writeI32LE(bytes.length + 1);
    this.writeU8(bytes.length);
    for (const b of bytes) this.writeU8(b);
  }

  writeStringIntByte(text: string) {
    const bytes = this.encodeLatinBytes(text, 240);
    this.writeI32LE(bytes.length + 1);
    this.writeU8(0);
    for (const b of bytes) this.writeU8(b);
  }

  writeColorHex(hex: string) {
    const clean = (hex || '#F59E0B').replace('#', '');
    const r = parseInt(clean.slice(0, 2) || 'F5', 16) || 245;
    const g = parseInt(clean.slice(2, 4) || '9E', 16) || 158;
    const b = parseInt(clean.slice(4, 6) || '0B', 16) || 11;
    this.writeU8(r);
    this.writeU8(g);
    this.writeU8(b);
    this.writeU8(0);
  }

  toUint8Array(): Uint8Array {
    return new Uint8Array(this.buf);
  }
}

function mapDurationToGp5Byte(dur: NoteDuration): number {
  switch (dur) {
    case '0':
    case '1':
      return -2;
    case '2':
      return -1;
    case '4':
      return 0;
    case '8':
      return 1;
    case '16':
      return 2;
    case '32':
      return 3;
    case '64':
    case '128':
      return 4;
    default:
      return 0;
  }
}

function mapDynamicToGp5Byte(mark: DynamicMark | null | undefined, velocity?: number): number {
  switch (mark) {
    case 'ppp':
      return 1;
    case 'pp':
      return 2;
    case 'p':
      return 3;
    case 'mp':
      return 4;
    case 'mf':
      return 5;
    case 'f':
      return 6;
    case 'ff':
      return 7;
    case 'fff':
      return 8;
    default: {
      const v = velocity ?? 94;
      if (v <= 30) return 1;
      if (v <= 48) return 2;
      if (v <= 64) return 3;
      if (v <= 78) return 4;
      if (v <= 96) return 5;
      if (v <= 112) return 6;
      if (v <= 122) return 7;
      return 8;
    }
  }
}

// 5.6 Genuine Guitar Pro 5 (.gp5) Binary Export
export function exportToGp5Blob(project: TabProject): Blob {
  const w = new Gp5BinaryWriter();
  const initialTempo = Math.max(30, Math.min(300, Math.round(project.bpm || 120)));
  const maxMeasures = Math.max(1, ...project.tracks.map((t) => t.measures.length));
  const tracks = project.tracks.length ? project.tracks : [];
  const refTrack = tracks[0];

  // 1. Version Header (FICHIER GUITAR PRO v5.00 padded to 30 bytes)
  w.writeStringByteLength('FICHIER GUITAR PRO v5.00', 30);

  // 2. Score Information (9 gpReadStringIntUnused + noticeLines=0)
  w.writeStringIntUnused(project.title || 'RiffStudio');
  w.writeStringIntUnused('');
  w.writeStringIntUnused(project.artist || 'RiffStudio');
  w.writeStringIntUnused('');
  w.writeStringIntUnused('');
  w.writeStringIntUnused(project.artist || '');
  w.writeStringIntUnused('RiffStudio');
  w.writeStringIntUnused('RiffStudio');
  w.writeStringIntUnused('');
  w.writeI32LE(0);

  // 3. Lyrics (track=1, 5 empty lines)
  w.writeI32LE(1);
  for (let i = 0; i < 5; i++) {
    w.writeI32LE(1);
    w.writeI32LE(0);
  }

  // 4. Page setup (v500: 28 padding bytes + int16 flags + 10 gpReadStringIntByte strings)
  w.writeZeros(28);
  w.writeI16LE(0);
  for (let i = 0; i < 10; i++) {
    w.writeStringIntByte('');
  }

  // 5. Initial Tempo & Channel Table (4 ports x 16 channels)
  w.writeStringIntByte('');
  w.writeI32LE(initialTempo);
  w.writeI32LE(0);
  w.writeU8(0);

  const trackChannelSlots: Array<{ port: number; channel: number }> = [];
  const channelsData: Array<{ program: number; volume: number; balance: number }> = Array.from(
    { length: 64 },
    () => ({ program: 25, volume: 13, balance: 8 })
  );
  let nextMelodicSlot = 0;
  tracks.forEach((trk) => {
    const isPerc = trk.instrument === 'drums';
    let slotIdx: number;
    if (isPerc) {
      slotIdx = 9;
    } else {
      while (nextMelodicSlot < 64 && nextMelodicSlot % 16 === 9) {
        nextMelodicSlot++;
      }
      slotIdx = Math.min(63, nextMelodicSlot);
      nextMelodicSlot++;
    }
    const portIdx = Math.floor(slotIdx / 16);
    const chIdx = slotIdx % 16;
    trackChannelSlots.push({ port: portIdx, channel: chIdx });
    channelsData[slotIdx] = {
      program: isPerc ? 0 : getGmProgram(trk.instrument),
      volume: Math.max(0, Math.min(16, Math.round((trk.volume / 100) * 16))),
      balance: Math.max(0, Math.min(16, Math.round((trk.pan / 100) * 8 + 8))),
    };
  });

  for (let i = 0; i < 64; i++) {
    const ch = channelsData[i];
    w.writeI32LE(ch.program);
    w.writeU8(ch.volume);
    w.writeU8(ch.balance);
    w.writeZeros(6);
  }

  // 6. Directions (19 int16 = -1 + 4 padding bytes)
  for (let i = 0; i < 19; i++) {
    w.writeI16LE(-1);
  }
  w.writeZeros(4);

  // 7. Bar & Track counts
  w.writeI32LE(maxMeasures);
  w.writeI32LE(tracks.length);

  // 8. MasterBars
  let prevNum = project.timeSignature.numerator || 4;
  let prevDen = project.timeSignature.denominator || 4;
  const masterBarTempos: Array<number | undefined> = [];
  for (let mIdx = 0; mIdx < maxMeasures; mIdx++) {
    const refM = refTrack?.measures[mIdx];
    const num = Math.max(1, Math.min(32, refM?.timeSignature?.numerator || prevNum));
    const den = [1, 2, 4, 8, 16, 32].includes(refM?.timeSignature?.denominator || prevDen)
      ? refM?.timeSignature?.denominator || prevDen
      : 4;

    const numChanged = mIdx === 0 || num !== prevNum;
    const denChanged = mIdx === 0 || den !== prevDen;
    prevNum = num;
    prevDen = den;

    let flags = 0;
    if (numChanged) flags |= 1;
    if (denChanged) flags |= 2;
    if (refM?.repeatStart) flags |= 4;
    if (refM?.repeatEnd && refM.repeatEnd > 1) flags |= 8;
    if (refM?.section && refM.section.trim()) flags |= 32;

    w.writeU8(flags);
    if (flags & 1) w.writeU8(num);
    if (flags & 2) w.writeU8(den);
    if (flags & 8) w.writeU8(Math.min(8, Math.max(2, refM?.repeatEnd || 2)));
    if (flags & 32) {
      w.writeStringIntByte(refM!.section!.trim());
      w.writeColorHex('#F59E0B');
    }
    if ((flags & 3) !== 0) {
      w.writeZeros(4);
    }
    w.writeU8(0); // alternateEndings
    w.writeU8(0); // tripletFeel
    w.writeU8(0); // trailing v500 byte

    let barTempo = refM?.tempo;
    if (!barTempo) {
      for (const trk of tracks) {
        if (trk.measures[mIdx]?.tempo) {
          barTempo = trk.measures[mIdx].tempo;
          break;
        }
      }
    }
    masterBarTempos.push(barTempo);
  }

  // 9. Tracks
  tracks.forEach((trk, tIdx) => {
    const isPerc = trk.instrument === 'drums';
    const isBass = trk.instrument === 'bass_finger' || trk.instrument === 'bass_slap';
    let flags = 8; // isVisibleOnMultiTrack
    if (isPerc) flags |= 1;
    if (trk.solo) flags |= 16;
    if (trk.muted) flags |= 32;

    w.writeU8(flags);
    w.writeStringByteLength(trk.name || `Pista ${tIdx + 1}`, 40);

    const tuning = isPerc
      ? [64, 59, 55, 50, 45, 40]
      : (trk.tuning.length ? trk.tuning : [64, 59, 55, 50, 45, 40]).slice(0, 7);
    const stringCount = Math.max(1, Math.min(7, tuning.length));
    w.writeI32LE(stringCount);
    for (let s = 0; s < 7; s++) {
      w.writeI32LE(s < stringCount ? tuning[s] : 0);
    }

    const slot = trackChannelSlots[tIdx] || { port: 0, channel: 0 };
    w.writeI32LE(slot.port + 1);
    w.writeI32LE(slot.channel + 1);
    w.writeI32LE(slot.channel + 1);
    w.writeI32LE(24); // fret count
    w.writeI32LE(Math.max(0, Math.min(24, trk.capo || 0)));
    w.writeColorHex(trk.color || TRACK_COLORS[tIdx % TRACK_COLORS.length]);

    // v500 track tail
    w.writeU8(3); // staffFlags: showTablature(1) | showStandardNotation(2)
    w.writeZeros(2);
    w.writeU8(0); // MIDI bank
    w.writeU8(0);
    w.writeI32LE(isBass ? 12 : 0); // clef code
    w.writeI32LE(0);
    w.writeI32LE(0);
    w.writeZeros(10);
    w.writeZeros(2);
    w.writeZeros(16); // _readRseBank
  });

  // 10. Bars (ordered barIndex -> trackIndex)
  let prevEmittedTempo = initialTempo;
  for (let mIdx = 0; mIdx < maxMeasures; mIdx++) {
    const barTempo = masterBarTempos[mIdx];
    const shouldEmitTempoChange =
      mIdx > 0 && typeof barTempo === 'number' && barTempo > 0 && barTempo !== prevEmittedTempo;
    if (shouldEmitTempoChange && barTempo) {
      prevEmittedTempo = barTempo;
    }

    tracks.forEach((trk, tIdx) => {
      const isPerc = trk.instrument === 'drums';
      const tuningLen = isPerc ? 6 : Math.max(1, Math.min(7, trk.tuning.length || 6));
      const m = trk.measures[mIdx];
      const beats: TabBeat[] = m?.beats?.length
        ? m.beats.slice(0, 96)
        : [{ id: createId('b'), duration: '1', isRest: true, notes: [] }];

      w.writeU8(0); // v500 bar break byte
      w.writeI32LE(beats.length); // Voice 1 beatCount

      beats.forEach((b, bIdx) => {
        const effTuplet = getEffectiveTuplet(b);
        const isRestBeat = Boolean(b.isRest) || !b.notes || b.notes.length === 0;
        const rawNotes = isRestBeat ? [] : b.notes;

        const noteByStr = new Map<number, TabNote>();
        for (const n of rawNotes) {
          const sIdx = Math.max(0, Math.min(tuningLen - 1, n.string));
          if (!noteByStr.has(sIdx)) {
            noteByStr.set(sIdx, n);
          }
        }

        const hasBeatTap = !isRestBeat && rawNotes.some((n) => n.tap);
        const hasBeatSlap = !isRestBeat && rawNotes.some((n) => n.slap);
        const hasBeatPop = !isRestBeat && rawNotes.some((n) => n.pop);
        const hasBeatFade = !isRestBeat && rawNotes.some((n) => n.fadeIn);
        const hasBeatWhammy = !isRestBeat && rawNotes.some((n) => n.whammy);
        const strokeNote = !isRestBeat ? rawNotes.find((n) => n.pickStroke) : undefined;
        const hasBrush = Boolean(b.brush);
        const hasBeatEffects =
          hasBeatTap || hasBeatSlap || hasBeatPop || hasBeatFade || hasBeatWhammy || Boolean(strokeNote) || hasBrush;

        const beatText =
          b.tempoMarking === 'accelerando'
            ? 'accel.'
            : b.tempoMarking === 'ritardando'
            ? 'rit.'
            : b.tempoMarking === 'a_tempo'
            ? 'a tempo'
            : b.chordName
            ? b.chordName
            : '';

        const emitTempoHere = tIdx === 0 && bIdx === 0 && shouldEmitTempoChange && barTempo;

        let beatFlags = 0;
        if (b.dotted || b.doubleDotted) beatFlags |= 1;
        if (beatText) beatFlags |= 4;
        if (hasBeatEffects) beatFlags |= 8;
        if (emitTempoHere) beatFlags |= 16;
        if (effTuplet) beatFlags |= 32;
        if (isRestBeat) beatFlags |= 64;

        w.writeU8(beatFlags);
        if (beatFlags & 64) {
          w.writeU8(2);
        }
        w.writeI8(mapDurationToGp5Byte(b.duration));
        if (beatFlags & 32) {
          w.writeI32LE(effTuplet!.actual);
        }
        if (beatFlags & 4) {
          w.writeStringIntUnused(beatText);
        }
        if (beatFlags & 8) {
          let beFlags1 = 0;
          let beFlags2 = 0;
          if (hasBeatFade) beFlags1 |= 16;
          if (hasBeatTap || hasBeatSlap || hasBeatPop) beFlags1 |= 32;
          if (hasBrush) beFlags1 |= 64;
          if (strokeNote?.pickStroke) beFlags2 |= 2;
          if (hasBeatWhammy) beFlags2 |= 4;
          w.writeU8(beFlags1);
          w.writeU8(beFlags2);
          if (beFlags1 & 32) {
            w.writeI8(hasBeatTap ? 1 : hasBeatSlap ? 2 : 3);
          }
          if (beFlags2 & 4) {
            w.writeU8(1);
            w.writeI32LE(0);
            w.writeI32LE(3);
            w.writeI32LE(0);
            w.writeI32LE(0);
            w.writeU8(0);
            w.writeI32LE(30);
            w.writeI32LE(-100);
            w.writeU8(0);
            w.writeI32LE(60);
            w.writeI32LE(0);
            w.writeU8(0);
          }
          if (beFlags1 & 64) {
            w.writeU8(b.brush === 'up' ? 2 : 0);
            w.writeU8(b.brush === 'down' ? 2 : 0);
          }
          if (beFlags2 & 2) {
            w.writeI8(strokeNote!.pickStroke === 'down' ? 2 : 1);
          }
        }
        if (beatFlags & 16) {
          const safeBarTempo = Math.max(30, Math.min(300, Math.round(barTempo!)));
          w.writeI8(-1);
          w.writeZeros(16);
          w.writeI8(-1);
          w.writeI8(-1);
          w.writeI8(-1);
          w.writeI8(-1);
          w.writeI8(-1);
          w.writeI8(-1);
          w.writeStringIntByte('');
          w.writeI32LE(safeBarTempo);
          w.writeI8(0);
          w.writeU8(0);
          w.writeI8(-1);
        }

        let stringFlags = 0;
        const orderedStrings: number[] = [];
        for (let sIdx = 0; sIdx < tuningLen; sIdx++) {
          if (noteByStr.has(sIdx)) {
            stringFlags |= 1 << (6 - sIdx);
            orderedStrings.push(sIdx);
          }
        }
        w.writeU8(stringFlags);

        for (const sIdx of orderedStrings) {
          const n = noteByStr.get(sIdx)!;
          const hasBend = Boolean(n.bend && n.bend > 0);
          const hasHopo = Boolean(n.hammerOn || n.pullOff);
          const hasSlide = Boolean(n.slide || n.slideIn || n.slideOut);
          const hasHarmonic = Boolean(n.harmonic || n.pinchHarmonic);
          const hasVibrato = Boolean(n.vibrato || n.wideVibrato);
          const hasNoteFx =
            hasBend ||
            hasHopo ||
            Boolean(n.letRing) ||
            Boolean(n.staccato) ||
            Boolean(n.palmMute) ||
            Boolean(n.tremolo) ||
            hasSlide ||
            hasHarmonic ||
            Boolean(n.trill) ||
            hasVibrato;

          let nFlags = 32 | 16;
          if (n.heavyAccent) nFlags |= 2;
          else if (n.accent) nFlags |= 64;
          if (n.ghost) nFlags |= 4;
          if (hasNoteFx) nFlags |= 8;

          w.writeU8(nFlags);
          w.writeU8(n.dead ? 3 : n.tie ? 2 : 1);
          w.writeI8(mapDynamicToGp5Byte(b.dynamicMark, n.velocity));
          const fretVal = isPerc
            ? Math.max(27, Math.min(87, Math.round(n.fret || 36)))
            : Math.max(0, Math.min(24, Math.round(n.fret || 0)));
          w.writeI8(fretVal);
          w.writeU8(0);

          if (nFlags & 8) {
            let ne1 = 0;
            let ne2 = 0;
            if (hasBend) ne1 |= 1;
            if (hasHopo) ne1 |= 2;
            if (n.letRing) ne1 |= 8;
            if (n.staccato) ne2 |= 1;
            if (n.palmMute) ne2 |= 2;
            if (n.tremolo) ne2 |= 4;
            if (hasSlide) ne2 |= 8;
            if (hasHarmonic) ne2 |= 16;
            if (n.trill) ne2 |= 32;
            if (hasVibrato) ne2 |= 64;

            w.writeU8(ne1);
            w.writeU8(ne2);

            if (ne1 & 1) {
              const bendValGp = Math.round((n.bend || 2) * 50);
              w.writeU8(1);
              w.writeI32LE(0);
              w.writeI32LE(3);
              w.writeI32LE(0);
              w.writeI32LE(0);
              w.writeU8(0);
              w.writeI32LE(30);
              w.writeI32LE(bendValGp);
              w.writeU8(0);
              w.writeI32LE(60);
              w.writeI32LE(bendValGp);
              w.writeU8(0);
            }
            if (ne2 & 4) {
              w.writeU8(2);
            }
            if (ne2 & 8) {
              let slideBits = 0;
              if (n.slide) slideBits |= 1;
              if (n.slideOut) slideBits |= 4;
              if (n.slideIn) slideBits |= 16;
              w.writeI8(slideBits || 1);
            }
            if (ne2 & 16) {
              if (n.pinchHarmonic) {
                w.writeU8(3);
                w.writeU8(12);
              } else {
                w.writeU8(1);
              }
            }
            if (ne2 & 32) {
              w.writeU8(Math.min(24, fretVal + 2));
              w.writeU8(1);
            }
          }
        }

        // v500 beat trailing flags2
        w.writeI16LE(0);
      });

      // Voice 2 (empty in v500)
      w.writeI32LE(0);
    });
  }

  return new Blob([new Uint8Array(w.toUint8Array())], { type: 'application/octet-stream' });
}

function consolidateImportedProjectRests(proj: TabProject): TabProject {
  return {
    ...proj,
    tracks: proj.tracks.map((t) => ({
      ...t,
      measures: t.measures.map((m) => ({
        ...m,
        beats: consolidateRestsInMeasure(m.beats || [], m.timeSignature || proj.timeSignature),
      })),
    })),
  };
}

// 6. Native Luthier JSON Project Export & Universal Import (GP3/GP4/GP5/GPX/GP/MusicXML/MIDI/JSON)
export function exportToProjectJsonBlob(project: TabProject): Blob {
  return new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' });
}

export async function importProjectFile(file: File, ownerId: string): Promise<TabProject> {
  const lower = file.name.toLowerCase();

  if (lower.endsWith('.mid') || lower.endsWith('.midi')) {
    const buf = await file.arrayBuffer();
    return consolidateImportedProjectRests(
      parseBasicMidiToProject(new Uint8Array(buf), file.name.replace(/\.(mid|midi)$/i, ''), ownerId)
    );
  }

  if (lower.endsWith('.json') || lower.endsWith('.luthier.json')) {
    const text = await file.text();
    const parsed = JSON.parse(text) as TabProject;
    if (!parsed || !Array.isArray(parsed.tracks) || parsed.tracks.length === 0) {
      throw new Error('El archivo JSON no contiene pistas válidas de RiffStudio.');
    }
    return consolidateImportedProjectRests({
      ...parsed,
      id: createId('proj'),
      ownerId,
      updatedAtMs: Date.now(),
      syncStatus: 'local',
    });
  }

  // Try Guitar Pro (.gp, .gp3, .gp4, .gp5, .gpx), MusicXML (.musicxml, .mxl, .xml), Capella, AlphaTex
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  try {
    return parseGuitarProToProject(bytes, file.name, ownerId);
  } catch (gpErr) {
    // Fallback check if it's JSON saved without .json extension
    try {
      const text = new TextDecoder().decode(bytes);
      if (text.trim().startsWith('{')) {
        const parsed = JSON.parse(text) as TabProject;
        if (parsed && Array.isArray(parsed.tracks) && parsed.tracks.length > 0) {
          return {
            ...parsed,
            id: createId('proj'),
            ownerId,
            updatedAtMs: Date.now(),
            syncStatus: 'local',
          };
        }
      }
    } catch {
      // Ignore JSON fallback error
    }
    const msg = gpErr instanceof Error ? gpErr.message : 'Formato no compatible.';
    throw new Error(`No se pudo abrir "${file.name}" (${msg}). Soporta .gp, .gp3, .gp4, .gp5, .gpx, .musicxml, .mid y .luthier.json.`);
  }
}

function parseBasicMidiToProject(data: Uint8Array, title: string, ownerId: string): TabProject {
  if (data.length < 14 || String.fromCharCode(...data.slice(0, 4)) !== 'MThd') {
    throw new Error('Archivo MIDI no válido.');
  }
  const division = (data[12] << 8) | data[13];
  const ppq = division > 0 ? division : 480;
  let offset = 14;

  const tempoEvents: { tick: number; bpm: number }[] = [];
  const timeSigEvents: { tick: number; numerator: number; denominator: 2 | 4 | 8 | 16 }[] = [];
  const rawTracks: {
    notes: { tick: number; midi: number; channel: number }[];
    program: number;
    isDrum: boolean;
  }[] = [];

  let globalMaxTick = 0;

  while (offset + 8 < data.length) {
    const chunkId = String.fromCharCode(...data.slice(offset, offset + 4));
    const chunkLen =
      (data[offset + 4] << 24) | (data[offset + 5] << 16) | (data[offset + 6] << 8) | data[offset + 7];
    offset += 8;
    if (chunkId === 'MTrk' && offset + chunkLen <= data.length) {
      const end = offset + chunkLen;
      let p = offset;
      let tick = 0;
      let runningStatus = 0;
      let program = 25;
      const notes: { tick: number; midi: number; channel: number }[] = [];

      while (p < end) {
        let delta = 0;
        while (p < end) {
          const b = data[p++];
          delta = (delta << 7) | (b & 0x7f);
          if ((b & 0x80) === 0) break;
        }
        tick += delta;
        if (p >= end) break;
        let status = data[p];
        if (status < 0x80) {
          status = runningStatus;
        } else {
          p++;
          if (status < 0xf0) runningStatus = status;
        }

        if (status === 0xff) {
          const metaType = data[p++];
          let len = 0;
          while (p < end) {
            const b = data[p++];
            len = (len << 7) | (b & 0x7f);
            if ((b & 0x80) === 0) break;
          }
          if (metaType === 0x51 && len === 3 && p + 3 <= end) {
            const mpqn = (data[p] << 16) | (data[p + 1] << 8) | data[p + 2];
            if (mpqn > 0) {
              tempoEvents.push({
                tick,
                bpm: Math.max(30, Math.min(300, Math.round(60000000 / mpqn))),
              });
            }
          } else if (metaType === 0x58 && len >= 2 && p + 2 <= end) {
            const num = Math.max(1, Math.min(16, data[p]));
            const denVal = Math.pow(2, data[p + 1]);
            const den = ([2, 4, 8, 16].includes(denVal) ? denVal : 4) as 2 | 4 | 8 | 16;
            timeSigEvents.push({ tick, numerator: num, denominator: den });
          }
          p += len;
        } else if (status === 0xf0 || status === 0xf7) {
          let len = 0;
          while (p < end) {
            const b = data[p++];
            len = (len << 7) | (b & 0x7f);
            if ((b & 0x80) === 0) break;
          }
          p += len;
        } else {
          const cmd = status & 0xf0;
          const ch = status & 0x0f;
          if (cmd === 0xc0) {
            program = data[p++];
          } else if (cmd === 0xd0) {
            p += 1;
          } else {
            const d1 = data[p++];
            const d2 = data[p++];
            if (cmd === 0x90 && d2 > 0) {
              notes.push({ tick, midi: d1, channel: ch });
              if (tick > globalMaxTick) globalMaxTick = tick;
            }
          }
        }
      }

      if (notes.length > 0) {
        rawTracks.push({
          notes,
          program,
          isDrum: notes[0].channel === 9,
        });
      }
      offset += chunkLen;
    } else {
      break;
    }
  }

  if (rawTracks.length === 0) {
    throw new Error('No se encontraron notas reproducibles en el archivo MIDI.');
  }

  tempoEvents.sort((a, b) => a.tick - b.tick);
  timeSigEvents.sort((a, b) => a.tick - b.tick);

  const initialBpm = tempoEvents[0]?.bpm || 120;
  const baseTs = timeSigEvents[0]
    ? { numerator: timeSigEvents[0].numerator, denominator: timeSigEvents[0].denominator }
    : { numerator: 4, denominator: 4 as const };

  // Build global measure boundaries respecting time signatures
  const measureBounds: {
    startTick: number;
    endTick: number;
    ts: { numerator: number; denominator: 2 | 4 | 8 | 16 };
    tempo?: number;
  }[] = [];
  let cursorTick = 0;
  let lastTempo = initialBpm;
  for (let m = 0; m < 360; m++) {
    if (m > 0 && cursorTick > globalMaxTick) break;
    let activeTs = baseTs;
    for (const tse of timeSigEvents) {
      if (tse.tick <= cursorTick) {
        activeTs = { numerator: tse.numerator, denominator: tse.denominator };
      }
    }
    const ticksPerBar = Math.max(ppq, Math.round(ppq * activeTs.numerator * (4 / activeTs.denominator)));
    const barEnd = cursorTick + ticksPerBar;

    let barTempo: number | undefined;
    for (const te of tempoEvents) {
      if (te.tick >= cursorTick && te.tick < barEnd) {
        barTempo = te.bpm;
      }
    }
    if (m === 0 && !barTempo) {
      barTempo = initialBpm;
    }
    if (barTempo) {
      lastTempo = barTempo;
    }
    measureBounds.push({
      startTick: cursorTick,
      endTick: barEnd,
      ts: activeTs,
      tempo: barTempo ?? (m === 0 ? lastTempo : undefined),
    });
    cursorTick = barEnd;
  }

  const tracks: TabTrack[] = rawTracks.slice(0, 12).map((rt, idx) => {
    const isDrum = rt.isDrum;
    const instrument = mapGmProgramToInstrument(rt.program, isDrum);
    const tuning = isDrum
      ? [...DRUM_TUNING]
      : instrument.startsWith('bass')
      ? [43, 38, 33, 28]
      : [64, 59, 55, 50, 45, 40];

    const measures: TabMeasure[] = measureBounds.map((mb, mIdx) => {
      const eighthTicks = ppq / 2;
      const numEighths = Math.max(2, Math.round((mb.endTick - mb.startTick) / eighthTicks));
      const beats = Array.from({ length: numEighths }, (_, bIdx) => {
        const bStart = mb.startTick + bIdx * eighthTicks;
        const bEnd = bStart + eighthTicks;
        const beatNotes = rt.notes.filter((n) => n.tick >= bStart && n.tick < bEnd);
        if (beatNotes.length === 0) {
          return { id: createId('b'), duration: '8' as NoteDuration, isRest: true, notes: [] };
        }
        const mapped: TabNote[] = [];
        beatNotes.slice(0, 6).forEach((n) => {
          if (isDrum) {
            mapped.push({ string: 5, fret: n.midi });
            return;
          }
          let bestStr = 0;
          let bestFret = 0;
          let minDist = 999;
          tuning.forEach((openMidi, sIdx) => {
            const f = n.midi - openMidi;
            if (f >= 0 && f <= 22 && f < minDist && !mapped.some((m) => m.string === sIdx)) {
              minDist = f;
              bestStr = sIdx;
              bestFret = f;
            }
          });
          if (!mapped.some((m) => m.string === bestStr)) {
            mapped.push({ string: bestStr, fret: Math.max(0, Math.min(22, bestFret)) });
          }
        });
        return { id: createId('b'), duration: '8' as NoteDuration, notes: mapped };
      });
      return {
        id: createId('m'),
        number: mIdx + 1,
        timeSignature: mb.ts,
        tempo: mb.tempo,
        beats,
      };
    });

    return {
      id: createId('trk'),
      name: isDrum ? 'Batería Importada' : `Pista MIDI ${idx + 1}`,
      instrument,
      tuning,
      strings: tuning.length,
      volume: 82,
      pan: 0,
      muted: false,
      solo: false,
      color: TRACK_COLORS[idx % TRACK_COLORS.length],
      tone: { ...DEFAULT_TONES[instrument] },
      measures,
    };
  });

  return {
    id: createId('proj'),
    ownerId,
    title,
    artist: 'Importación MIDI',
    bpm: initialBpm,
    keySignature: 'C',
    timeSignature: baseTs,
    tracks,
    updatedAtMs: Date.now(),
    syncStatus: 'local',
  };
}

// 7. Multi-Page Vector PDF Score & Tablature Exporter (Zero external deps)
function escapePdfText(text: string): string {
  // Replace non-WinAnsi characters safely and escape PDF parentheses/backslashes
  const normalized = text
    .replace(/𝄐/g, 'ferm.')
    .replace(/⌒/g, '~')
    .replace(/[^\x20-\x7e\xa0-\xff]/g, '');
  return normalized.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function encodeWinAnsiBytes(str: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(str.length));
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    bytes[i] = code <= 0xff ? code : 0x3f;
  }
  return bytes;
}

export function exportToPdfBlob(project: TabProject): Blob {
  const PAGE_W = 595.28; // A4 portrait pt
  const PAGE_H = 841.89;
  const MARGIN_X = 36;
  const CONTENT_W = PAGE_W - MARGIN_X * 2;
  const pageStreams: string[] = [];

  const tracks = project.tracks.length > 0 ? project.tracks : [];
  tracks.forEach((track, tIdx) => {
    const isDrum = track.instrument === 'drums';
    const strCount = Math.max(4, Math.min(8, track.strings || 6));
    const strGap = 7.5;
    const scoreH = 24;
    const tabH = (strCount - 1) * strGap;
    const systemH = 18 + scoreH + 14 + tabH + 22;

    let commands: string[] = [];
    let curY = PAGE_H - 42;

    const pushPageHeader = (cont: boolean) => {
      commands.push(`0.08 0.1 0.16 rg`);
      commands.push(`BT /F2 14 Tf ${MARGIN_X} ${curY} Td (${escapePdfText(project.title || 'RiffStudio')}${cont ? ' (cont.)' : ''}) Tj ET`);
      curY -= 15;
      commands.push(
        `0.35 0.4 0.5 rg BT /F1 9 Tf ${MARGIN_X} ${curY} Td (${escapePdfText(
          `${project.artist || 'RiffStudio'}  |  Pista ${tIdx + 1}: ${track.name}  |  ${project.bpm} BPM  |  ${project.timeSignature.numerator}/${project.timeSignature.denominator}  |  ${project.keySignature}`
        )}) Tj ET`
      );
      curY -= 12;
      commands.push(`0.8 0.82 0.86 RG 0.6 w ${MARGIN_X} ${curY} m ${PAGE_W - MARGIN_X} ${curY} l S`);
      curY -= 18;
    };

    pushPageHeader(false);

    const BARS_PER_ROW = 4;
    for (let rowStart = 0; rowStart < track.measures.length; rowStart += BARS_PER_ROW) {
      if (curY - systemH < 44) {
        pageStreams.push(commands.join('\n'));
        commands = [];
        curY = PAGE_H - 42;
        pushPageHeader(true);
      }

      const rowMeasures = track.measures.slice(rowStart, rowStart + BARS_PER_ROW);
      const colW = CONTENT_W / Math.max(1, rowMeasures.length);

      const scoreTop = curY - 12;
      const tabTop = scoreTop - scoreH - 14;
      const tabBottom = tabTop - tabH;

      // Draw 5 standard notation lines + N tab lines across system
      commands.push(`0.72 0.75 0.8 RG 0.45 w`);
      for (let l = 0; l < 5; l++) {
        const y = scoreTop - l * 5;
        commands.push(`${MARGIN_X} ${y.toFixed(2)} m ${(MARGIN_X + colW * rowMeasures.length).toFixed(2)} ${y.toFixed(2)} l S`);
      }
      commands.push(`0.55 0.6 0.68 RG 0.5 w`);
      for (let s = 0; s < strCount; s++) {
        const y = tabTop - s * strGap;
        commands.push(`${MARGIN_X} ${y.toFixed(2)} m ${(MARGIN_X + colW * rowMeasures.length).toFixed(2)} ${y.toFixed(2)} l S`);
      }

      // Draw Clef & TAB labels on left edge
      commands.push(
        `0.12 0.15 0.22 rg BT /F2 8 Tf ${(MARGIN_X + 2).toFixed(1)} ${(scoreTop - 13).toFixed(1)} Td (${isDrum ? 'DRUM' : track.instrument.startsWith('bass') ? 'F4' : 'G2'}) Tj ET`
      );
      commands.push(
        `BT /F2 8 Tf ${(MARGIN_X + 2).toFixed(1)} ${(tabTop - tabH * 0.5 - 3).toFixed(1)} Td (TAB) Tj ET`
      );

      rowMeasures.forEach((m, colIdx) => {
        const barX = MARGIN_X + colIdx * colW;
        const barEndX = barX + colW;
        const innerLeft = barX + (colIdx === 0 ? 22 : 6);
        const innerW = Math.max(24, barEndX - innerLeft - 4);

        // Barlines & measure number
        commands.push(`0.2 0.24 0.32 RG 0.8 w`);
        commands.push(`${barX.toFixed(2)} ${scoreTop.toFixed(2)} m ${barX.toFixed(2)} ${tabBottom.toFixed(2)} l S`);
        if (colIdx === rowMeasures.length - 1) {
          commands.push(`${barEndX.toFixed(2)} ${scoreTop.toFixed(2)} m ${barEndX.toFixed(2)} ${tabBottom.toFixed(2)} l S`);
        }
        commands.push(
          `0.35 0.4 0.5 rg BT /F2 7.5 Tf ${(barX + 3).toFixed(1)} ${(curY - 3).toFixed(1)} Td (${m.number}${m.section ? ' ' + escapePdfText(m.section) : ''}${m.tempo ? ' = ' + m.tempo : ''}) Tj ET`
        );

        const totalQ = Math.max(
          0.5,
          m.beats.reduce((acc, b) => acc + beatDurationToQuarterBeats(b), 0)
        );
        let accQ = 0;

        m.beats.forEach((b) => {
          const bq = beatDurationToQuarterBeats(b);
          const bx = innerLeft + (accQ / totalQ) * innerW + 2;
          accQ += bq;

          if (b.chordName) {
            commands.push(
              `0.65 0.35 0.05 rg BT /F2 7 Tf ${bx.toFixed(1)} ${(scoreTop + 5).toFixed(1)} Td (${escapePdfText(b.chordName)}) Tj ET`
            );
          }
          const dynOrTempo = b.dynamicMark || (b.dynamicChange === 'crescendo' ? 'cresc.' : b.dynamicChange === 'diminuendo' ? 'dim.' : '') || (b.tempoMarking === 'accelerando' ? 'accel.' : b.tempoMarking === 'ritardando' ? 'rit.' : '');
          if (dynOrTempo) {
            commands.push(
              `0.15 0.38 0.65 rg BT /F2 6.5 Tf ${bx.toFixed(1)} ${(tabBottom - 9).toFixed(1)} Td (${escapePdfText(dynOrTempo)}) Tj ET`
            );
          }

          if (b.isRest || b.notes.length === 0) {
            commands.push(
              `0.45 0.5 0.58 rg BT /F3 7 Tf ${bx.toFixed(1)} ${(scoreTop - 12).toFixed(1)} Td (z${b.duration}) Tj ET`
            );
          } else {
            b.notes.forEach((n) => {
              const strIdx = Math.max(0, Math.min(strCount - 1, n.string));
              const yTab = tabTop - strIdx * strGap - 2.3;
              const fretLabel = n.dead ? 'x' : n.tie ? `(${n.fret})` : String(n.fret);
              commands.push(`1 1 1 rg ${(bx - 2).toFixed(1)} ${(yTab - 1).toFixed(1)} 10 7.5 re f`);
              commands.push(
                `0.06 0.08 0.14 rg BT /F3 7.5 Tf ${bx.toFixed(1)} ${yTab.toFixed(1)} Td (${escapePdfText(fretLabel)}) Tj ET`
              );

              // Notehead on standard staff
              const midi = (track.tuning[strIdx] ?? 52) + (track.capo || 0) + n.fret;
              const stepsFromE4 = Math.round((midi - 64) * 0.583);
              const clampedOffset = Math.max(-8, Math.min(12, isDrum ? (5 - strIdx) * 1.5 : stepsFromE4));
              const ny = scoreTop - 20 + clampedOffset * 2.5;
              const clampedNy = Math.max(scoreTop - 24, Math.min(scoreTop + 2, ny));
              commands.push(`0.08 0.1 0.16 rg ${bx.toFixed(2)} ${clampedNy.toFixed(2)} 3.2 2.4 re f`);
              if (b.duration !== '1' && b.duration !== '0') {
                commands.push(`0.08 0.1 0.16 RG 0.6 w ${(bx + 3).toFixed(2)} ${clampedNy.toFixed(2)} m ${(bx + 3).toFixed(2)} ${(clampedNy + 11).toFixed(2)} l S`);
              }
            });
          }
        });
      });

      curY -= systemH;
    }

    pageStreams.push(commands.join('\n'));
  });

  if (pageStreams.length === 0) {
    pageStreams.push(`0.1 0.1 0.1 rg BT /F2 12 Tf 40 780 Td (${escapePdfText(project.title || 'RiffStudio')}) Tj ET`);
  }

  // Assemble valid PDF 1.4 object table
  const objects: string[] = [];
  const pageObjIds: number[] = [];
  const font1Id = 3;
  const font2Id = 4;
  const font3Id = 5;

  objects.push(`1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj`);
  objects.push(''); // placeholder for 2 0 obj (Pages)
  objects.push(`3 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >> endobj`);
  objects.push(`4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >> endobj`);
  objects.push(`5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold /Encoding /WinAnsiEncoding >> endobj`);

  let nextId = 6;
  pageStreams.forEach((stream) => {
    const contentId = nextId++;
    const pageId = nextId++;
    pageObjIds.push(pageId);
    objects.push(`${contentId} 0 obj << /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj`);
    objects.push(
      `${pageId} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W.toFixed(2)} ${PAGE_H.toFixed(2)}] /Resources << /Font << /F1 ${font1Id} 0 R /F2 ${font2Id} 0 R /F3 ${font3Id} 0 R >> >> /Contents ${contentId} 0 R >> endobj`
    );
  });

  objects[1] = `2 0 obj << /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjIds.length} >> endobj`;

  let body = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(body.length);
    body += obj + '\n';
  }
  const xrefPos = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;

  return new Blob([encodeWinAnsiBytes(body)], { type: 'application/pdf' });
}

export type ProjectExportFormat =
  | 'gp5'
  | 'gp'
  | 'pdf'
  | 'musicxml'
  | 'xml'
  | 'mid'
  | 'txt'
  | 'json'
  | 'wav16'
  | 'wav24'
  | 'webm'
  | 'ogg';

export async function serializeProjectToFormat(
  project: TabProject,
  format: ProjectExportFormat,
  baseName?: string
): Promise<{
  blob: Blob;
  fileName: string;
  description: string;
  mimeType: string;
  extensions: string[];
  ext: string;
}> {
  const safeSlug =
    (baseName || project.title || 'luthier_proyecto')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '') || 'luthier_proyecto';

  switch (format) {
    case 'gp5':
      return {
        blob: exportToGp5Blob(project),
        fileName: `${safeSlug}.gp5`,
        description: 'Archivo Guitar Pro 5 (.gp5)',
        mimeType: 'application/octet-stream',
        extensions: ['.gp5'],
        ext: 'gp5',
      };
    case 'gp':
      return {
        blob: exportToGuitarProBlob(project),
        fileName: `${safeSlug}.gp`,
        description: 'Archivo Guitar Pro (.gp)',
        mimeType: 'application/octet-stream',
        extensions: ['.gp'],
        ext: 'gp',
      };
    case 'pdf':
      return {
        blob: exportToPdfBlob(project),
        fileName: `${safeSlug}.pdf`,
        description: 'Documento PDF Partitura y Tablatura (.pdf)',
        mimeType: 'application/pdf',
        extensions: ['.pdf'],
        ext: 'pdf',
      };
    case 'musicxml':
      return {
        blob: exportToMusicXmlBlob(project),
        fileName: `${safeSlug}.musicxml`,
        description: 'Partitura MusicXML (.musicxml)',
        mimeType: 'application/vnd.recordare.musicxml+xml',
        extensions: ['.musicxml', '.xml'],
        ext: 'musicxml',
      };
    case 'xml':
      return {
        blob: exportToMusicXmlBlob(project),
        fileName: `${safeSlug}.xml`,
        description: 'Partitura XML (.xml)',
        mimeType: 'application/xml',
        extensions: ['.xml', '.musicxml'],
        ext: 'xml',
      };
    case 'mid':
      return {
        blob: exportToMidiBlob(project),
        fileName: `${safeSlug}.mid`,
        description: 'Archivo MIDI Estándar (.mid)',
        mimeType: 'audio/midi',
        extensions: ['.mid', '.midi'],
        ext: 'mid',
      };
    case 'txt':
      return {
        blob: exportToAsciiTabBlob(project),
        fileName: `${safeSlug}_tab.txt`,
        description: 'Tablatura ASCII (.txt)',
        mimeType: 'text/plain',
        extensions: ['.txt'],
        ext: 'txt',
      };
    case 'json':
      return {
        blob: exportToProjectJsonBlob(project),
        fileName: `${safeSlug}.luthier.json`,
        description: 'Proyecto RiffStudio (.luthier.json)',
        mimeType: 'application/json',
        extensions: ['.json'],
        ext: 'json',
      };
    case 'wav16':
      return {
        blob: await exportToWavBlob(project, 16),
        fileName: `${safeSlug}_16bit.wav`,
        description: 'Audio WAV 16-bit (.wav)',
        mimeType: 'audio/wav',
        extensions: ['.wav'],
        ext: 'wav',
      };
    case 'wav24':
      return {
        blob: await exportToWavBlob(project, 24),
        fileName: `${safeSlug}_24bit.wav`,
        description: 'Audio WAV Master 24-bit (.wav)',
        mimeType: 'audio/wav',
        extensions: ['.wav'],
        ext: 'wav',
      };
    case 'webm': {
      const { blob, ext } = await exportToEncodedAudioBlob(project, 'audio/webm;codecs=opus');
      return {
        blob,
        fileName: `${safeSlug}.${ext}`,
        description: `Audio WebM Opus (.${ext})`,
        mimeType: blob.type || 'audio/webm',
        extensions: [`.${ext}`],
        ext,
      };
    }
    case 'ogg': {
      const { blob, ext } = await exportToEncodedAudioBlob(project, 'audio/ogg;codecs=opus');
      return {
        blob,
        fileName: `${safeSlug}.${ext}`,
        description: `Audio Ogg Opus (.${ext})`,
        mimeType: blob.type || 'audio/ogg',
        extensions: [`.${ext}`],
        ext,
      };
    }
  }
}

export function formatExtensionToSaveFormat(fileName: string): ProjectExportFormat {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.gp5') || lower.endsWith('.gp4') || lower.endsWith('.gp3')) return 'gp5';
  if (lower.endsWith('.musicxml')) return 'musicxml';
  if (lower.endsWith('.xml')) return 'xml';
  if (lower.endsWith('.mid') || lower.endsWith('.midi')) return 'mid';
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.txt')) return 'txt';
  if (lower.endsWith('.json')) return 'json';
  return 'gp';
}

export interface BrowserFileHandle {
  name?: string;
  getFile?: () => Promise<File>;
  queryPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
  requestPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
  createWritable: () => Promise<{
    write: (data: Blob) => Promise<void>;
    close: () => Promise<void>;
  }>;
}

export interface BrowserDirectoryHandle {
  name: string;
  getFileHandle: (name: string, opts?: { create?: boolean }) => Promise<BrowserFileHandle>;
  getDirectoryHandle: (name: string, opts?: { create?: boolean }) => Promise<BrowserDirectoryHandle>;
}

export async function writeBlobToFileHandle(handle: BrowserFileHandle, blob: Blob): Promise<void> {
  if (typeof handle.queryPermission === 'function') {
    const perm = await handle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted' && typeof handle.requestPermission === 'function') {
      const next = await handle.requestPermission({ mode: 'readwrite' });
      if (next !== 'granted') {
        throw new Error('Permiso de escritura denegado sobre el archivo original.');
      }
    }
  }
  const writable = await handle.createWritable();
  await writable.write(blob);
  await writable.close();
}

export async function pickDirectoryHandle(): Promise<
  { status: 'picked'; handle: BrowserDirectoryHandle } | { status: 'cancelled' } | { status: 'unsupported' }
> {
  const win = window as unknown as {
    showDirectoryPicker?: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<BrowserDirectoryHandle>;
  };
  if (typeof win.showDirectoryPicker !== 'function') {
    return { status: 'unsupported' };
  }
  try {
    const dir = await win.showDirectoryPicker({ mode: 'readwrite' });
    return { status: 'picked', handle: dir };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { status: 'cancelled' };
    }
    return { status: 'unsupported' };
  }
}

export async function openProjectFileWithNativePicker(
  ownerId: string
): Promise<
  | { status: 'opened'; project: TabProject; handle: BrowserFileHandle; fileName: string; format: ProjectExportFormat }
  | { status: 'cancelled' }
  | { status: 'fallback_needed' }
> {
  const win = window as unknown as {
    showOpenFilePicker?: (opts?: {
      multiple?: boolean;
      types?: { description?: string; accept: Record<string, string[]> }[];
    }) => Promise<BrowserFileHandle[]>;
  };
  if (typeof win.showOpenFilePicker !== 'function') {
    return { status: 'fallback_needed' };
  }
  try {
    const handles = await win.showOpenFilePicker({
      multiple: false,
      types: [
        {
          description: 'Archivos de tablatura y partitura',
          accept: {
            'application/octet-stream': ['.gp', '.gp3', '.gp4', '.gp5', '.gpx', '.cap', '.tex'],
            'application/vnd.recordare.musicxml+xml': ['.musicxml', '.xml'],
            'audio/midi': ['.mid', '.midi'],
            'application/json': ['.json'],
          },
        },
      ],
    });
    const handle = handles?.[0];
    if (!handle || typeof handle.getFile !== 'function') return { status: 'cancelled' };
    const file = await handle.getFile();
    const project = await importProjectFile(file, ownerId);
    const fmt = formatExtensionToSaveFormat(file.name);
    project.sourceFileName = file.name;
    project.sourceFileExt = fmt;
    return { status: 'opened', project, handle, fileName: file.name, format: fmt };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { status: 'cancelled' };
    }
    return { status: 'fallback_needed' };
  }
}

export function triggerBlobDownload(blob: Blob, filename: string): string {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 120000);
  return url;
}

export interface SaveFileResult {
  method: 'picker' | 'folder' | 'download';
  cancelled?: boolean;
  downloadUrl?: string;
  fileName: string;
  folderName?: string;
  fileHandle?: BrowserFileHandle;
}

export async function saveBlobWithFolderPicker(
  blob: Blob,
  suggestedName: string,
  description = 'Archivo RiffStudio',
  mimeType = 'application/octet-stream',
  extensions: string[] = ['.json'],
  targetDirectory?: BrowserDirectoryHandle | null
): Promise<SaveFileResult> {
  if (targetDirectory) {
    try {
      const fh = await targetDirectory.getFileHandle(suggestedName, { create: true });
      await writeBlobToFileHandle(fh, blob);
      return {
        method: 'folder',
        fileName: suggestedName,
        folderName: targetDirectory.name,
        fileHandle: fh,
      };
    } catch {
      // Fall through to save picker or download
    }
  }

  const win = window as unknown as {
    showSaveFilePicker?: (opts?: {
      suggestedName?: string;
      types?: { description?: string; accept: Record<string, string[]> }[];
    }) => Promise<BrowserFileHandle>;
  };

  if (typeof win.showSaveFilePicker === 'function') {
    try {
      const handle = await win.showSaveFilePicker({
        suggestedName,
        types: [
          {
            description,
            accept: { [mimeType]: extensions },
          },
        ],
      });
      await writeBlobToFileHandle(handle, blob);
      return {
        method: 'picker',
        fileName: handle.name || suggestedName,
        fileHandle: handle,
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return { method: 'picker', cancelled: true, fileName: suggestedName };
      }
      // SecurityError or unsupported embedded iframe -> fall through cleanly to blob download
    }
  }

  const downloadUrl = triggerBlobDownload(blob, suggestedName);
  return {
    method: 'download',
    downloadUrl,
    fileName: suggestedName,
  };
}

let crc32Table: Uint32Array | null = null;
function getCrc32Table(): Uint32Array {
  if (crc32Table) return crc32Table;
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  crc32Table = table;
  return table;
}

function computeCrc32(bytes: Uint8Array): number {
  const table = getCrc32Table();
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function buildZipBlob(entries: { path: string; data: Uint8Array }[]): Blob {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.path.replace(/^\/+/, ''));
    const data = entry.data;
    const crc = computeCrc32(data);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // Version needed
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // Compression: 0 (STORE)
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0x5421, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5421, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    localParts.push(localHeader, data);
    centralParts.push(centralHeader);
    offset += localHeader.length + data.length;
  }

  let centralSize = 0;
  for (const part of centralParts) centralSize += part.length;

  const endRecord = new Uint8Array(22);
  const ev = new DataView(endRecord.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const blobParts: BlobPart[] = [
    ...localParts.map((u) => new Uint8Array(u)),
    ...centralParts.map((u) => new Uint8Array(u)),
    new Uint8Array(endRecord),
  ];
  return new Blob(blobParts, { type: 'application/zip' });
}

export interface SaveFolderStemsResult {
  method: 'folder' | 'zip';
  cancelled?: boolean;
  folderName: string;
  fileName?: string;
  zipBlob?: Blob;
  downloadUrl?: string;
  count: number;
}

export async function saveStemsIntoCreatedFolder(
  folderName: string,
  files: { fileName: string; blob: Blob }[]
): Promise<SaveFolderStemsResult> {
  const win = window as unknown as {
    showDirectoryPicker?: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<BrowserDirectoryHandle>;
  };

  if (typeof win.showDirectoryPicker === 'function') {
    try {
      const parentDir = await win.showDirectoryPicker({ mode: 'readwrite' });
      const createdFolder = await parentDir.getDirectoryHandle(folderName, { create: true });
      for (const f of files) {
        const fileHandle = await createdFolder.getFileHandle(f.fileName, { create: true });
        await writeBlobToFileHandle(fileHandle, f.blob);
      }
      return {
        method: 'folder',
        folderName,
        count: files.length,
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return { method: 'folder', cancelled: true, folderName, count: 0 };
      }
      // Fall through cleanly to ZIP folder packaging
    }
  }

  const entries: { path: string; data: Uint8Array }[] = [];
  for (const f of files) {
    const arr = new Uint8Array(await f.blob.arrayBuffer());
    entries.push({ path: `${folderName}/${f.fileName}`, data: arr });
  }
  const zipBlob = buildZipBlob(entries);
  const zipFileName = `${folderName}.zip`;
  const downloadUrl = triggerBlobDownload(zipBlob, zipFileName);
  return {
    method: 'zip',
    folderName,
    fileName: zipFileName,
    zipBlob,
    downloadUrl,
    count: files.length,
  };
}

