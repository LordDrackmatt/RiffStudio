import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { GoogleGenAI, ThinkingLevel, Type, type Schema } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY no está configurada en el entorno del servidor.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function getHttpStatus(err: unknown): number {
  if (!err || typeof err !== 'object') return 500;
  const anyErr = err as { status?: number; code?: number; message?: string };
  if (typeof anyErr.status === 'number') return anyErr.status;
  if (typeof anyErr.code === 'number') return anyErr.code;
  const msg = String(anyErr.message || '');
  if (msg.includes('"code":503') || msg.includes('UNAVAILABLE')) return 503;
  if (msg.includes('"code":429') || msg.includes('RESOURCE_EXHAUSTED')) return 429;
  if (msg.includes('"code":403') || msg.includes('PERMISSION_DENIED')) return 403;
  if (msg.includes('"code":400') || msg.includes('API_KEY_INVALID')) return 400;
  if (msg.includes('"code":404') || msg.includes('NOT_FOUND')) return 404;
  return 500;
}

function formatAiError(err: unknown, fallback: string): { status: number; message: string } {
  const status = getHttpStatus(err);
  const rawMsg = err instanceof Error ? err.message : String(err || '');
  if (rawMsg.includes('GEMINI_API_KEY')) {
    return {
      status: 500,
      message: 'Falta configurar GEMINI_API_KEY en el servidor (Ajustes > Secrets).',
    };
  }
  if (rawMsg.includes('timed out') || rawMsg.includes('Timeout') || (err instanceof Error && err.name === 'AbortError')) {
    return {
      status: 504,
      message: 'La IA tardó demasiado en responder al componer este fragmento. Inténtalo de nuevo (o usa menos compases por bloque).',
    };
  }
  if (err instanceof SyntaxError) {
    return {
      status: 502,
      message: 'La IA devolvió una respuesta incompleta al componer la tablatura. Reintenta de nuevo.',
    };
  }
  if (status === 503) {
    return {
      status: 503,
      message: 'El servicio de IA está saturado temporalmente. Inténtalo de nuevo en unos segundos.',
    };
  }
  if (status === 429) {
    return {
      status: 429,
      message: 'Límite de peticiones de IA alcanzado temporalmente. Espera un momento o revisa tu clave en Ajustes > Secrets.',
    };
  }
  if (status === 403 || status === 400) {
    return {
      status,
      message: 'Error de autenticación o petición inválida con la API de Gemini. Verifica la clave en Ajustes > Secrets.',
    };
  }
  if (status === 404) {
    return {
      status: 502,
      message: 'El modelo de IA seleccionado no está disponible temporalmente. Reintenta de nuevo.',
    };
  }
  return {
    status: status >= 400 && status < 600 ? status : 500,
    message: fallback,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function repairTruncatedJson(cleaned: string): unknown | null {
  const measuresIdx = cleaned.indexOf('"measures"');
  if (measuresIdx < 0) return null;
  const arrStart = cleaned.indexOf('[', measuresIdx);
  if (arrStart < 0) return null;

  // Walk JSON tracking braces outside strings to find complete measure objects
  let inString = false;
  let escape = false;
  let arrayDepth = 0;
  let objDepth = 0;
  let lastValidMeasureEnd = -1;

  for (let i = arrStart; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inString) {
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '[' && objDepth === 0) {
      arrayDepth++;
    } else if (ch === ']' && objDepth === 0) {
      arrayDepth--;
      if (arrayDepth === 0) break;
    } else if (ch === '{') {
      objDepth++;
    } else if (ch === '}') {
      objDepth--;
      if (arrayDepth === 1 && objDepth === 0) {
        lastValidMeasureEnd = i;
      }
    }
  }

  if (lastValidMeasureEnd > arrStart) {
    const candidate = `${cleaned.slice(0, lastValidMeasureEnd + 1)}]}`;
    try {
      return JSON.parse(candidate);
    } catch {
      return null;
    }
  }
  return null;
}

function parseModelJson(rawText: string): unknown {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned) {
    throw new SyntaxError('Empty JSON response from model');
  }
  try {
    return JSON.parse(cleaned);
  } catch (err) {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
      } catch {
        // Fall through to truncated recovery
      }
    }
    const repaired = repairTruncatedJson(cleaned);
    if (repaired) {
      console.warn('[AI] Recovered partial measures JSON after truncation.');
      return repaired;
    }
    throw err;
  }
}

async function generateStructuredJson(
  ai: GoogleGenAI,
  {
    contents,
    systemInstruction,
    responseSchema,
    preferFastPrimary = false,
  }: {
    contents: string;
    systemInstruction: string;
    responseSchema: Schema;
    preferFastPrimary?: boolean;
  }
): Promise<unknown> {
  const attempts: Array<{ model: string; thinkingLevel?: ThinkingLevel; delayMs: number; timeoutMs: number }> =
    preferFastPrimary
      ? [
          { model: 'gemini-3.1-flash-lite', delayMs: 0, timeoutMs: 12000 },
          { model: 'gemini-3.1-flash-lite', delayMs: 350, timeoutMs: 11000 },
        ]
      : [
          { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW, delayMs: 0, timeoutMs: 14000 },
          { model: 'gemini-3.1-flash-lite', delayMs: 400, timeoutMs: 10000 },
        ];

  let lastErr: unknown;
  let prevWasTimeout = false;
  for (const attempt of attempts) {
    if (attempt.delayMs > 0 && !prevWasTimeout) {
      await sleep(attempt.delayMs);
    }
    prevWasTimeout = false;
    const t0 = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(`Timeout after ${attempt.timeoutMs}ms`)), attempt.timeoutMs);
    try {
      const response = await Promise.race([
        ai.models.generateContent({
          model: attempt.model,
          contents,
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            responseSchema,
            maxOutputTokens: 8192,
            abortSignal: controller.signal,
            ...(attempt.thinkingLevel ? { thinkingConfig: { thinkingLevel: attempt.thinkingLevel } } : {}),
          },
        }),
        new Promise<never>((_, reject) => {
          controller.signal.addEventListener(
            'abort',
            () => reject(new Error(`AI request timed out (${attempt.timeoutMs}ms)`)),
            { once: true }
          );
        }),
      ]);
      clearTimeout(timer);
      console.log(`[AI] ${attempt.model} succeeded in ${Date.now() - t0}ms`);
      return parseModelJson(response.text ?? '');
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      const code = getHttpStatus(err);
      const errMsg = err instanceof Error ? err.message : String(err);
      const isTimeoutOrAbort =
        controller.signal.aborted ||
        (err instanceof Error && (err.name === 'AbortError' || errMsg.includes('timed out') || errMsg.includes('Timeout')));
      prevWasTimeout = isTimeoutOrAbort;
      console.warn(`[AI] ${attempt.model} failed (${code}) in ${Date.now() - t0}ms: ${errMsg.slice(0, 220)}`);
      const isTransient =
        isTimeoutOrAbort ||
        code === 503 ||
        code === 429 ||
        code === 500 ||
        code === 502 ||
        code === 504 ||
        code === 404 ||
        err instanceof SyntaxError;
      if (!isTransient) {
        throw err;
      }
    }
  }
  throw lastErr;
}

