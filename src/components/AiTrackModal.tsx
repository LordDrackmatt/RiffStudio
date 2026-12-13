import React, { useEffect, useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import { INSTRUMENT_LABELS } from '../data/presets';
import { InstrumentType } from '../types/music';

export interface AiTrackProgress {
  done: number;
  total: number;
  from: number;
  to: number;
}

interface AiTrackModalProps {
  isOpen: boolean;
  defaultMeasureCount: number;
  existingTrackCount?: number;
  keySignature: string;
  bpm: number;
  onClose: () => void;
  onGenerate: (params: {
    instrument: InstrumentType;
    instrumentSpec: string;
    musicalStyle: string;
    measureCount: number;
    prompt: string;
    onProgress?: (progress: AiTrackProgress) => void;
  }) => Promise<void>;
}

const STYLE_PRESETS = [
  'Metal Progresivo',
  'Thrash / Heavy Metal',
  'Djent / Polirrítmico',
  'Rock Clásico',
  'Hard Rock',
  'Funk / Groove',
  'Jazz Fusión',
  'Balada / Ambiental',
];

function getInstrumentSpecPresets(instrument: InstrumentType): string[] {
  if (instrument === 'drums') {
    return [
      'Batería con doble bombo',
      'Bombo simple + groove',
      'Caja con ghost notes',
      'Ride, china y fills de toms',
    ];
  }
  if (instrument === 'bass_finger' || instrument === 'bass_slap') {
    return [
      'Bajo 5 cuerdas (B-E-A-D-G)',
      'Bajo 4 cuerdas con púa',
      'Bajo Drop D',
      'Groove con octavas y slap',
    ];
  }
  if (instrument === 'acoustic_steel' || instrument === 'acoustic_nylon') {
    return [
      'Arpegios abiertos fingerstyle',
      'Rasgueo acústico rítmico',
      'Guitarra 12 cuerdas brillante',
      'Melodía española / clásica',
    ];
  }
  return [
    'Guitarra 6 cuerdas Estándar E',
    'Guitarra en Drop D',
    'Guitarra 7 cuerdas (Drop A)',
    'Riffs palm-mute y acentos',
  ];
}

const SUGGESTIONS: {
  label: string;
  instrument: InstrumentType;
  instrumentSpec: string;
  musicalStyle: string;
  prompt: string;
}[] = [
  {
    label: 'Batería Metal Progresivo (Doble Bombo)',
    instrument: 'drums',
    instrumentSpec: 'Batería con doble bombo, caja cortante, china y toms',
    musicalStyle: 'Metal Progresivo',
    prompt:
      'Patrones de batería en metal progresivo con doble bombo en semicorcheas sincronizado con los riffs, contratiempos, fills técnicos y acentos de crash/china.',
  },
  {
    label: 'Solo melódico expresivo',
    instrument: 'electric_crunch',
    instrumentSpec: 'Guitarra solista 6 cuerdas',
    musicalStyle: 'Rock Melódico / Prog',
    prompt:
      'Solo melódico cantabile adaptado a los acordes y secciones de la canción, con bends, slides y vibrato expresivo.',
  },
  {
    label: 'Línea de bajo groove',
    instrument: 'bass_finger',
    instrumentSpec: 'Bajo 4 cuerdas con dedos',
    musicalStyle: 'Rock / Funk Groove',
    prompt:
      'Línea de bajo melódica y sólida que siga las raíces armónicas de cada compás y se acople al ritmo y batería.',
  },
  {
    label: 'Arpegio limpio ambiental',
    instrument: 'electric_clean',
    instrumentSpec: 'Guitarra eléctrica limpia con chorus/reverb',
    musicalStyle: 'Ambient / Post-Rock',
    prompt:
      'Arpegios abiertos siguiendo los acordes de las pistas existentes con letRing para dar profundidad armónica.',
  },
];

export const AiTrackModal: React.FC<AiTrackModalProps> = ({
  isOpen,
  defaultMeasureCount,
  existingTrackCount = 0,
  keySignature,
  bpm,
  onClose,
  onGenerate,
}) => {
  const safeDefault = Math.max(1, defaultMeasureCount || 4);
  const [instrument, setInstrument] = useState<InstrumentType>('electric_clean');
  const [instrumentSpec, setInstrumentSpec] = useState<string>('');
  const [musicalStyle, setMusicalStyle] = useState<string>('');
  const [measureDraft, setMeasureDraft] = useState<string>(String(safeDefault));
  const [prompt, setPrompt] = useState(
    'Acompañamiento armónico y melódico adaptado a los acordes, ritmo y estructura de las demás pistas'
  );
  const [isLoading, setIsLoading] = useState(false);
  const [progress, setProgress] = useState<AiTrackProgress | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setMeasureDraft(String(Math.max(1, defaultMeasureCount || 4)));
      setErrorMsg(null);
      setProgress(null);
    }
  }, [isOpen, defaultMeasureCount]);

  if (!isOpen) return null;

  const parsedMeasures = Math.max(1, parseInt(measureDraft, 10) || safeDefault);
  const specPresets = getInstrumentSpecPresets(instrument);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if ((!prompt.trim() && !musicalStyle.trim() && !instrumentSpec.trim()) || isLoading) return;
    setIsLoading(true);
    setErrorMsg(null);
    setProgress({ done: 0, total: parsedMeasures, from: 1, to: Math.min(parsedMeasures, 4) });
    try {
      await onGenerate({
        instrument,
        instrumentSpec: instrumentSpec.trim(),
        musicalStyle: musicalStyle.trim(),
        measureCount: parsedMeasures,
        prompt: prompt.trim() || 'Adaptado al estilo y configuración indicados',
        onProgress: (p) => setProgress(p),
      });
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'No se pudo generar la pista con IA.');
    } finally {
      setIsLoading(false);
      setProgress(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-lg max-h-[90dvh] rounded-2xl bg-[#131722] border border-slate-800 shadow-2xl overflow-hidden flex flex-col">
        <div className="shrink-0 flex items-center justify-between px-5 sm:px-6 py-4 border-b border-slate-800">
          <div>
            <h2 className="text-base font-semibold text-white">Componer Nueva Pista con IA</h2>
            <p className="text-xs text-slate-400">
              {keySignature} · {bpm} BPM
              {existingTrackCount > 0
                ? ` · Analizando ${existingTrackCount} ${existingTrackCount === 1 ? 'pista' : 'pistas'} existentes`
                : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isLoading}
            className="p-2 min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-40"
            aria-label="Cerrar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 sm:p-6 space-y-4 overflow-y-auto">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">Instrumento base</label>
              <select
                value={instrument}
                onChange={(e) => setInstrument(e.target.value as InstrumentType)}
                disabled={isLoading}
                className="w-full bg-[#0B0E14] border border-slate-700 rounded-lg px-3 py-2.5 text-sm text-slate-100 min-h-[44px]"
              >
                {Object.entries(INSTRUMENT_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-xs font-medium text-slate-300">Compases (sin límite)</label>
                <button
                  type="button"
                  disabled={isLoading}
                  onClick={() => setMeasureDraft(String(safeDefault))}
                  className="text-[11px] font-medium text-amber-400 hover:text-amber-300"
                >
                  Toda la obra ({safeDefault})
                </button>
              </div>
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                disabled={isLoading}
                value={measureDraft}
                onChange={(e) => setMeasureDraft(e.target.value.replace(/[^0-9]/g, '').slice(0, 4))}
                onBlur={() => {
                  const val = parseInt(measureDraft, 10);
                  setMeasureDraft(String(Math.max(1, Number.isNaN(val) ? safeDefault : val)));
                }}
                className="w-full bg-[#0B0E14] border border-slate-700 focus:border-amber-500 rounded-lg px-3 py-2.5 text-sm font-mono text-slate-100 min-h-[44px] outline-none"
              />
            </div>
          </div>

          {/* Custom Instrument Config */}
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-300">
              ¿Cómo quieres el instrumento? (configuración, afinación o piezas)
            </label>
            <input
              type="text"
              disabled={isLoading}
              value={instrumentSpec}
              onChange={(e) => setInstrumentSpec(e.target.value.slice(0, 120))}
              placeholder={
                instrument === 'drums'
                  ? 'Ej: Batería con doble bombo, caja seca y platos china...'
                  : instrument.startsWith('bass')
                  ? 'Ej: Bajo de 5 cuerdas con púa, afinación Drop D...'
                  : 'Ej: Guitarra de 7 cuerdas Drop A, afinación Drop D, 12 cuerdas...'
              }
              className="w-full bg-[#0B0E14] border border-slate-700 focus:border-amber-500 rounded-lg px-3.5 py-2.5 text-sm text-slate-100 outline-none"
            />
            <div className="flex flex-wrap gap-1.5">
              {specPresets.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  disabled={isLoading}
                  onClick={() => setInstrumentSpec(preset)}
                  className={`px-2 py-1 rounded-md text-[11px] border transition-colors ${
                    instrumentSpec === preset
                      ? 'bg-amber-500/20 border-amber-500 text-amber-200'
                      : 'bg-[#0B0E14] border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>

          {/* Musical Style */}
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-300">
              Estilo musical de la pista
            </label>
            <input
              type="text"
              disabled={isLoading}
              value={musicalStyle}
              onChange={(e) => setMusicalStyle(e.target.value.slice(0, 100))}
              placeholder="Ej: Metal progresivo, Thrash metal, Jazz fusión, Rock clásico, Funk..."
              className="w-full bg-[#0B0E14] border border-slate-700 focus:border-sky-500 rounded-lg px-3.5 py-2.5 text-sm text-slate-100 outline-none"
            />
            <div className="flex flex-wrap gap-1.5">
              {STYLE_PRESETS.map((style) => (
                <button
                  key={style}
                  type="button"
                  disabled={isLoading}
                  onClick={() => setMusicalStyle(style)}
                  className={`px-2 py-1 rounded-md text-[11px] border transition-colors ${
                    musicalStyle === style
                      ? 'bg-sky-500/20 border-sky-500 text-sky-200'
                      : 'bg-[#0B0E14] border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {style}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-slate-500 mr-1">Extensión rápida:</span>
            {Array.from(new Set([8, 16, 32, 64, safeDefault])).sort((a, b) => a - b).map((cnt) => (
              <button
                key={cnt}
                type="button"
                disabled={isLoading}
                onClick={() => setMeasureDraft(String(cnt))}
                className={`px-2 py-1 rounded-md text-[11px] font-mono border transition-colors ${
                  parsedMeasures === cnt
                    ? 'bg-amber-500/20 border-amber-500 text-amber-300'
                    : 'bg-[#0B0E14] border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                {cnt === safeDefault ? `Obra (${cnt})` : `${cnt} comp.`}
              </button>
            ))}
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Indicaciones adicionales
            </label>
            <textarea
              rows={2}
              disabled={isLoading}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Describe acentos, ritmo, solos, pasajes o detalles específicos..."
              className="w-full bg-[#0B0E14] border border-slate-700 focus:border-amber-500 rounded-lg px-3.5 py-2.5 text-sm text-slate-100 outline-none resize-none"
            />
          </div>

          <div className="space-y-1.5">
            <span className="text-[11px] font-medium text-slate-400">Plantillas rápidas</span>
            <div className="flex flex-wrap gap-2">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s.label}
                  type="button"
                  disabled={isLoading}
                  onClick={() => {
                    setInstrument(s.instrument);
                    setInstrumentSpec(s.instrumentSpec);
                    setMusicalStyle(s.musicalStyle);
                    setPrompt(s.prompt);
                  }}
                  className="text-xs text-slate-300 hover:text-amber-300 border border-slate-800 hover:border-slate-600 rounded-lg px-2.5 py-1.5 transition-colors text-left"
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>

          {isLoading && progress && (
            <div className="space-y-1.5 rounded-lg bg-[#0B0E14] border border-slate-800 px-3 py-2.5">
              <div className="flex items-center justify-between text-[11px] text-amber-300 font-medium">
                <span>
                  Componiendo compases {progress.from}–{progress.to} de {progress.total}...
                </span>
                <span className="font-mono">
                  {Math.round((progress.done / Math.max(1, progress.total)) * 100)}%
                </span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-amber-500 transition-all duration-300"
                  style={{
                    width: `${Math.max(8, Math.round((progress.done / Math.max(1, progress.total)) * 100))}%`,
                  }}
                />
              </div>
            </div>
          )}

          {errorMsg && (
            <p className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
              {errorMsg}
            </p>
          )}

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              disabled={isLoading}
              onClick={onClose}
              className="px-4 py-2.5 min-h-[44px] rounded-lg border border-slate-700 text-xs font-medium text-slate-300 hover:text-white disabled:opacity-40"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isLoading}
              className="flex items-center gap-2 px-5 py-2.5 min-h-[44px] rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 text-xs font-semibold transition-colors whitespace-nowrap"
            >
              <Sparkles className="w-4 h-4" />
              {isLoading
                ? `Componiendo (${progress?.from ?? 1}–${progress?.to ?? parsedMeasures})...`
                : `Generar ${parsedMeasures} ${parsedMeasures === 1 ? 'compás' : 'compases'}`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
