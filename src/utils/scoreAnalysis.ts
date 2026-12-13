import {
  InstrumentType,
  TabMeasure,
  TabProject,
  beatDurationToQuarterBeats,
  getEffectiveTuplet,
  midiToPitchClass,
} from '../types/music';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_EQUIV: Record<string, string> = {
  DB: 'C#',
  EB: 'D#',
  GB: 'F#',
  AB: 'G#',
  BB: 'A#',
};

const DRUM_HIT_LABEL: Record<number, string> = {
  35: 'KD2',
  36: 'KD',
  38: 'SN',
  40: 'SN',
  42: 'HH',
  44: 'HH',
  46: 'OH',
  45: 'TM',
  47: 'TM',
  48: 'TM',
  49: 'CR',
  51: 'RD',
  52: 'CH',
  57: 'CR',
};

export interface AiMeasureTrackDigest {
  trackName: string;
  instrument: InstrumentType;
  roleHint: string;
  rhythm: string;
  pitches: string[];
  chordNames: string[];
  lowestNote?: string;
  avgVelocity: number;
  techniques: string[];
  isEmptyRest: boolean;
}

export interface AiBeatHarmonySlot {
  startQ: number;
  endQ: number;
  chordTonePitchClasses: number[];
  soundingPitchClasses: number[];
  rootPitchClass?: number;
  harmonyLabel: string;
}

export interface AiMeasureContext {
  number: number;
  timeSignature: { numerator: number; denominator: number };
  tempo?: number;
  section?: string;
  repeatStart?: boolean;
  repeatEnd?: number;
  inferredHarmony: string;
  bassRoot?: string;
  allowedPitchClasses: number[];
  chordTonePitchClasses: number[];
  beatSlots: AiBeatHarmonySlot[];
  beatAccentsQ: number[];
  tracks: AiMeasureTrackDigest[];
}

export interface AiProjectContextPayload {
  projectProfile: {
    title: string;
    keySignature: string;
    baseBpm: number;
    existingMeasureCount: number;
    targetMeasureCount: number;
    predominantPitchClasses: string[];
    scalePitchClasses: number[];
    sectionsSummary: string[];
    existingRoles: string[];
  };
  measures: AiMeasureContext[];
}