const VALID_AI_DURATIONS = new Set(['0', '1', '2', '4', '8', '16', '32', '64', '128']);
const AI_BASE_QUARTER_MAP: Record<string, number> = {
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
const AI_EXACT_RHYTHM_TOKENS: Array<{ q: number; duration: string; dotted?: boolean }> = [
  { q: 8, duration: '0' },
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

function computeAiBeatQuarterBeats(b: Record<string, unknown>): number {
  let val = AI_BASE_QUARTER_MAP[String(b.duration ?? '4')] ?? 1;
  if (b.doubleDotted) val *= 1.75;
  else if (b.dotted) val *= 1.5;
  if (b.triplet) val *= 2 / 3;
  return val;
}

function normalizeAiMeasureBeats(
  beats: Array<Record<string, unknown>>,
  tsNum: number,
  tsDen: number
): Array<Record<string, unknown>> {
  const safeNum = Math.max(1, Math.min(16, Math.round(tsNum || 4)));
  const safeDen = [2, 4, 8, 16].includes(tsDen) ? tsDen : 4;
  const targetQ = safeNum * (4 / safeDen);
  const EPS = 0.005;

  const out: Array<Record<string, unknown>> = [];
  let sumQ = 0;

  for (const beat of beats) {
    const q = computeAiBeatQuarterBeats(beat);
    if (sumQ + q <= targetQ + EPS) {
      out.push(beat);
      sumQ += q;
      if (Math.abs(targetQ - sumQ) <= EPS) break;
    } else {
      const rem = targetQ - sumQ;
      if (rem >= 0.03) {
        const fit = AI_EXACT_RHYTHM_TOKENS.find((t) => t.q <= rem + EPS);
        if (fit) {
          out.push({
            ...beat,
            duration: fit.duration,
            ...(fit.dotted ? { dotted: true } : { dotted: false }),
            triplet: false,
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
      AI_EXACT_RHYTHM_TOKENS.find((t) => t.q <= rem + EPS) ||
      AI_EXACT_RHYTHM_TOKENS[AI_EXACT_RHYTHM_TOKENS.length - 1];
    out.push({
      duration: pick.duration,
      ...(pick.dotted ? { dotted: true } : {}),
      isRest: true,
      notes: [],
    });
    sumQ += pick.q;
  }

  return out.length > 0 ? out : [{ duration: '1', isRest: true, notes: [] }];
}

function consolidateAiRests(
  beats: Array<Record<string, unknown>>,
  tsNum: number,
  tsDen: number
): Array<Record<string, unknown>> {
  const EPS = 0.004;
  const barQ = tsNum * (4 / tsDen);
  const out: Array<Record<string, unknown>> = [];
  let i = 0;

  while (i < beats.length) {
    const b = beats[i];
    const isRestBeat = Boolean(b.isRest) || !Array.isArray(b.notes) || b.notes.length === 0;
    if (!isRestBeat) {
      out.push(b);
      i++;
      continue;
    }

    let j = i;
    let restQ = 0;
    while (j < beats.length) {
      const bj = beats[j];
      const rj = Boolean(bj.isRest) || !Array.isArray(bj.notes) || bj.notes.length === 0;
      if (!rj) break;
      restQ += computeAiBeatQuarterBeats(bj);
      j++;
    }

    if (Math.abs(restQ - barQ) <= EPS && barQ >= 0.99 && barQ <= 4.05) {
      out.push({ duration: '1', isRest: true, notes: [] });
      i = j;
      continue;
    }

    let rem = restQ;
    let guard = 0;
    while (rem > EPS && guard < 16) {
      guard++;
      const token =
        AI_EXACT_RHYTHM_TOKENS.find((t) => t.q <= Math.min(rem + EPS, barQ + EPS)) ||
        AI_EXACT_RHYTHM_TOKENS[AI_EXACT_RHYTHM_TOKENS.length - 1];
      out.push({
        duration: token.duration,
        ...(token.dotted ? { dotted: true } : {}),
        isRest: true,
        notes: [],
      });
      rem -= token.q;
    }
    i = j;
  }

  return out;
}

const SERVER_NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

function formatTuningWithNotes(tuningArr: number[], stringsCount: number): string {
  return Array.from({ length: stringsCount }, (_, idx) => {
    const midi = Number(tuningArr[idx] ?? 52);
    const pc = SERVER_NOTE_NAMES[((midi % 12) + 12) % 12];
    const oct = Math.floor(midi / 12) - 1;
    return `cuerda ${idx}=${pc}${oct}(${midi})`;
  }).join(', ');
}

interface AiBeatSlotContext {
  startQ: number;
  endQ: number;
  chordTonePitchClasses?: number[];
  soundingPitchClasses?: number[];
  rootPitchClass?: number;
  harmonyLabel?: string;
}

interface AiBarSanitizeContext {
  allowedPitchClasses?: number[];
  chordTonePitchClasses?: number[];
  rootPitchClass?: number;
  beatSlots?: AiBeatSlotContext[];
}

function snapFretToHarmonicTarget(
  openMidi: number,
  fret: number,
  maxFret: number,
  primaryPcs: Set<number>,
  fallbackPcs: Set<number>,
  soundingPcs: Set<number>,
  preferredRootPc?: number
): number {
  const clamped = Math.max(0, Math.min(maxFret, Math.round(fret)));
  const activeSet = primaryPcs.size > 0 ? primaryPcs : fallbackPcs;
  if (activeSet.size === 0) return clamped;

  const scoreCandidate = (candFret: number, targetSet: Set<number>): number => {
    const pc = ((openMidi + candFret) % 12 + 12) % 12;
    if (!targetSet.has(pc)) return Infinity;
    let score = Math.abs(candFret - clamped);
    // Avoid harsh minor-2nd clashes against currently sounding notes unless it's an explicit chord tone
    if (!primaryPcs.has(pc)) {
      for (const sPc of soundingPcs) {
        const diff = (pc - sPc + 12) % 12;
        if (diff === 1 || diff === 11) {
          score += 3.5;
        }
      }
    }
    if (preferredRootPc !== undefined && pc === preferredRootPc) {
      score -= 0.4;
    }
    return score;
  };

  let bestFret = -1;
  let bestScore = Infinity;

  for (let delta = 0; delta <= 6; delta++) {
    const candidates = delta === 0 ? [clamped] : [clamped - delta, clamped + delta];
    for (const cand of candidates) {
      if (cand < 0 || cand > maxFret) continue;
      const sc = scoreCandidate(cand, activeSet);
      if (sc < bestScore) {
        bestScore = sc;
        bestFret = cand;
      }
    }
    if (bestFret >= 0 && bestScore <= 1.2) break;
  }

  if (bestFret >= 0) return bestFret;

  if (fallbackPcs.size > 0 && fallbackPcs !== activeSet) {
    for (let delta = 0; delta <= 6; delta++) {
      const candidates = delta === 0 ? [clamped] : [clamped - delta, clamped + delta];
      for (const cand of candidates) {
        if (cand < 0 || cand > maxFret) continue;
        const pc = ((openMidi + cand) % 12 + 12) % 12;
        if (fallbackPcs.has(pc)) return cand;
      }
    }
  }

  return clamped;
}

function normalizeDrumStringForFret(drumMidi: number, fallbackString: number, stringsCount: number): number {
  const maxStr = Math.max(0, stringsCount - 1);
  if (drumMidi === 35 || drumMidi === 36) return Math.min(5, maxStr);
  if (drumMidi === 41 || drumMidi === 43) return Math.min(4, maxStr);
  if (drumMidi === 45 || drumMidi === 47 || drumMidi === 48 || drumMidi === 50) return Math.min(3, maxStr);
  if (drumMidi === 37 || drumMidi === 38 || drumMidi === 39 || drumMidi === 40) return Math.min(2, maxStr);
  if (drumMidi === 42 || drumMidi === 44 || drumMidi === 46 || drumMidi === 51 || drumMidi === 53 || drumMidi === 59) {
    return Math.min(1, maxStr);
  }
  if (drumMidi === 49 || drumMidi === 52 || drumMidi === 55 || drumMidi === 57) return 0;
  return Math.max(0, Math.min(maxStr, fallbackString));
}

function sanitizeAiMeasure(
  raw: Record<string, unknown> | undefined,
  measureNumber: number,
  stringsCount: number,
  isDrums: boolean,
  tsNum = 4,
  tsDen = 4,
  tuning: number[] = [64, 59, 55, 50, 45, 40],
  barCtx: AiBarSanitizeContext = {},
  isBass = false
): Record<string, unknown> {
  const allowedPcSet = new Set(
    (barCtx.allowedPitchClasses || []).filter((n) => Number.isInteger(n) && n >= 0 && n < 12)
  );
  const barChordPcSet = new Set(
    (barCtx.chordTonePitchClasses || []).filter((n) => Number.isInteger(n) && n >= 0 && n < 12)
  );
  const beatSlots = Array.isArray(barCtx.beatSlots) ? barCtx.beatSlots : [];
  const maxFret = isBass ? 22 : 24;

  const rawBeats = Array.isArray(raw?.beats) ? (raw.beats as Array<Record<string, unknown>>) : [];
  const cleanBeats = rawBeats.slice(0, 32).map((b) => {
    const durStr = String(b?.duration ?? '4');
    const duration = VALID_AI_DURATIONS.has(durStr) ? durStr : '4';
    const rawNotes = Array.isArray(b?.notes) ? (b.notes as Array<Record<string, unknown>>) : [];
    const seenStrings = new Set<number>();
    const cleanNotes = rawNotes
      .slice(0, stringsCount)
      .map((n) => {
        const rawStr = Math.max(0, Math.min(stringsCount - 1, Math.round(Number(n?.string) || 0)));
        const rawFret = isDrums
          ? Math.max(27, Math.min(87, Math.round(Number(n?.fret) || 36)))
          : Math.max(0, Math.min(maxFret, Math.round(Number(n?.fret) || 0)));
        const strVal = isDrums ? normalizeDrumStringForFret(rawFret, rawStr, stringsCount) : rawStr;
        const velVal = Math.max(30, Math.min(127, Math.round(Number(n?.velocity) || 94)));
        return {
          string: strVal,
          fret: rawFret,
          velocity: velVal,
          ...(n?.palmMute ? { palmMute: true } : {}),
          ...(n?.hammerOn ? { hammerOn: true } : {}),
          ...(n?.pullOff ? { pullOff: true } : {}),
          ...(n?.slide ? { slide: true } : {}),
          ...(typeof n?.bend === 'number' && n.bend > 0 ? { bend: Math.min(4, Number(n.bend)) } : {}),
          ...(n?.vibrato ? { vibrato: true } : {}),
          ...(n?.wideVibrato ? { wideVibrato: true } : {}),
          ...(n?.harmonic ? { harmonic: true } : {}),
          ...(n?.pinchHarmonic ? { pinchHarmonic: true } : {}),
          ...(n?.tap ? { tap: true } : {}),
          ...(n?.letRing ? { letRing: true } : {}),
          ...(n?.staccato ? { staccato: true } : {}),
          ...(n?.accent ? { accent: true } : {}),
          ...(n?.heavyAccent ? { heavyAccent: true } : {}),
          ...(n?.ghost ? { ghost: true } : {}),
          ...(n?.tie ? { tie: true } : {}),
        };
      })
      .filter((n) => {
        if (isDrums) return true;
        if (seenStrings.has(n.string)) return false;
        seenStrings.add(n.string);
        return true;
      });
    const isRest = Boolean(b?.isRest) || cleanNotes.length === 0;
    return {
      duration,
      ...(b?.dotted ? { dotted: true } : {}),
      ...(b?.triplet ? { triplet: true } : {}),
      ...(isRest ? { isRest: true } : {}),
      ...(typeof b?.chordName === 'string' && b.chordName.trim() ? { chordName: b.chordName.trim().slice(0, 24) } : {}),
      ...(b?.brush === 'up' || b?.brush === 'down' ? { brush: b.brush } : {}),
      notes: isRest ? [] : cleanNotes,
    };
  });

  const normalizedBeats = consolidateAiRests(normalizeAiMeasureBeats(cleanBeats, tsNum, tsDen), tsNum, tsDen);

  if (!isDrums) {
    let qPos = 0;
    for (let bIdx = 0; bIdx < normalizedBeats.length; bIdx++) {
      const beat = normalizedBeats[bIdx];
      const beatQ = computeAiBeatQuarterBeats(beat);
      const notes = Array.isArray(beat.notes) ? (beat.notes as Array<Record<string, unknown>>) : [];

      if (!beat.isRest && notes.length > 0) {
        const slot =
          beatSlots.find((s) => qPos >= s.startQ - 0.02 && qPos < s.endQ - 0.005) ||
          beatSlots[beatSlots.length - 1];
        const slotChordPcs = new Set(
          (slot?.chordTonePitchClasses && slot.chordTonePitchClasses.length > 0
            ? slot.chordTonePitchClasses
            : Array.from(barChordPcSet)
          ).filter((n) => Number.isInteger(n) && n >= 0 && n < 12)
        );
        const slotSoundingPcs = new Set(
          (slot?.soundingPitchClasses || []).filter((n) => Number.isInteger(n) && n >= 0 && n < 12)
        );
        const slotRoot =
          typeof slot?.rootPitchClass === 'number'
            ? slot.rootPitchClass
            : typeof barCtx.rootPitchClass === 'number'
            ? barCtx.rootPitchClass
            : undefined;

        const isStrongBeat = bIdx === 0 || Math.abs(qPos - Math.round(qPos)) < 0.06 || beatQ >= 0.99;
        const isChordBeat = notes.length >= 2;
        const lockToChord = isChordBeat || isStrongBeat;

        const primaryPcs = lockToChord
          ? slotChordPcs.size > 0
            ? slotChordPcs
            : allowedPcSet
          : allowedPcSet.size > 0
          ? allowedPcSet
          : slotChordPcs;
        const fallbackPcs = allowedPcSet.size > 0 ? allowedPcSet : slotChordPcs;

        // Bass beat 1 strongly favors the active chord root/fifth
        const bassDownbeatRoot = isBass && qPos < 0.06 ? slotRoot : undefined;
        const bassPrimaryPcs =
          bassDownbeatRoot !== undefined
            ? new Set([bassDownbeatRoot, (bassDownbeatRoot + 7) % 12, ...Array.from(slotChordPcs)])
            : primaryPcs;

        for (const note of notes) {
          const strIdx = Number(note.string) || 0;
          const openMidi = tuning[strIdx] ?? 52;
          note.fret = snapFretToHarmonicTarget(
            openMidi,
            Number(note.fret) || 0,
            maxFret,
            isBass ? bassPrimaryPcs : primaryPcs,
            fallbackPcs,
            slotSoundingPcs,
            isBass ? slotRoot : undefined
          );
        }
      }
      qPos += beatQ;
    }
  }

  return {
    number: measureNumber,
    ...(typeof raw?.section === 'string' && raw.section.trim() ? { section: raw.section.trim().slice(0, 48) } : {}),
    beats: normalizedBeats,
  };
}

async function startServer() {
  const app = express();
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, service: 'riffstudio' });
  });

  // 1. AI Track Composer (unlimited measures, predictive & synchronized with existing tracks)
  app.post('/api/ai/generate-track', async (req: Request, res: Response) => {
    try {
      const {
        title = 'Sin título',
        bpm = 100,
        keySignature = 'Em',
        timeSignature = { numerator: 4, denominator: 4 },
        instrument = 'electric_clean',
        instrumentSpec = '',
        musicalStyle = '',
        strings = 6,
        tuning = [64, 59, 55, 50, 45, 40],
        measureCount = 4,
        startMeasure,
        endMeasure,
        totalMeasureCount,
        previousTailSummary: clientPreviousTailSummary,
        prompt = 'Acompañamiento melódico expresivo',
        existingTracksSummary = '',
        scoreContext,
      } = req.body ?? {};

      const ai = getAiClient();

      const safeStrings = Math.max(4, Math.min(8, Math.round(Number(strings) || 6)));
      const safeTsNum = Math.max(1, Math.min(16, Math.round(Number(timeSignature?.numerator) || 4)));
      const safeTsDen = [2, 4, 8, 16].includes(Number(timeSignature?.denominator))
        ? Number(timeSignature.denominator)
        : 4;
      const safeMeasureCount = Math.max(1, Math.round(Number(measureCount) || 4));
      const rangeStart = Math.max(1, Math.round(Number(startMeasure) || 1));
      const rangeEnd = Math.max(rangeStart, Math.min(rangeStart + 15, Math.round(Number(endMeasure) || safeMeasureCount)));
      const overallTotal = Math.max(rangeEnd, Math.round(Number(totalMeasureCount) || safeMeasureCount));
      const isDrums = instrument === 'drums';
      const isBass = instrument === 'bass_finger' || instrument === 'bass_slap';
      const cleanSpec = String(instrumentSpec || '').trim().slice(0, 140);
      const cleanStyle = String(musicalStyle || '').trim().slice(0, 120);
      const wantsDoubleKick =
        isDrums && /doble\s*bombo|double\s*kick|double\s*bass|metal|djent|thrash|death|prog/i.test(`${cleanSpec} ${cleanStyle} ${prompt}`);

      const ctxMeasures: Array<{
        number?: number;
        timeSignature?: { numerator: number; denominator: number };
        tempo?: number;
        section?: string;
        inferredHarmony?: string;
        bassRoot?: string;
        allowedPitchClasses?: number[];
        chordTonePitchClasses?: number[];
        beatSlots?: AiBeatSlotContext[];
        beatAccentsQ?: number[];
        tracks?: Array<{
          trackName: string;
          instrument: string;
          roleHint: string;
          rhythm: string;
          pitches: string[];
          chordNames: string[];
          avgVelocity: number;
          techniques: string[];
          isEmptyRest: boolean;
        }>;
      }> = Array.isArray(scoreContext?.measures) ? scoreContext.measures : [];

      const ctxByNumber = new Map<number, (typeof ctxMeasures)[number]>();
      ctxMeasures.forEach((cm, idx) => {
        const num = Number(cm.number) || idx + 1;
        ctxByNumber.set(num, cm);
      });

      const projectProfile = scoreContext?.projectProfile || null;
      const pitchPool: string[] = Array.isArray(projectProfile?.predominantPitchClasses)
        ? projectProfile.predominantPitchClasses.slice(0, 7)
        : [];
      const sectionsSummary: string[] = Array.isArray(projectProfile?.sectionsSummary)
        ? projectProfile.sectionsSummary.slice(0, 12)
        : [];

      const CHUNK_SIZE = 4;
      const spanMeasures = rangeEnd - rangeStart + 1;
      const totalChunks = Math.ceil(spanMeasures / CHUNK_SIZE);
      const allMeasures: Array<Record<string, unknown>> = [];
      let trackName = '';
      let toneDescription = '';
      let previousTailSummary =
        typeof clientPreviousTailSummary === 'string' && clientPreviousTailSummary.trim()
          ? clientPreviousTailSummary.trim().slice(0, 320)
          : 'Inicio de la obra.';

      const trackSchema: Schema = {
        type: Type.OBJECT,
        properties: {
          trackName: { type: Type.STRING, description: 'Nombre corto de la pista en español' },
          toneDescription: { type: Type.STRING, description: 'Breve descripción del timbre sugerido' },
          measures: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                number: { type: Type.INTEGER },
                section: { type: Type.STRING },
                beats: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      duration: { type: Type.STRING },
                      dotted: { type: Type.BOOLEAN },
                      triplet: { type: Type.BOOLEAN },
                      isRest: { type: Type.BOOLEAN },
                      chordName: { type: Type.STRING },
                      brush: { type: Type.STRING },
                      notes: {
                        type: Type.ARRAY,
                        items: {
                          type: Type.OBJECT,
                          properties: {
                            string: { type: Type.INTEGER },
                            fret: { type: Type.INTEGER },
                            velocity: { type: Type.INTEGER },
                            palmMute: { type: Type.BOOLEAN },
                            hammerOn: { type: Type.BOOLEAN },
                            pullOff: { type: Type.BOOLEAN },
                            slide: { type: Type.BOOLEAN },
                            bend: { type: Type.INTEGER },
                            vibrato: { type: Type.BOOLEAN },
                            harmonic: { type: Type.BOOLEAN },
                            pinchHarmonic: { type: Type.BOOLEAN },
                            letRing: { type: Type.BOOLEAN },
                            staccato: { type: Type.BOOLEAN },
                            accent: { type: Type.BOOLEAN },
                            heavyAccent: { type: Type.BOOLEAN },
                            ghost: { type: Type.BOOLEAN },
                            tie: { type: Type.BOOLEAN },
                          },
                          required: ['string', 'fret'],
                        },
                      },
                    },
                    required: ['duration', 'notes'],
                  },
                },
              },
              required: ['number', 'beats'],
            },
          },
        },
        required: ['trackName', 'measures'],
      };

      const safeTuningArr = Array.isArray(tuning) && tuning.length > 0 ? tuning.map(Number) : [64, 59, 55, 50, 45, 40];
      const tuningWithNotes = formatTuningWithNotes(safeTuningArr, safeStrings);

      const roleRules = isDrums
        ? `- Rol Batería (drums):
  * Cuerdas/Frets EXACTOS: string 5 fret 36 (Bombo 1 / Kick) y fret 35 (Bombo 2 / Segundo pedal para doble bombo), string 3 fret 38 (Caja / Snare, usa velocity 50-65 con ghost=true para notas fantasma), string 1 fret 42 (Closed Hi-Hat), string 2 fret 46 (Open Hi-Hat) o fret 51 (Ride), string 0 fret 49 (Crash) / 57 (Crash 2) / 52 (China), string 4 fret 45/47/48/43 (Toms).
  * ${
    wantsDoubleKick
      ? 'DOBLE BOMBO / METAL ACTIVO: Usa patrones reales de doble pedal alternando bombo 36 y 35 en semicorcheas ("16") o tresillos de semicorchea ("16" con triplet=true) acoplados a los riffs/acentos del bajo y guitarras, caja cortante (38), acentos en china/crash (52/49) y fills técnicos de toms en las transiciones.'
      : 'Alinea el bombo (36) con los acentos rítmicos y notas de bajo de las demás pistas, caja (38) en backbeat o groove, ride/hi-hat acorde al estilo y crash (49) al iniciar secciones nuevas.'
  }`
        : isBass
        ? `- Rol Bajo (${instrument}):
  * Afinación EXACTA (MIDI = nota cuerda al aire + traste): ${tuningWithNotes}. Trastes 0..22.
  * Toca OBLIGATORIAMENTE la raíz armónica exacta (Bajo / PulsosQ) en el pulso 1 y en los tiempos fuertes de cada acorde (${cleanSpec || 'bajo estándar'}), siguiendo al pie de la letra las notas de Acorde=[...] en cada pulso y usando solo notas de Escala=[...] para rellenos rítmicos sincronizados con la batería/guitarras.`
        : `- Rol Guitarra / Melodía (${instrument}):
  * Afinación EXACTA (MIDI = nota cuerda al aire + traste): ${tuningWithNotes}. Trastes 0..24.
  * Calcula SIEMPRE traste = (nota MIDI deseada - MIDI cuerda al aire) para no desafinar jamás. Respeta la configuración (${cleanSpec || 'estándar'}) y ADECÚATE exactamente a las notas de Acorde=[...] y PulsosQ=[...] en los tiempos fuertes y acordes; usa Escala=[...] únicamente en notas breves de paso, evitando disonancias de semitono contra las pistas existentes.`;

      for (let chunkIdx = 0; chunkIdx < totalChunks; chunkIdx++) {
        const startNum = rangeStart + chunkIdx * CHUNK_SIZE;
        const endNum = Math.min(rangeEnd, startNum + CHUNK_SIZE - 1);
        const chunkCount = endNum - startNum + 1;

        const chunkLines: string[] = [];
        for (let mNum = startNum; mNum <= endNum; mNum++) {
          const cm = ctxByNumber.get(mNum) || ctxMeasures[mNum - rangeStart];
          const barNum = cm?.timeSignature?.numerator || safeTsNum;
          const barDen = cm?.timeSignature?.denominator || safeTsDen;
          const barTargetQ = barNum * (4 / barDen);
          const tsStr = `${barNum}/${barDen} = ${barTargetQ} negras exactas`;
          if (cm) {
            const metaParts = [
              `C.${mNum} [${tsStr}`,
              cm.tempo ? `${cm.tempo}BPM` : null,
              cm.section ? `Sec:"${cm.section}"` : null,
            ]
              .filter(Boolean)
              .join(' | ');
            const tracksStr =
              cm.tracks && cm.tracks.length > 0
                ? cm.tracks
                    .slice(0, 4)
                    .map(
                      (t) =>
                        `${String(t.trackName).slice(0, 18)}(${t.instrument}): ${
                          t.isEmptyRest ? 'SILENCIO' : String(t.rhythm || '').slice(0, 70)
                        }`
                    )
                    .join(' || ')
                : 'Sin otras pistas en este compás';
            const allowedNames = Array.isArray(cm.allowedPitchClasses)
              ? cm.allowedPitchClasses.map((n) => SERVER_NOTE_NAMES[n]).filter(Boolean).join(',')
              : '';
            const chordToneNames = Array.isArray(cm.chordTonePitchClasses)
              ? cm.chordTonePitchClasses.map((n) => SERVER_NOTE_NAMES[n]).filter(Boolean).join(',')
              : '';
            const slotsInfo =
              Array.isArray(cm.beatSlots) && cm.beatSlots.length > 0
                ? ` PulsosQ=[${cm.beatSlots
                    .map((s) => {
                      const tones = (s.chordTonePitchClasses || [])
                        .map((n) => SERVER_NOTE_NAMES[n])
                        .filter(Boolean)
                        .join(',');
                      return `${s.startQ}-${s.endQ}:${s.harmonyLabel || '-'}(${tones})`;
                    })
                    .join(' | ')}]`
                : '';
            const accentsInfo =
              Array.isArray(cm.beatAccentsQ) && cm.beatAccentsQ.length > 0
                ? ` AcentosQ=[${cm.beatAccentsQ.slice(0, 8).join(',')}]`
                : '';
            chunkLines.push(
              `${metaParts}] Armonía="${cm.inferredHarmony || keySignature}" Bajo="${cm.bassRoot || '-'}" Acorde=[${chordToneNames || '-'}] Escala=[${allowedNames || '-'}]${slotsInfo}${accentsInfo} -> ${tracksStr}`
            );
          } else {
            chunkLines.push(
              `C.${mNum} [${tsStr}] Armonía="${keySignature}" -> Continúa progresión en tonalidad ${keySignature}.`
            );
          }
        }

        const systemInstruction = `Eres un compositor de sesión, arreglista y transcriptor experto en Guitar Pro.
Compón una pista musical PREDICTIVA, COHERENTE, AFINADA y SINCRONIZADA con las pistas existentes, aplicando EXACTAMENTE la configuración de instrumento y el estilo musical solicitados.
Reglas:
- Devuelve exactamente ${chunkCount} compases numerados del ${startNum} al ${endNum} en "measures".
- CRÍTICO: cada compás debe sumar EXACTAMENTE los tiempos indicados entre corchetes (por ejemplo en 4/4 suma 4 negras: 4×"4", o 8×"8", o 16×"16"; en 3/4 suma 3 negras; en 6/8 suma 3 negras = 6×"8"). NUNCA dejes compases incompletos ni sobrepasados.
- ARMONÍA OBLIGATORIA: Cada nota en tiempos fuertes o acordes debe pertenecer estrictamente a las notas de PulsosQ / Acorde del compás en ese instante; las notas rápidas de paso deben pertenecer a Escala. Nunca pongas notas ajenas que desafinen con las demás pistas.
- Valores válidos de duration: "1" (4 negras), "2" (2 negras), "4" (1 negra), "8" (0.5 negra), "16" (0.25 negra), "32" (0.125 negra). Con dotted=true multiplica ×1.5; tres tresillos (triplet=true) equivalen a dos notas de esa figura.
- Cuerdas válidas: 0 a ${safeStrings - 1} (0 = más aguda).
${cleanStyle ? `- ESTILO MUSICAL OBLIGATORIO: "${cleanStyle}". Refleja sus patrones rítmicos, síncopas, acentos, articulaciones y vocabulario técnico propios.` : ''}
${cleanSpec ? `- CONFIGURACIÓN DEL INSTRUMENTO OBLIGATORIA: "${cleanSpec}". Adapta las piezas/cuerdas, técnica y ejecución a esta configuración exacta.` : ''}
${roleRules}
- Usa las subdivisiones rítmicas necesarias para el estilo (por ejemplo semicorcheas "16" o tresillos para doble bombo, riffs técnicos o metal progresivo, hasta 24 beats por compás cuando el patrón lo requiera) y responde solo con JSON válido.`;

        const userPrompt = `Canción: "${title}" | Tonalidad: ${keySignature} | Tempo base: ${bpm} BPM | Total compases: ${overallTotal}.
Instrumento base: ${instrument}${cleanSpec ? ` | Configuración pedida: ${cleanSpec}` : ''}${cleanStyle ? ` | Estilo musical: ${cleanStyle}` : ''}.
Pistas existentes: ${String(existingTracksSummary || 'Ninguna todavía').slice(0, 220)}.
Notas predominantes: ${pitchPool.length ? pitchPool.join(', ') : keySignature}.
Secciones: ${sectionsSummary.length ? sectionsSummary.join(' -> ') : 'Forma libre'}.
Petición del músico: ${String(prompt).slice(0, 320)}

Compases ${startNum} a ${endNum} (de ${overallTotal}).
Continuidad previa: ${previousTailSummary}

Contexto compás a compás:
${chunkLines.join('\n')}`;

        const parsed = (await generateStructuredJson(ai, {
          contents: userPrompt,
          systemInstruction,
          responseSchema: trackSchema,
          preferFastPrimary: false,
        })) as {
          trackName?: string;
          toneDescription?: string;
          measures?: Array<Record<string, unknown>>;
        };

        if (chunkIdx === 0) {
          trackName = String(parsed.trackName || 'Pista IA');
          toneDescription = String(parsed.toneDescription || '');
        }

        const profileAllowedPcs: number[] = Array.isArray(projectProfile?.scalePitchClasses)
          ? projectProfile.scalePitchClasses.map(Number)
          : [];
        const chunkMeasures = Array.isArray(parsed.measures) ? parsed.measures : [];
        for (let offset = 0; offset < chunkCount; offset++) {
          const mNum = startNum + offset;
          const cm = ctxByNumber.get(mNum) || ctxMeasures[mNum - rangeStart];
          const barNum = cm?.timeSignature?.numerator || safeTsNum;
          const barDen = cm?.timeSignature?.denominator || safeTsDen;
          const barAllowed =
            Array.isArray(cm?.allowedPitchClasses) && cm.allowedPitchClasses.length > 0
              ? cm.allowedPitchClasses.map(Number)
              : profileAllowedPcs;
          const barChordTones =
            Array.isArray(cm?.chordTonePitchClasses) && cm.chordTonePitchClasses.length > 0
              ? cm.chordTonePitchClasses.map(Number)
              : barAllowed.slice(0, 3);
          const bassRootIdx = cm?.bassRoot ? SERVER_NOTE_NAMES.indexOf(cm.bassRoot) : -1;
          const item = sanitizeAiMeasure(
            chunkMeasures[offset],
            mNum,
            safeStrings,
            isDrums,
            barNum,
            barDen,
            safeTuningArr,
            {
              allowedPitchClasses: barAllowed,
              chordTonePitchClasses: barChordTones,
              rootPitchClass: bassRootIdx >= 0 ? bassRootIdx : undefined,
              beatSlots: Array.isArray(cm?.beatSlots) ? cm.beatSlots : undefined,
            },
            isBass
          );
          allMeasures.push(item);
        }

        const tailSlice = allMeasures.slice(-2);
        previousTailSummary = tailSlice
          .map((tm) => {
            const beats = Array.isArray(tm.beats)
              ? (tm.beats as Array<{
                  duration?: string;
                  chordName?: string;
                  isRest?: boolean;
                  notes?: Array<{ string: number; fret: number }>;
                }>)
              : [];
            const desc = beats
              .slice(0, 8)
              .map((b) =>
                b.isRest || !b.notes?.length
                  ? `${b.duration || '4'}(R)`
                  : `${b.duration || '4'}(${b.notes.map((n) => `s${n.string}:t${n.fret}`).join('+')})`
              )
              .join(' ');
            return `C.${tm.number}${beats[0]?.chordName ? `[${beats[0].chordName}]` : ''}: ${desc}`;
          })
          .join(' | ');
      }

      res.json({
        trackName: trackName || 'Pista IA',
        toneDescription,
        measures: allMeasures,
        previousTailSummary,
      });
    } catch (err) {
      console.error('Error en /api/ai/generate-track:', err);
      const formatted = formatAiError(err, 'No se pudo generar la pista con IA en este momento.');
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 2. AI High-Fidelity Sound & Tone Designer (New Custom Synthesis OR Parameter Tweak)
  app.post('/api/ai/tone', async (req: Request, res: Response) => {
    try {
      const {
        prompt = 'Sonido de estudio cálido y realista',
        instrument = 'electric_clean',
        mode = 'create_new',
        currentTone,
      } = req.body ?? {};
      const ai = getAiClient();
      const safeMode = mode === 'tweak_params' ? 'tweak_params' : 'create_new';

      if (safeMode === 'tweak_params') {
        const hasCustomSynth = Boolean(currentTone && typeof currentTone === 'object' && currentTone.customSynth);
        const parsed = await generateStructuredJson(ai, {
          preferFastPrimary: true,
          contents: `Instrumento base actual (MANTENER INTACTO): "${instrument}".
¿Tiene motor de síntesis IA propio?: ${hasCustomSynth ? 'SÍ (mantener synthEngine, waveform y carácter base, ajustando solo lo que pida el músico)' : 'NO'}.
Parámetros actuales: ${currentTone ? JSON.stringify(currentTone) : 'Por defecto'}.
Modificación solicitada por el músico: "${prompt}".`,
          systemInstruction: `Eres un ingeniero de mezcla, diseñador sonoro y técnico de amplificadores.
El músico quiere MODIFICAR UN SONIDO EXISTENTE conservando su esencia e instrumento/motor base y aplicando exactamente los cambios pedidos (por ejemplo: "dale un poco más de delay", "menos brillo", "más cuerpo", "sube el reverb", "más subgrave", "ataque más suave"):
- Toma los valores numéricos actuales de currentTone como punto de partida y modifica SOLO lo necesario de forma musical y audible (p. ej. "más delay" -> sube delayMix +18..30 y ajusta delayTimeMs si conviene; "un poco más de reverb" -> sube reverbMix +15..25).
- ampModel permitido: clean_twin, tweed_crunch, modern_highgain, acoustic_preamp, bass_svt, studio_direct
- cabinet permitido: 4x12_vintage, 1x12_open, 2x12_jazz, acoustic_dreadnought, bass_8x10, direct_line
- Parámetros DSP 0..100 (delayTimeMs 60..800): gain, drive, brightness, bodyResonance, pickAttack, bass, mid, treble, reverbMix, delayMix, delayTimeMs, chorusMix, compression, aiRealism.
- Si el sonido tiene customSynth, también puedes afinar opcionalmente: sustainMs (400..4000), attackMs (2..380), subOctaveMix (0..100), shimmerOctaveMix (0..100), detuneCents (0..42), tremoloRate10 (0..80), tremoloDepth (0..100).
- Responde siempre en español en "notes" y conserva o afina "toneLabel".`,
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              toneLabel: { type: Type.STRING },
              ampModel: { type: Type.STRING },
              cabinet: { type: Type.STRING },
              gain: { type: Type.INTEGER },
              drive: { type: Type.INTEGER },
              brightness: { type: Type.INTEGER },
              bodyResonance: { type: Type.INTEGER },
              pickAttack: { type: Type.INTEGER },
              bass: { type: Type.INTEGER },
              mid: { type: Type.INTEGER },
              treble: { type: Type.INTEGER },
              reverbMix: { type: Type.INTEGER },
              delayMix: { type: Type.INTEGER },
              delayTimeMs: { type: Type.INTEGER },
              chorusMix: { type: Type.INTEGER },
              compression: { type: Type.INTEGER },
              aiRealism: { type: Type.INTEGER },
              sustainMs: { type: Type.INTEGER },
              attackMs: { type: Type.INTEGER },
              subOctaveMix: { type: Type.INTEGER },
              shimmerOctaveMix: { type: Type.INTEGER },
              detuneCents: { type: Type.INTEGER },
              tremoloRate10: { type: Type.INTEGER },
              tremoloDepth: { type: Type.INTEGER },
              notes: { type: Type.STRING },
            },
            required: [
              'toneLabel',
              'ampModel',
              'cabinet',
              'gain',
              'drive',
              'brightness',
              'bodyResonance',
              'pickAttack',
              'bass',
              'mid',
              'treble',
              'reverbMix',
              'delayMix',
              'delayTimeMs',
              'chorusMix',
              'compression',
              'aiRealism',
            ],
          },
        });

        res.json({ mode: 'tweak_params', ...(parsed as Record<string, unknown>) });
        return;
      }

      const parsed = (await generateStructuredJson(ai, {
        preferFastPrimary: true,
        contents: `Pista destino (solo referencia de afinación, NO copiar timbre): "${instrument}".
Descripción del sonido totalmente nuevo a sintetizar: "${prompt}".`,
        systemInstruction: `Eres un diseñador de sonido y sintetista experto en síntesis física waveguide, FM, osciladores analógicos y formantes.
Debes CREAR UN SONIDO TOTALMENTE NUEVO DESDE CERO (sin copiar el instrumento MIDI actual).
Reglas:
- synthEngine: plucked_waveguide | hybrid_layered | analog_osc | fm_bell_pad | bowed_string
- waveform: sine | triangle | sawtooth | square
- saturationCharacter: clean | warm_tube | tight_metal | fuzz_octave | tape_warmth
- ampModel: clean_twin | tweed_crunch | modern_highgain | acoustic_preamp | bass_svt | studio_direct
- cabinet: 4x12_vintage | 1x12_open | 2x12_jazz | acoustic_dreadnought | bass_8x10 | direct_line
- harmonicWeightsPct: array de exactamente 8 enteros (0 a 150) para los primeros 8 armónicos.
- Enteros: inharmonicity (0..100), pluckPositionPct (5..48), loopDampingPct (8..65), sustainMs (400..4000), attackMs (2..380), subOctaveMix (0..100), shimmerOctaveMix (0..100), detuneCents (0..42), formantHz (160..2500), formantQ10 (7..75, donde 25 = Q 2.5), formantGainDb (-6..14), tremoloRate10 (0..80, donde 35 = 3.5Hz), tremoloDepth (0..100).
- DSP 0..100 (delayTimeMs 60..800): gain, drive, brightness, bodyResonance, pickAttack, bass, mid, treble, reverbMix, delayMix, delayTimeMs, chorusMix, compression, aiRealism.
- Si pide sonido tétrico/oscuro con eco y reverb: usa fm_bell_pad, bowed_string o hybrid_layered; inharmonicity 30..65, attackMs 35..160, subOctaveMix 30..60, shimmerOctaveMix 20..50, detuneCents 14..28, reverbMix 80..95, delayMix 55..78, delayTimeMs 420..620, chorusMix 40..65.
- Si pide potencia agresiva / power metal / synth-metal: usa hybrid_layered o analog_osc, saturationCharacter tight_metal o fuzz_octave, attackMs 2..6, gain 84..96, drive 80..95, compression 70..88.
- Escribe en español "toneLabel", "synthDescription" y "notes".`,
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            toneLabel: { type: Type.STRING },
            synthDescription: { type: Type.STRING },
            synthEngine: { type: Type.STRING },
            waveform: { type: Type.STRING },
            harmonicWeightsPct: {
              type: Type.ARRAY,
              items: { type: Type.INTEGER },
            },
            inharmonicity: { type: Type.INTEGER },
            pluckPositionPct: { type: Type.INTEGER },
            loopDampingPct: { type: Type.INTEGER },
            sustainMs: { type: Type.INTEGER },
            attackMs: { type: Type.INTEGER },
            subOctaveMix: { type: Type.INTEGER },
            shimmerOctaveMix: { type: Type.INTEGER },
            detuneCents: { type: Type.INTEGER },
            formantHz: { type: Type.INTEGER },
            formantQ10: { type: Type.INTEGER },
            formantGainDb: { type: Type.INTEGER },
            saturationCharacter: { type: Type.STRING },
            tremoloRate10: { type: Type.INTEGER },
            tremoloDepth: { type: Type.INTEGER },
            ampModel: { type: Type.STRING },
            cabinet: { type: Type.STRING },
            gain: { type: Type.INTEGER },
            drive: { type: Type.INTEGER },
            brightness: { type: Type.INTEGER },
            bodyResonance: { type: Type.INTEGER },
            pickAttack: { type: Type.INTEGER },
            bass: { type: Type.INTEGER },
            mid: { type: Type.INTEGER },
            treble: { type: Type.INTEGER },
            reverbMix: { type: Type.INTEGER },
            delayMix: { type: Type.INTEGER },
            delayTimeMs: { type: Type.INTEGER },
            chorusMix: { type: Type.INTEGER },
            compression: { type: Type.INTEGER },
            aiRealism: { type: Type.INTEGER },
            notes: { type: Type.STRING },
          },
          required: [
            'toneLabel',
            'synthDescription',
            'synthEngine',
            'waveform',
            'harmonicWeightsPct',
            'inharmonicity',
            'sustainMs',
            'attackMs',
            'subOctaveMix',
            'shimmerOctaveMix',
            'formantHz',
            'saturationCharacter',
            'ampModel',
            'cabinet',
            'gain',
            'drive',
            'brightness',
            'reverbMix',
            'delayMix',
            'delayTimeMs',
            'chorusMix',
            'compression',
          ],
        },
      })) as Record<string, unknown>;

      const rawPct = Array.isArray(parsed.harmonicWeightsPct) ? parsed.harmonicWeightsPct : [];
      const harmonicWeights = Array.from({ length: 12 }, (_, idx) => {
        const p = Number(rawPct[idx]);
        if (Number.isFinite(p)) return Math.max(0, Math.min(1.5, p / 100));
        return Number((0.75 / (idx + 1)).toFixed(3));
      });

      res.json({
        mode: 'create_new',
        toneLabel: parsed.toneLabel,
        ampModel: parsed.ampModel,
        cabinet: parsed.cabinet,
        gain: parsed.gain ?? 62,
        drive: parsed.drive ?? 24,
        brightness: parsed.brightness ?? 60,
        bodyResonance: parsed.bodyResonance ?? 62,
        pickAttack: parsed.pickAttack ?? 60,
        bass: parsed.bass ?? 56,
        mid: parsed.mid ?? 52,
        treble: parsed.treble ?? 58,
        reverbMix: parsed.reverbMix ?? 35,
        delayMix: parsed.delayMix ?? 20,
        delayTimeMs: parsed.delayTimeMs ?? 360,
        chorusMix: parsed.chorusMix ?? 25,
        compression: parsed.compression ?? 42,
        aiRealism: parsed.aiRealism ?? 88,
        notes: parsed.notes ?? parsed.synthDescription,
        customSynth: {
          description: parsed.synthDescription ?? parsed.notes ?? prompt,
          synthEngine: parsed.synthEngine,
          waveform: parsed.waveform,
          harmonicWeights,
          inharmonicity: parsed.inharmonicity ?? 20,
          pluckPosition: Math.max(0.05, Math.min(0.48, (Number(parsed.pluckPositionPct) || 18) / 100)),
          loopDamping: Math.max(0.08, Math.min(0.65, (Number(parsed.loopDampingPct) || 34) / 100)),
          sustainSec: Math.max(0.4, Math.min(4.2, (Number(parsed.sustainMs) || 2100) / 1000)),
          attackMs: parsed.attackMs ?? 18,
          subOctaveMix: parsed.subOctaveMix ?? 20,
          shimmerOctaveMix: parsed.shimmerOctaveMix ?? 18,
          detuneCents: parsed.detuneCents ?? 12,
          formantHz: parsed.formantHz ?? 640,
          formantQ: Math.max(0.6, Math.min(9.0, (Number(parsed.formantQ10) || 22) / 10)),
          formantGainDb: parsed.formantGainDb ?? 4,
          saturationCharacter: parsed.saturationCharacter ?? 'warm_tube',
          tremoloRateHz: Math.max(0, Math.min(10, (Number(parsed.tremoloRate10) || 0) / 10)),
          tremoloDepth: parsed.tremoloDepth ?? 0,
        },
      });
    } catch (err) {
      console.error('Error en /api/ai/tone:', err);
      const formatted = formatAiError(err, 'No se pudo diseñar el sonido con IA en este momento.');
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 3. AI Acoustic Realism / Humanize Track
  app.post('/api/ai/humanize', async (req: Request, res: Response) => {
    try {
      const { instrument = 'acoustic_steel', style = 'expresivo natural', measures = [] } = req.body ?? {};
      const ai = getAiClient();

      const parsed = await generateStructuredJson(ai, {
        preferFastPrimary: true,
        contents: `Analiza estos compases de ${instrument} y aplica dinámicas humanas reales (velocities entre 55 y 120, acentos en tiempos fuertes, slides/vibratos/hammer-ons musicales sin cambiar las notas base). Estilo: ${style}. Compases: ${JSON.stringify(measures).slice(0, 12000)}`,
        systemInstruction: `Eres un guitarrista de sesión. Devuelve un array "measurePatches" con el índice de compás y beat y las mejoras de velocity/articulación para lograr máxima expresividad humana realista.`,
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            summary: { type: Type.STRING },
            measurePatches: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  measureIndex: { type: Type.INTEGER },
                  beatIndex: { type: Type.INTEGER },
                  velocity: { type: Type.INTEGER },
                  vibrato: { type: Type.BOOLEAN },
                  accent: { type: Type.BOOLEAN },
                  letRing: { type: Type.BOOLEAN },
                  palmMute: { type: Type.BOOLEAN },
                },
                required: ['measureIndex', 'beatIndex', 'velocity'],
              },
            },
          },
          required: ['summary', 'measurePatches'],
        },
      });

      res.json(parsed);
    } catch (err) {
      console.error('Error en /api/ai/humanize:', err);
      const formatted = formatAiError(err, 'No se pudo humanizar la pista con IA en este momento.');
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 4. Download clean, secret-free ZIP archive of the project ready for GitHub + APK workflow
  app.get('/api/export-github-zip', async (_req: Request, res: Response) => {
    try {
      const ignoredDirs = new Set([
        'node_modules',
        'dist',
        'dev-dist',
        'build',
        'coverage',
        '.git',
        '.vite',
        'android',
        'ios',
        '.gradle',
      ]);
      const ignoredFileExts = ['.apk', '.aab', '.keystore', '.jks', '.log', '.tsbuildinfo'];
      const entries: Array<{ name: string; data: Buffer }> = [];

      const walkDir = async (dirPath: string, relPrefix: string): Promise<void> => {
        const items = await fs.readdir(dirPath, { withFileTypes: true });
        for (const item of items) {
          const name = item.name;
          if (item.isDirectory()) {
            if (ignoredDirs.has(name)) continue;
            await walkDir(path.join(dirPath, name), relPrefix ? `${relPrefix}/${name}` : name);
          } else if (item.isFile()) {
            if (name === '.DS_Store' || name === 'local.properties') continue;
            if (name.startsWith('.env') && name !== '.env.example') continue;
            if (ignoredFileExts.some((ext) => name.endsWith(ext))) continue;
            const fullPath = path.join(dirPath, name);
            const data = await fs.readFile(fullPath);
            entries.push({
              name: relPrefix ? `${relPrefix}/${name}` : name,
              data,
            });
          }
        }
      };

      await walkDir(__dirname, '');

      const crcTable = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) {
          c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        crcTable[n] = c >>> 0;
      }
      const crc32 = (buf: Buffer): number => {
        let c = 0xffffffff;
        for (let i = 0; i < buf.length; i++) {
          c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
        }
        return (c ^ 0xffffffff) >>> 0;
      };

      const localParts: Buffer[] = [];
      const centralParts: Buffer[] = [];
      let offset = 0;

      for (const entry of entries) {
        const fileNameBuf = Buffer.from(entry.name, 'utf8');
        const compressed = zlib.deflateRawSync(entry.data);
        const crc = crc32(entry.data);

        const localHeader = Buffer.alloc(30);
        localHeader.writeUInt32LE(0x04034b50, 0);
        localHeader.writeUInt16LE(20, 4);
        localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
        localHeader.writeUInt16LE(8, 8); // Deflate
        localHeader.writeUInt16LE(0, 10);
        localHeader.writeUInt16LE(0, 12);
        localHeader.writeUInt32LE(crc, 14);
        localHeader.writeUInt32LE(compressed.length, 18);
        localHeader.writeUInt32LE(entry.data.length, 22);
        localHeader.writeUInt16LE(fileNameBuf.length, 26);
        localHeader.writeUInt16LE(0, 28);

        localParts.push(localHeader, fileNameBuf, compressed);

        const centralHeader = Buffer.alloc(46);
        centralHeader.writeUInt32LE(0x02014b50, 0);
        centralHeader.writeUInt16LE(20, 4);
        centralHeader.writeUInt16LE(20, 6);
        centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
        centralHeader.writeUInt16LE(8, 10); // Deflate
        centralHeader.writeUInt16LE(0, 12);
        centralHeader.writeUInt16LE(0, 14);
        centralHeader.writeUInt32LE(crc, 16);
        centralHeader.writeUInt32LE(compressed.length, 20);
        centralHeader.writeUInt32LE(entry.data.length, 24);
        centralHeader.writeUInt16LE(fileNameBuf.length, 28);
        centralHeader.writeUInt16LE(0, 30);
        centralHeader.writeUInt16LE(0, 32);
        centralHeader.writeUInt16LE(0, 34);
        centralHeader.writeUInt16LE(0, 36);
        centralHeader.writeUInt32LE(0, 38);
        centralHeader.writeUInt32LE(offset, 42);

        centralParts.push(centralHeader, fileNameBuf);
        offset += localHeader.length + fileNameBuf.length + compressed.length;
      }

      const centralDirBuf = Buffer.concat(centralParts);
      const endRecord = Buffer.alloc(22);
      endRecord.writeUInt32LE(0x06054b50, 0);
      endRecord.writeUInt16LE(0, 4);
      endRecord.writeUInt16LE(0, 6);
      endRecord.writeUInt16LE(entries.length, 8);
      endRecord.writeUInt16LE(entries.length, 10);
      endRecord.writeUInt32LE(centralDirBuf.length, 12);
      endRecord.writeUInt32LE(offset, 16);
      endRecord.writeUInt16LE(0, 20);

      const zipBuffer = Buffer.concat([...localParts, centralDirBuf, endRecord]);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="riffstudio-github.zip"');
      res.setHeader('Content-Length', String(zipBuffer.length));
      res.send(zipBuffer);
    } catch (err) {
      console.error('Error en /api/export-github-zip:', err);
      res.status(500).json({ error: 'No se pudo generar el ZIP del proyecto.' });
    }
  });

  // Always return JSON for unknown /api routes or Express body/runtime errors instead of falling through to SPA HTML
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Ruta API no encontrada.' });
  });

  app.use((err: unknown, req: Request, res: Response, next: express.NextFunction) => {
    if (req.path.startsWith('/api') || res.headersSent) {
      if (res.headersSent) {
        return next(err);
      }
      const msg = err instanceof Error ? err.message : 'Error interno procesando la petición.';
      const status = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : 500;
      return res.status(status).json({ error: msg });
    }
    return next(err);
  });

  if (!IS_PROD) {
    if (process.env.DISABLE_HMR === 'true') {
      app.get('/manifest.webmanifest', (_req: Request, res: Response) => {
        res.type('application/manifest+json').json({
          id: '/',
          name: 'RiffStudio',
          short_name: 'RiffStudio',
          description:
            'Estudio profesional de tablaturas tipo Guitar Pro con síntesis de alta fidelidad, pistas IA y modo offline.',
          theme_color: '#0B0E14',
          background_color: '#0B0E14',
          display: 'fullscreen',
          orientation: 'any',
          categories: ['music', 'utilities'],
          start_url: '/',
          scope: '/',
          file_handlers: [
            {
              action: '/',
              accept: {
                'application/octet-stream': ['.gp', '.gp3', '.gp4', '.gp5', '.gpx'],
                'application/vnd.recordare.musicxml+xml': ['.musicxml', '.xml'],
                'audio/midi': ['.mid', '.midi'],
                'application/json': ['.json'],
              },
            },
          ],
          icons: [
            { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
            { src: '/pwa-maskable-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        });
      });
      app.get('/sw.js', (_req: Request, res: Response) => {
        res.type('application/javascript').send(`
self.addEventListener('install', () => { self.skipWaiting(); });
self.addEventListener('activate', (event) => { event.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', () => {});
`);
      });
    }
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`RiffStudio server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
