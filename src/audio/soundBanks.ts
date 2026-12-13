export type SoundBankKind = 'builtin_character' | 'sf2' | 'audio_sample';

export type BuiltinBankCharacter =
  | 'studio_hd'
  | 'metal_boutique'
  | 'acoustic_wood'
  | 'vintage_tape'
  | 'orchestral_hall';

export interface SoundBankPresetEntry {
  presetIndex: number;
  bank: number;
  program: number;
  name: string;
}

export interface DecodedZoneSample {
  samples: Float32Array;
  sampleRate: number;
  rootMidi: number;
  keyLow: number;
  keyHigh: number;
  loopStart: number;
  loopEnd: number;
  loopMode: 0 | 1 | 3;
  fineTuneCents: number;
  attackSec: number;
  releaseSec: number;
}

export interface SoundBankRecord {
  id: string;
  name: string;
  kind: SoundBankKind;
  isBuiltin?: boolean;
  characterMode?: BuiltinBankCharacter;
  presets: SoundBankPresetEntry[];
  defaultPresetIndex?: number;
  createdAtMs: number;
  zonesByPreset?: Record<number, DecodedZoneSample[]>;
}

interface StoredSoundBankBlob {
  id: string;
  name: string;
  kind: 'sf2' | 'audio_sample';
  fileName: string;
  rootMidi?: number;
  bytes: ArrayBuffer;
  createdAtMs: number;
}

export const BUILTIN_SOUND_BANKS: SoundBankRecord[] = [
  {
    id: 'builtin_studio_hd',
    name: 'GM Studio HD (Por defecto)',
    kind: 'builtin_character',
    isBuiltin: true,
    characterMode: 'studio_hd',
    presets: [{ presetIndex: 0, bank: 0, program: 0, name: 'Estándar Balanceado HD' }],
    defaultPresetIndex: 0,
    createdAtMs: 0,
  },
  {
    id: 'builtin_metal_boutique',
    name: 'Metal & Prog Boutique (Tight Attack)',
    kind: 'builtin_character',
    isBuiltin: true,
    characterMode: 'metal_boutique',
    presets: [{ presetIndex: 0, bank: 0, program: 0, name: 'Tight Modern High-Gain / Punch' }],
    defaultPresetIndex: 0,
    createdAtMs: 0,
  },
  {
    id: 'builtin_acoustic_wood',
    name: 'Acústico & Madera Orgánica',
    kind: 'builtin_character',
    isBuiltin: true,
    characterMode: 'acoustic_wood',
    presets: [{ presetIndex: 0, bank: 0, program: 0, name: 'Cuerpo Resonante Cálido' }],
    defaultPresetIndex: 0,
    createdAtMs: 0,
  },
  {
    id: 'builtin_vintage_tape',
    name: 'Vintage 70s & Cinta Analógica',
    kind: 'builtin_character',
    isBuiltin: true,
    characterMode: 'vintage_tape',
    presets: [{ presetIndex: 0, bank: 0, program: 0, name: 'Saturación Válvula + Cinta' }],
    defaultPresetIndex: 0,
    createdAtMs: 0,
  },
  {
    id: 'builtin_orchestral',
    name: 'Hall & Sinfónico Atmosférico',
    kind: 'builtin_character',
    isBuiltin: true,
    characterMode: 'orchestral_hall',
    presets: [{ presetIndex: 0, bank: 0, program: 0, name: 'Sala Amplia + Armónicos Suaves' }],
    defaultPresetIndex: 0,
    createdAtMs: 0,
  },
];

const IDB_NAME = 'luthier_sound_banks_v1';
const IDB_STORE = 'banks';

function openBanksDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB no disponible en este navegador.'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Error abriendo almacén de bancos de sonido.'));
  });
}

function readAscii(view: DataView, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    const c = view.getUint8(offset + i);
    if (c === 0) break;
    out += String.fromCharCode(c);
  }
  return out.trim();
}

function timecentsToSec(tc: number, fallback: number): number {
  if (!Number.isFinite(tc) || tc <= -12000) return fallback;
  return Math.max(0.002, Math.min(8, Math.pow(2, tc / 1200)));
}

/**
 * Binary SoundFont 2 (.sf2 RIFF 'sfbk') Parser.
 * Extracts PCM sample data from 'sdta'/'smpl' and preset/instrument/sample zones from 'pdta'.
 */