export function parseKeySignatureToPitchClasses(keySig: string): number[] {
  const clean = (keySig || 'Em').trim();
  const match = clean.match(/^([A-Ga-g])([#b]?)(m?)/i);
  if (!match) return [0, 2, 4, 5, 7, 9, 11];
  const letter = match[1].toUpperCase();
  const acc = match[2] || '';
  const isMinor = match[3].toLowerCase() === 'm';
  const rawName = `${letter}${acc}`.toUpperCase();
  const norm = FLAT_EQUIV[rawName] || rawName;
  const rootIdx = NOTE_NAMES.indexOf(norm);
  if (rootIdx < 0) return [0, 2, 4, 5, 7, 9, 11];
  const intervals = isMinor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
  return intervals.map((iv) => (rootIdx + iv) % 12);
}

function parseChordRootAndQuality(chordOrRoot: string): number[] {
  const match = chordOrRoot.trim().match(/^([A-Ga-g])([#b]?)(.*)$/);
  if (!match) return [];
  const raw = `${match[1].toUpperCase()}${match[2] || ''}`.toUpperCase();
  const norm = FLAT_EQUIV[raw] || raw;
  const root = NOTE_NAMES.indexOf(norm);
  if (root < 0) return [];
  const qual = (match[3] || '').toLowerCase();
  if (qual.startsWith('5')) return [root, (root + 7) % 12];
  if (qual.startsWith('dim')) return [root, (root + 3) % 12, (root + 6) % 12];
  if (qual.startsWith('aug') || qual.includes('+')) return [root, (root + 4) % 12, (root + 8) % 12];
  const isMinor = qual.startsWith('m') && !qual.startsWith('maj');
  const third = isMinor ? 3 : 4;
  const tones = [root, (root + third) % 12, (root + 7) % 12];
  if (qual.includes('maj7')) tones.push((root + 11) % 12);
  else if (qual.includes('7')) tones.push((root + 10) % 12);
  return tones;
}

function inferDiatonicTriadFromRoot(rootPc: number, scalePcs: number[]): number[] {
  const scaleSet = new Set(scalePcs);
  const tones = [rootPc];
  const m3 = (rootPc + 3) % 12;
  const M3 = (rootPc + 4) % 12;
  const p5 = (rootPc + 7) % 12;
  const d5 = (rootPc + 6) % 12;
  if (scaleSet.has(m3)) tones.push(m3);
  else if (scaleSet.has(M3)) tones.push(M3);
  if (scaleSet.has(p5)) tones.push(p5);
  else if (scaleSet.has(d5)) tones.push(d5);
  else tones.push(p5);
  return Array.from(new Set(tones));
}

function inferRoleHint(instrument: InstrumentType): string {
  if (instrument === 'drums') return 'percusión/groove';
  if (instrument === 'bass_finger' || instrument === 'bass_slap') return 'bajo/raíz armónica';
  if (instrument === 'synth_pad') return 'colchón armónico/pad';
  if (instrument === 'electric_metal' || instrument === 'electric_crunch') return 'riff/rítmica o solista';
  return 'armonía/melodía';
}

function inferChordHintFromPitchClasses(pcs: string[], bassPc?: string): string {
  if (pcs.length === 0) return 'Silencio / sin notas';
  const unique = Array.from(new Set(pcs));
  if (unique.length === 1) return `${unique[0]}5 / pedal`;

  const root = bassPc && unique.includes(bassPc) ? bassPc : unique[0];
  const rootIdx = NOTE_NAMES.indexOf(root);
  if (rootIdx >= 0) {
    const intervals = new Set(
      unique
        .map((p) => NOTE_NAMES.indexOf(p))
        .filter((i) => i >= 0)
        .map((i) => (i - rootIdx + 12) % 12)
    );
    if (intervals.has(4) && intervals.has(7)) {
      return intervals.has(10) ? `${root}7` : intervals.has(11) ? `${root}maj7` : `${root}`;
    }
    if (intervals.has(3) && intervals.has(7)) {
      return intervals.has(10) ? `${root}m7` : `${root}m`;
    }
    if (intervals.has(7) && unique.length === 2) {
      return `${root}5`;
    }
  }
  return `Raíz ${root} [${unique.slice(0, 5).join(',')}]`;
}

export function buildTrackContextForAi(
  project: TabProject,
  targetMeasureCount: number
): AiProjectContextPayload {
  const refTrack = project.tracks[0];
  const existingMeasureCount = Math.max(
    1,
    ...project.tracks.map((t) => t.measures.length),
    refTrack?.measures.length || 0
  );

  const keyScalePcs = parseKeySignatureToPitchClasses(project.keySignature);
  const tonicTriadPcs =
    keyScalePcs.length >= 5
      ? [keyScalePcs[0], keyScalePcs[2], keyScalePcs[4]]
      : keyScalePcs.slice(0, 3);
  const pitchHistogram = new Map<string, number>();
  const sectionsSummary: string[] = [];
  const measures: AiMeasureContext[] = [];

  for (let mIdx = 0; mIdx < targetMeasureCount; mIdx++) {
    const sourceIdx = mIdx < existingMeasureCount ? mIdx : mIdx % existingMeasureCount;
    const refMeasure: TabMeasure | undefined = refTrack?.measures[sourceIdx];
    const ts = refMeasure?.timeSignature || project.timeSignature;
    const tempo = refMeasure?.tempo;
    const section = refMeasure?.section;
    const barTotalQ = ts.numerator * (4 / ts.denominator);

    if (section && mIdx < existingMeasureCount) {
      sectionsSummary.push(`C.${mIdx + 1}: ${section}`);
    }

    const barPitchClasses: string[] = [];
    const barMidiPcSet = new Set<number>();
    const barAccentSet = new Set<number>();
    let lowestMidi = Infinity;
    let lowestBassMidi = Infinity;
    let explicitBassPc: string | undefined;
    const explicitChords: string[] = [];
    const trackDigests: AiMeasureTrackDigest[] = [];

    interface SoundingEvent {
      startQ: number;
      endQ: number;
      midi: number;
      pcNum: number;
      isBass: boolean;
      chordName?: string;
    }
    const soundingEvents: SoundingEvent[] = [];

    for (const trk of project.tracks) {
      const m = trk.measures[sourceIdx];
      if (!m) continue;

      const isDrum = trk.instrument === 'drums';
      const isBass = trk.instrument === 'bass_finger' || trk.instrument === 'bass_slap';
      const capo = trk.capo || 0;
      const trkPcs: string[] = [];
      const trkChords: string[] = [];
      const techSet = new Set<string>();
      const rhythmTokens: string[] = [];
      let velSum = 0;
      let velCount = 0;
      let activeBeatCount = 0;
      let onsetQ = 0;

      for (const beat of m.beats) {
        if (beat.chordName) {
          trkChords.push(beat.chordName);
          explicitChords.push(beat.chordName);
        }
        const beatQ = beatDurationToQuarterBeats(beat);
        const effTuplet = getEffectiveTuplet(beat);
        const durTag = `${beat.duration}${beat.doubleDotted ? '..' : beat.dotted ? '.' : ''}${
          effTuplet ? `(${effTuplet.actual}:${effTuplet.normal})` : ''
        }`;

        if (beat.isRest || !Array.isArray(beat.notes) || beat.notes.length === 0) {
          rhythmTokens.push(`${durTag}(R)`);
          onsetQ += beatQ;
          continue;
        }

        activeBeatCount++;
        barAccentSet.add(Number(onsetQ.toFixed(3)));
        const beatLabels: string[] = [];
        for (const n of beat.notes) {
          velSum += n.velocity ?? 92;
          velCount++;
          if (n.palmMute) techSet.add('PM');
          if (n.letRing) techSet.add('LR');
          if (n.hammerOn) techSet.add('H/P');
          if (n.slide) techSet.add('SL');
          if (n.bend) techSet.add('BD');
          if (n.vibrato) techSet.add('VB');
          if (n.harmonic) techSet.add('HM');
          if (n.accent) techSet.add('AC');

          if (isDrum) {
            const label = DRUM_HIT_LABEL[n.fret] || `D${n.fret}`;
            if (!beatLabels.includes(label)) beatLabels.push(label);
          } else {
            const midi = (trk.tuning?.[n.string] ?? 52) + capo + n.fret;
            const pcNum = ((midi % 12) + 12) % 12;
            const pc = midiToPitchClass(midi);
            const oct = Math.floor(midi / 12) - 1;
            trkPcs.push(pc);
            barPitchClasses.push(pc);
            barMidiPcSet.add(pcNum);
            pitchHistogram.set(pc, (pitchHistogram.get(pc) || 0) + beatQ);
            soundingEvents.push({
              startQ: onsetQ,
              endQ: onsetQ + beatQ,
              midi,
              pcNum,
              isBass,
              chordName: beat.chordName,
            });
            if (midi < lowestMidi) lowestMidi = midi;
            if (isBass && midi < lowestBassMidi) {
              lowestBassMidi = midi;
              explicitBassPc = pc;
            }
            if (beatLabels.length < 3) beatLabels.push(`${pc}${oct}`);
          }
        }
        rhythmTokens.push(`${durTag}(${beatLabels.join('+')})`);
        onsetQ += beatQ;
      }

      trackDigests.push({
        trackName: trk.name,
        instrument: trk.instrument,
        roleHint: inferRoleHint(trk.instrument),
        rhythm: rhythmTokens.slice(0, 14).join(' '),
        pitches: Array.from(new Set(trkPcs)).slice(0, 8),
        chordNames: Array.from(new Set(trkChords)),
        lowestNote: !isDrum && trkPcs.length > 0 ? trkPcs[0] : undefined,
        avgVelocity: velCount > 0 ? Math.round(velSum / velCount) : 85,
        techniques: Array.from(techSet),
        isEmptyRest: activeBeatCount === 0,
      });
    }

    const bassPc =
      explicitBassPc ||
      (Number.isFinite(lowestMidi) ? midiToPitchClass(lowestMidi) : undefined);

    const inferredHarmony =
      explicitChords.length > 0
        ? Array.from(new Set(explicitChords)).join(' -> ')
        : inferChordHintFromPitchClasses(barPitchClasses, bassPc);

    // Build beat-by-beat harmonic slots across this measure so chord changes mid-bar stay locked
    const slotStepQ =
      ts.denominator === 8 && ts.numerator % 3 === 0
        ? 1.5
        : barTotalQ <= 2
        ? 0.5
        : 1.0;
    const beatSlots: AiBeatHarmonySlot[] = [];
    let prevSlotChordTones = [...tonicTriadPcs];
    let prevSlotRoot: number | undefined = keyScalePcs[0];

    for (let sStart = 0; sStart < barTotalQ - 0.01; sStart += slotStepQ) {
      const sEnd = Math.min(barTotalQ, Number((sStart + slotStepQ).toFixed(3)));
      const slotDur = Math.max(0.1, sEnd - sStart);
      const overlapping = soundingEvents.filter(
        (ev) => ev.startQ < sEnd - 0.005 && ev.endQ > sStart + 0.005
      );

      if (overlapping.length === 0) {
        const fallbackLabel =
          prevSlotRoot !== undefined ? `${NOTE_NAMES[prevSlotRoot]} (escala)` : project.keySignature;
        beatSlots.push({
          startQ: Number(sStart.toFixed(3)),
          endQ: sEnd,
          chordTonePitchClasses: prevSlotChordTones,
          soundingPitchClasses: [],
          rootPitchClass: prevSlotRoot,
          harmonyLabel: fallbackLabel,
        });
        continue;
      }

      const pcDurations = new Map<number, number>();
      let slotLowestBassMidi = Infinity;
      let slotLowestMidi = Infinity;
      let slotBassRootPc: number | undefined;
      let slotLowestPc: number | undefined;
      const slotExplicitChords: string[] = [];

      for (const ev of overlapping) {
        const overlapQ = Math.min(ev.endQ, sEnd) - Math.max(ev.startQ, sStart);
        const startBonus = Math.abs(ev.startQ - sStart) < 0.08 ? 0.35 : 0;
        pcDurations.set(ev.pcNum, (pcDurations.get(ev.pcNum) || 0) + overlapQ + startBonus);
        if (ev.isBass && ev.midi < slotLowestBassMidi) {
          slotLowestBassMidi = ev.midi;
          slotBassRootPc = ev.pcNum;
        }
        if (ev.midi < slotLowestMidi) {
          slotLowestMidi = ev.midi;
          slotLowestPc = ev.pcNum;
        }
        if (ev.chordName) slotExplicitChords.push(ev.chordName);
      }

      const soundingPcs = Array.from(pcDurations.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([pc]) => pc);

      let slotChordTones: number[] = [];
      let slotRoot = slotBassRootPc ?? slotLowestPc;
      let harmonyLabel = '';

      if (slotExplicitChords.length > 0) {
        const parsed = parseChordRootAndQuality(slotExplicitChords[0]);
        if (parsed.length > 0) {
          slotChordTones = Array.from(new Set(parsed));
          slotRoot = slotRoot ?? parsed[0];
          harmonyLabel = slotExplicitChords[0];
        }
      }

      if (slotChordTones.length === 0) {
        // Keep notes with strong duration/anchor presence in this beat slot
        const strongPcs = Array.from(pcDurations.entries())
          .filter(([, w]) => w >= slotDur * 0.45)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 4)
          .map(([pc]) => pc);

        const corePcs = strongPcs.length > 0 ? strongPcs : soundingPcs.slice(0, 3);
        if (corePcs.length <= 2 && slotRoot !== undefined) {
          // Single note or power chord -> complement with diatonic triad from key signature
          const diatonicTriad = inferDiatonicTriadFromRoot(slotRoot, keyScalePcs);
          slotChordTones = Array.from(new Set([...corePcs, ...diatonicTriad]));
        } else {
          slotChordTones = Array.from(new Set(corePcs));
        }
        const rootName = slotRoot !== undefined ? NOTE_NAMES[slotRoot] : undefined;
        harmonyLabel = inferChordHintFromPitchClasses(
          slotChordTones.map((pc) => NOTE_NAMES[pc]),
          rootName
        );
      }

      prevSlotChordTones = slotChordTones;
      prevSlotRoot = slotRoot;

      beatSlots.push({
        startQ: Number(sStart.toFixed(3)),
        endQ: sEnd,
        chordTonePitchClasses: slotChordTones,
        soundingPitchClasses: soundingPcs,
        rootPitchClass: slotRoot,
        harmonyLabel,
      });
    }

    // Derive bar-level chord tone PCs cleanly without dumping brief passing chromatics
    const chordToneSet = new Set<number>();
    if (explicitChords.length > 0) {
      explicitChords.forEach((ch) => parseChordRootAndQuality(ch).forEach((pc) => chordToneSet.add(pc)));
    } else {
      beatSlots.forEach((slot) => slot.chordTonePitchClasses.forEach((pc) => chordToneSet.add(pc)));
    }
    if (chordToneSet.size === 0) {
      tonicTriadPcs.forEach((pc) => chordToneSet.add(pc));
    }

    const allowedSet = new Set<number>([...keyScalePcs, ...Array.from(chordToneSet), ...Array.from(barMidiPcSet)]);
    if (allowedSet.size === 0) {
      keyScalePcs.forEach((pc) => allowedSet.add(pc));
    }

    measures.push({
      number: mIdx + 1,
      timeSignature: { numerator: ts.numerator, denominator: ts.denominator },
      tempo,
      section:
        mIdx < existingMeasureCount
          ? section
          : `${section ? section + ' ' : ''}(extensión/desarrollo)`,
      repeatStart: mIdx < existingMeasureCount ? refMeasure?.repeatStart : undefined,
      repeatEnd: mIdx < existingMeasureCount ? refMeasure?.repeatEnd : undefined,
      inferredHarmony,
      bassRoot: bassPc,
      allowedPitchClasses: Array.from(allowedSet),
      chordTonePitchClasses: Array.from(chordToneSet),
      beatSlots,
      beatAccentsQ: Array.from(barAccentSet).sort((a, b) => a - b).slice(0, 16),
      tracks: trackDigests,
    });
  }

  const predominantPitchClasses = Array.from(pitchHistogram.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 7)
    .map(([pc]) => pc);

  const observedPcs = Array.from(pitchHistogram.keys())
    .map((pc) => NOTE_NAMES.indexOf(pc))
    .filter((n) => n >= 0);
  const scalePitchClasses = Array.from(new Set([...keyScalePcs, ...observedPcs]));

  return {
    projectProfile: {
      title: project.title,
      keySignature: project.keySignature,
      baseBpm: project.bpm,
      existingMeasureCount,
      targetMeasureCount,
      predominantPitchClasses,
      scalePitchClasses,
      sectionsSummary,
      existingRoles: project.tracks.map((t) => `${t.name} [${inferRoleHint(t.instrument)}]`),
    },
    measures,
  };
}