export function parseSf2ArrayBuffer(arrayBuffer: ArrayBuffer, bankNameFallback = 'SoundFont SF2'): SoundBankRecord {
  if (arrayBuffer.byteLength < 64) {
    throw new Error('El archivo .sf2 está vacío o dañado.');
  }
  const view = new DataView(arrayBuffer);
  const riffTag = readAscii(view, 0, 4);
  const sfbkTag = readAscii(view, 8, 4);
  if (riffTag !== 'RIFF' || sfbkTag !== 'sfbk') {
    throw new Error('Formato .sf2 inválido (cabecera RIFF/sfbk ausente).');
  }

  let bankTitle = bankNameFallback;
  let smplOffset = -1;
  let smplByteLen = 0;
  const subChunks = new Map<string, { offset: number; size: number }>();

  let pos = 12;
  const maxByte = arrayBuffer.byteLength;
  while (pos + 8 <= maxByte) {
    const chunkId = readAscii(view, pos, 4);
    const chunkSize = view.getUint32(pos + 4, true);
    const dataStart = pos + 8;
    const nextPos = dataStart + chunkSize + (chunkSize % 2);
    if (chunkId === 'LIST' && dataStart + 4 <= maxByte) {
      const listType = readAscii(view, dataStart, 4);
      let lPos = dataStart + 4;
      const listEnd = Math.min(maxByte, dataStart + chunkSize);
      while (lPos + 8 <= listEnd) {
        const subId = readAscii(view, lPos, 4);
        const subSize = view.getUint32(lPos + 4, true);
        const subData = lPos + 8;
        if (listType === 'INFO' && subId === 'INAM' && subSize > 0 && subData + subSize <= maxByte) {
          const parsedName = readAscii(view, subData, Math.min(64, subSize));
          if (parsedName) bankTitle = parsedName;
        } else if (listType === 'sdta' && subId === 'smpl') {
          smplOffset = subData;
          smplByteLen = Math.min(subSize, maxByte - subData);
        } else if (listType === 'pdta') {
          subChunks.set(subId, { offset: subData, size: Math.min(subSize, maxByte - subData) });
        }
        lPos = subData + subSize + (subSize % 2);
      }
    }
    pos = nextPos > pos ? nextPos : maxByte;
  }

  if (smplOffset < 0 || smplByteLen < 4) {
    throw new Error('El banco .sf2 no contiene muestras PCM (chunk smpl).');
  }
  const shdrChunk = subChunks.get('shdr');
  if (!shdrChunk || shdrChunk.size < 46) {
    throw new Error('El banco .sf2 no contiene cabeceras de muestras (shdr).');
  }

  // Convert 16-bit PCM sample pool lazily per slice
  const smplView = new DataView(arrayBuffer, smplOffset, smplByteLen);
  const totalSmplSamples = Math.floor(smplByteLen / 2);
  const extractSampleSlice = (start: number, end: number): Float32Array => {
    const s0 = Math.max(0, Math.min(totalSmplSamples, start));
    const s1 = Math.max(s0, Math.min(totalSmplSamples, end));
    const len = s1 - s0;
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      out[i] = smplView.getInt16((s0 + i) * 2, true) / 32768;
    }
    return out;
  };

  // Parse shdr (46 bytes each)
  interface Sf2SampleHdr {
    name: string;
    start: number;
    end: number;
    loopStart: number;
    loopEnd: number;
    sampleRate: number;
    originalPitch: number;
    correction: number;
  }
  const samplesHdr: Sf2SampleHdr[] = [];
  const shdrCount = Math.floor(shdrChunk.size / 46);
  for (let i = 0; i < shdrCount; i++) {
    const o = shdrChunk.offset + i * 46;
    const name = readAscii(view, o, 20);
    if (name === 'EOS' || i === shdrCount - 1 && name.startsWith('EOS')) break;
    samplesHdr.push({
      name,
      start: view.getUint32(o + 20, true),
      end: view.getUint32(o + 24, true),
      loopStart: view.getUint32(o + 28, true),
      loopEnd: view.getUint32(o + 32, true),
      sampleRate: Math.max(8000, Math.min(96000, view.getUint32(o + 36, true) || 44100)),
      originalPitch: view.getUint8(o + 40),
      correction: view.getInt8(o + 41),
    });
  }

  interface BagRec {
    genNdx: number;
  }
  interface GenRec {
    oper: number;
    loByte: number;
    hiByte: number;
    u16: number;
    i16: number;
  }
  const parseBags = (key: string): BagRec[] => {
    const ch = subChunks.get(key);
    if (!ch) return [];
    const cnt = Math.floor(ch.size / 4);
    const arr: BagRec[] = [];
    for (let i = 0; i < cnt; i++) {
      arr.push({ genNdx: view.getUint16(ch.offset + i * 4, true) });
    }
    return arr;
  };
  const parseGens = (key: string): GenRec[] => {
    const ch = subChunks.get(key);
    if (!ch) return [];
    const cnt = Math.floor(ch.size / 4);
    const arr: GenRec[] = [];
    for (let i = 0; i < cnt; i++) {
      const o = ch.offset + i * 4;
      arr.push({
        oper: view.getUint16(o, true),
        loByte: view.getUint8(o + 2),
        hiByte: view.getUint8(o + 3),
        u16: view.getUint16(o + 2, true),
        i16: view.getInt16(o + 2, true),
      });
    }
    return arr;
  };

  const phdrCh = subChunks.get('phdr');
  const pbag = parseBags('pbag');
  const pgen = parseGens('pgen');
  const instCh = subChunks.get('inst');
  const ibag = parseBags('ibag');
  const igen = parseGens('igen');

  interface InstHdr {
    name: string;
    bagNdx: number;
  }
  const instHdrs: InstHdr[] = [];
  if (instCh) {
    const cnt = Math.floor(instCh.size / 22);
    for (let i = 0; i < cnt; i++) {
      const o = instCh.offset + i * 22;
      instHdrs.push({
        name: readAscii(view, o, 20),
        bagNdx: view.getUint16(o + 20, true),
      });
    }
  }

  const getInstZones = (instIdx: number): DecodedZoneSample[] => {
    if (instIdx < 0 || instIdx >= instHdrs.length - 1) return [];
    const startBag = instHdrs[instIdx].bagNdx;
    const endBag = instHdrs[instIdx + 1]?.bagNdx ?? ibag.length - 1;
    const zones: DecodedZoneSample[] = [];
    let globalKeyLow = 0;
    let globalKeyHigh = 127;
    let globalRoot = -1;
    let globalFine = 0;
    let globalCoarse = 0;
    let globalLoopMode: 0 | 1 | 3 = 0;
    let globalAttack = 0.004;
    let globalRelease = 0.25;

    for (let b = startBag; b < endBag && b < ibag.length - 1; b++) {
      const gStart = ibag[b].genNdx;
      const gEnd = ibag[b + 1]?.genNdx ?? igen.length;
      let keyLow = globalKeyLow;
      let keyHigh = globalKeyHigh;
      let rootOverride = globalRoot;
      let fineTune = globalFine;
      let coarseTune = globalCoarse;
      let loopMode: 0 | 1 | 3 = globalLoopMode;
      let attackSec = globalAttack;
      let releaseSec = globalRelease;
      let sampleId = -1;

      for (let g = gStart; g < gEnd && g < igen.length; g++) {
        const gen = igen[g];
        if (gen.oper === 43) {
          keyLow = gen.loByte;
          keyHigh = gen.hiByte;
        } else if (gen.oper === 58) {
          rootOverride = gen.i16;
        } else if (gen.oper === 52) {
          fineTune = gen.i16;
        } else if (gen.oper === 51) {
          coarseTune = gen.i16;
        } else if (gen.oper === 54) {
          loopMode = gen.u16 === 1 ? 1 : gen.u16 === 3 ? 3 : 0;
        } else if (gen.oper === 34) {
          attackSec = timecentsToSec(gen.i16, 0.004);
        } else if (gen.oper === 38) {
          releaseSec = timecentsToSec(gen.i16, 0.25);
        } else if (gen.oper === 53) {
          sampleId = gen.u16;
        }
      }

      if (sampleId < 0 && b === startBag) {
        globalKeyLow = keyLow;
        globalKeyHigh = keyHigh;
        globalRoot = rootOverride;
        globalFine = fineTune;
        globalCoarse = coarseTune;
        globalLoopMode = loopMode;
        globalAttack = attackSec;
        globalRelease = releaseSec;
        continue;
      }

      const sh = samplesHdr[sampleId];
      if (!sh || sh.end <= sh.start) continue;
      const samples = extractSampleSlice(sh.start, sh.end);
      if (samples.length < 16) continue;
      const rawRoot = rootOverride >= 0 && rootOverride <= 127 ? rootOverride : sh.originalPitch <= 127 ? sh.originalPitch : 60;
      const loopStart = Math.max(0, Math.min(samples.length - 1, sh.loopStart - sh.start));
      const loopEnd = Math.max(loopStart, Math.min(samples.length, sh.loopEnd - sh.start));
      zones.push({
        samples,
        sampleRate: sh.sampleRate,
        rootMidi: rawRoot - coarseTune,
        keyLow: Math.min(keyLow, keyHigh),
        keyHigh: Math.max(keyLow, keyHigh),
        loopStart,
        loopEnd,
        loopMode: loopEnd > loopStart + 16 ? loopMode : 0,
        fineTuneCents: fineTune + sh.correction,
        attackSec,
        releaseSec,
      });
    }
    return zones;
  };

  const presets: SoundBankPresetEntry[] = [];
  const zonesByPreset: Record<number, DecodedZoneSample[]> = {};

  if (phdrCh && phdrCh.size >= 76 && pbag.length > 0 && pgen.length > 0 && instHdrs.length > 1) {
    const pCount = Math.floor(phdrCh.size / 38);
    interface PresHdr {
      name: string;
      preset: number;
      bank: number;
      bagNdx: number;
    }
    const phdrs: PresHdr[] = [];
    for (let i = 0; i < pCount; i++) {
      const o = phdrCh.offset + i * 38;
      phdrs.push({
        name: readAscii(view, o, 20),
        preset: view.getUint16(o + 20, true),
        bank: view.getUint16(o + 22, true),
        bagNdx: view.getUint16(o + 24, true),
      });
    }

    for (let p = 0; p < phdrs.length - 1; p++) {
      const cur = phdrs[p];
      if (cur.name === 'EOP') break;
      const nextBag = phdrs[p + 1]?.bagNdx ?? pbag.length - 1;
      const collectedZones: DecodedZoneSample[] = [];
      let globalPLo = 0;
      let globalPHi = 127;

      for (let pb = cur.bagNdx; pb < nextBag && pb < pbag.length - 1; pb++) {
        const gStart = pbag[pb].genNdx;
        const gEnd = pbag[pb + 1]?.genNdx ?? pgen.length;
        let pLo = globalPLo;
        let pHi = globalPHi;
        let instIdx = -1;
        for (let g = gStart; g < gEnd && g < pgen.length; g++) {
          const gen = pgen[g];
          if (gen.oper === 43) {
            pLo = gen.loByte;
            pHi = gen.hiByte;
          } else if (gen.oper === 41) {
            instIdx = gen.u16;
          }
        }
        if (instIdx < 0 && pb === cur.bagNdx) {
          globalPLo = pLo;
          globalPHi = pHi;
          continue;
        }
        if (instIdx >= 0) {
          const izones = getInstZones(instIdx);
          for (const z of izones) {
            const clampedLo = Math.max(pLo, z.keyLow);
            const clampedHi = Math.min(pHi, z.keyHigh);
            if (clampedLo <= clampedHi) {
              collectedZones.push({ ...z, keyLow: clampedLo, keyHigh: clampedHi });
            }
          }
        }
      }

      if (collectedZones.length > 0) {
        const presetIdx = presets.length;
        presets.push({
          presetIndex: presetIdx,
          bank: cur.bank,
          program: cur.preset,
          name: `${String(cur.bank).padStart(3, '0')}:${String(cur.preset).padStart(3, '0')} ${cur.name}`,
        });
        zonesByPreset[presetIdx] = collectedZones;
      }
    }
  }

  // Fallback: map raw shdr samples cleanly if SF2 lacked valid phdr/inst bags
  if (presets.length === 0 && samplesHdr.length > 0) {
    const zones: DecodedZoneSample[] = [];
    for (const sh of samplesHdr) {
      if (sh.end <= sh.start) continue;
      const samples = extractSampleSlice(sh.start, sh.end);
      if (samples.length < 16) continue;
      const loopStart = Math.max(0, Math.min(samples.length - 1, sh.loopStart - sh.start));
      const loopEnd = Math.max(loopStart, Math.min(samples.length, sh.loopEnd - sh.start));
      zones.push({
        samples,
        sampleRate: sh.sampleRate,
        rootMidi: sh.originalPitch <= 127 ? sh.originalPitch : 60,
        keyLow: 0,
        keyHigh: 127,
        loopStart,
        loopEnd,
        loopMode: loopEnd > loopStart + 16 ? 1 : 0,
        fineTuneCents: sh.correction,
        attackSec: 0.005,
        releaseSec: 0.25,
      });
    }
    if (zones.length > 0) {
      presets.push({ presetIndex: 0, bank: 0, program: 0, name: bankTitle });
      zonesByPreset[0] = zones;
    }
  }

  if (presets.length === 0) {
    throw new Error('No se encontraron instrumentos ni muestras reproducibles dentro del .sf2.');
  }

  return {
    id: `sf2_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: bankTitle,
    kind: 'sf2',
    presets,
    defaultPresetIndex: 0,
    createdAtMs: Date.now(),
    zonesByPreset,
  };
}

function guessRootMidiFromFileName(fileName: string): number {
  const match = fileName.match(/([A-G])(#|b)?([0-8])/i);
  if (!match) return 60; // C4 default
  const baseMap: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  let semi = baseMap[match[1].toUpperCase()] ?? 0;
  if (match[2] === '#') semi += 1;
  else if (match[2] === 'b') semi -= 1;
  const oct = parseInt(match[3], 10);
  return Math.max(12, Math.min(108, (oct + 1) * 12 + semi));
}

async function decodeAudioSampleBytes(
  bytes: ArrayBuffer,
  fileName: string,
  explicitRootMidi?: number
): Promise<{ samples: Float32Array; sampleRate: number; rootMidi: number }> {
  const OfflineCtor =
    typeof OfflineAudioContext !== 'undefined'
      ? OfflineAudioContext
      : (globalThis as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
          .webkitOfflineAudioContext;
  const AudioCtx =
    typeof AudioContext !== 'undefined'
      ? AudioContext
      : (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

  const ctx = OfflineCtor
    ? new OfflineCtor(1, 44100, 44100)
    : AudioCtx
    ? new AudioCtx()
    : null;
  if (!ctx) {
    throw new Error('Tu navegador no soporta decodificación Web Audio para este archivo.');
  }
  const cloned = bytes.slice(0);
  const decoded = await ctx.decodeAudioData(cloned);
  if (ctx instanceof AudioContext) {
    void ctx.close().catch(() => undefined);
  }
  const ch0 = decoded.getChannelData(0);
  const mono = new Float32Array(ch0.length);
  if (decoded.numberOfChannels > 1) {
    const ch1 = decoded.getChannelData(1);
    for (let i = 0; i < ch0.length; i++) {
      mono[i] = (ch0[i] + ch1[i]) * 0.5;
    }
  } else {
    mono.set(ch0);
  }
  return {
    samples: mono,
    sampleRate: decoded.sampleRate,
    rootMidi: explicitRootMidi ?? guessRootMidiFromFileName(fileName),
  };
}

export async function loadAllSoundBanks(): Promise<SoundBankRecord[]> {
  const customs: SoundBankRecord[] = [];
  try {
    const db = await openBanksDb();
    const stored: StoredSoundBankBlob[] = await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () => resolve((req.result as StoredSoundBankBlob[]) || []);
      req.onerror = () => reject(req.error);
    });
    db.close();

    for (const item of stored) {
      try {
        if (item.kind === 'sf2') {
          const parsed = parseSf2ArrayBuffer(item.bytes, item.name);
          parsed.id = item.id;
          parsed.name = item.name;
          parsed.createdAtMs = item.createdAtMs;
          customs.push(parsed);
        } else if (item.kind === 'audio_sample') {
          const decoded = await decodeAudioSampleBytes(item.bytes, item.fileName, item.rootMidi);
          customs.push({
            id: item.id,
            name: item.name,
            kind: 'audio_sample',
            presets: [{ presetIndex: 0, bank: 0, program: 0, name: `${item.name} (Raíz MIDI ${decoded.rootMidi})` }],
            defaultPresetIndex: 0,
            createdAtMs: item.createdAtMs,
            zonesByPreset: {
              0: [
                {
                  samples: decoded.samples,
                  sampleRate: decoded.sampleRate,
                  rootMidi: decoded.rootMidi,
                  keyLow: 0,
                  keyHigh: 127,
                  loopStart: 0,
                  loopEnd: 0,
                  loopMode: 0,
                  fineTuneCents: 0,
                  attackSec: 0.004,
                  releaseSec: 0.25,
                },
              ],
            },
          });
        }
      } catch (err) {
        console.warn('[SoundBanks] Error hidratando banco guardado:', item.name, err);
      }
    }
  } catch (err) {
    console.warn('[SoundBanks] No se pudieron leer bancos en IndexedDB:', err);
  }
  return [...BUILTIN_SOUND_BANKS, ...customs.sort((a, b) => b.createdAtMs - a.createdAtMs)];
}

export async function importSoundBankFiles(files: FileList | File[]): Promise<SoundBankRecord[]> {
  const list = Array.from(files);
  const imported: SoundBankRecord[] = [];
  const db = await openBanksDb().catch(() => null);

  for (const file of list) {
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    const baseName = file.name.replace(/\.[^.]+$/, '') || 'Banco personalizado';
    const bytes = await file.arrayBuffer();

    if (ext === 'sf2') {
      const bank = parseSf2ArrayBuffer(bytes, baseName);
      if (db) {
        const record: StoredSoundBankBlob = {
          id: bank.id,
          name: bank.name,
          kind: 'sf2',
          fileName: file.name,
          bytes,
          createdAtMs: bank.createdAtMs,
        };
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(IDB_STORE, 'readwrite');
          tx.objectStore(IDB_STORE).put(record);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      }
      imported.push(bank);
    } else {
      const decoded = await decodeAudioSampleBytes(bytes, file.name);
      const bankId = `smp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const createdAtMs = Date.now();
      const bank: SoundBankRecord = {
        id: bankId,
        name: baseName,
        kind: 'audio_sample',
        presets: [{ presetIndex: 0, bank: 0, program: 0, name: `${baseName} (Muestra raíz MIDI ${decoded.rootMidi})` }],
        defaultPresetIndex: 0,
        createdAtMs,
        zonesByPreset: {
          0: [
            {
              samples: decoded.samples,
              sampleRate: decoded.sampleRate,
              rootMidi: decoded.rootMidi,
              keyLow: 0,
              keyHigh: 127,
              loopStart: 0,
              loopEnd: 0,
              loopMode: 0,
              fineTuneCents: 0,
              attackSec: 0.004,
              releaseSec: 0.25,
            },
          ],
        },
      };
      if (db) {
        const record: StoredSoundBankBlob = {
          id: bankId,
          name: baseName,
          kind: 'audio_sample',
          fileName: file.name,
          rootMidi: decoded.rootMidi,
          bytes,
          createdAtMs,
        };
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(IDB_STORE, 'readwrite');
          tx.objectStore(IDB_STORE).put(record);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      }
      imported.push(bank);
    }
  }

  db?.close();
  return imported;
}

export async function deleteCustomSoundBank(bankId: string): Promise<void> {
  const db = await openBanksDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).delete(bankId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export function resolveSoundBankZone(
  banks: Map<string, SoundBankRecord>,
  bankId: string | undefined,
  presetIndex: number | undefined,
  midi: number
): DecodedZoneSample | null {
  if (!bankId) return null;
  const bank = banks.get(bankId);
  if (!bank || !bank.zonesByPreset) return null;
  const targetPreset =
    presetIndex !== undefined && bank.zonesByPreset[presetIndex]
      ? presetIndex
      : bank.defaultPresetIndex ?? 0;
  const zones = bank.zonesByPreset[targetPreset] || Object.values(bank.zonesByPreset)[0];
  if (!zones || zones.length === 0) return null;

  const clampedMidi = Math.max(0, Math.min(127, Math.round(midi)));
  const exact = zones.find((z) => clampedMidi >= z.keyLow && clampedMidi <= z.keyHigh);
  if (exact) return exact;

  // Nearest root pitch fallback so SF2 key splits never leave silent notes
  let best = zones[0];
  let bestDist = Math.abs(best.rootMidi - clampedMidi);
  for (let i = 1; i < zones.length; i++) {
    const dist = Math.abs(zones[i].rootMidi - clampedMidi);
    if (dist < bestDist) {
      bestDist = dist;
      best = zones[i];
    }
  }
  return best;
}
