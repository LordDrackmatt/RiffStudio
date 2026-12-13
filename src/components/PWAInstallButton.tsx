import React, { useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Monitor,
  Package,
  Smartphone,
  WifiOff,
  X,
} from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, isEmbedded, swReady, install } = usePWAInstall();
  const isOnline = useOnlineStatus();
  const [showGuide, setShowGuide] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const currentUrl = typeof window !== 'undefined' ? window.location.href : '/';
  const originUrl = typeof window !== 'undefined' ? window.location.origin : '';
  const pwabuilderUrl = `https://www.pwabuilder.com/reportcard?site=${encodeURIComponent(originUrl || currentUrl)}`;

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(currentUrl);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2200);
    } catch {
      // Ignore clipboard failures in restricted contexts
    }
  };

  const handleClick = async () => {
    if (isInstallable) {
      const ok = await install();
      if (ok) return;
    }
    setShowGuide(true);
  };

  const offlineBadge = !isOnline ? (
    <div className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 shadow-lg">
      <WifiOff className="w-3.5 h-3.5" />
      <span>Modo sin conexión · Datos locales activos</span>
    </div>
  ) : null;

  const apkSection = (
    <div className="space-y-3">
      <div className="p-3.5 rounded-xl bg-[#0B0E14] border border-slate-800 space-y-2.5">
        <div className="flex items-center gap-2 text-xs font-semibold text-white">
          <Package className="w-4 h-4 text-amber-400 shrink-0" />
          <span>Opción B: Generar .APK con GitHub (recomendado)</span>
        </div>
        <ol className="text-xs text-slate-300 space-y-1.5 list-decimal list-inside leading-relaxed">
          <li>Pulsa abajo para descargar el proyecto listo en <strong>.ZIP</strong>.</li>
          <li>Sube la carpeta descomprimida a un repositorio en <strong>GitHub</strong> (incluyendo <code>.github</code>).</li>
          <li>En GitHub abre <strong>Actions → Build Android APK</strong> y descarga tu <strong>RiffStudio.apk</strong> en <strong>Artifacts</strong>.</li>
        </ol>
        <a
          href="/api/export-github-zip"
          download="riffstudio-github.zip"
          className="w-full py-2.5 px-3 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs transition-colors flex items-center justify-center gap-2"
        >
          <Download className="w-3.5 h-3.5 shrink-0" />
          <span>Descargar proyecto para GitHub (.ZIP)</span>
        </a>
      </div>

      <div className="p-3.5 rounded-xl bg-[#0B0E14] border border-slate-800 space-y-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
          <ExternalLink className="w-4 h-4 text-slate-400 shrink-0" />
          <span>Opción C: Crear .APK online (PWABuilder)</span>
        </div>
        <div className="flex flex-col sm:flex-row gap-2">
          <a
            href={pwabuilderUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex-1 py-2 px-3 rounded-lg border border-slate-700 hover:border-amber-500/50 bg-[#131722] text-slate-200 font-medium text-xs transition-colors flex items-center justify-center gap-2"
          >
            <ExternalLink className="w-3.5 h-3.5 shrink-0 text-amber-400" />
            <span>Abrir PWABuilder</span>
          </a>
          <button
            type="button"
            onClick={() => void handleCopyUrl()}
            className="py-2 px-3 rounded-lg border border-slate-700 hover:border-amber-500/50 bg-[#131722] text-slate-200 font-medium text-xs transition-colors flex items-center justify-center gap-2"
          >
            {copiedUrl ? <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" /> : <Copy className="w-3.5 h-3.5 text-amber-400 shrink-0" />}
            <span>{copiedUrl ? 'Enlace copiado' : 'Copiar enlace'}</span>
          </button>
        </div>
      </div>
    </div>
  );

  if (isInstalled || !isEmbedded) {
    return offlineBadge;
  }

  return (
    <>
      {offlineBadge}
      <button
        type="button"
        onClick={() => void handleClick()}
        className={
          isInstallable
            ? 'flex items-center gap-1 sm:gap-1.5 px-2 sm:px-3 py-1.5 sm:py-2 min-h-[36px] sm:min-h-[40px] rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-[11px] sm:text-xs font-bold shadow-sm transition-colors whitespace-nowrap shrink-0'
            : 'flex items-center gap-1 sm:gap-1.5 px-2 sm:px-3 py-1.5 sm:py-2 min-h-[36px] sm:min-h-[40px] rounded-lg border border-amber-500/45 bg-amber-500/10 hover:bg-amber-500/20 text-amber-200 text-[11px] sm:text-xs font-semibold transition-colors whitespace-nowrap shrink-0'
        }
        title="Instalar RiffStudio en tu móvil o PC, o descargar archivo .APK"
      >
        {isIOS ? (
          <Smartphone className={`w-3.5 h-3.5 ${isInstallable ? 'text-slate-950' : 'text-amber-400'}`} />
        ) : (
          <Download className={`w-3.5 h-3.5 ${isInstallable ? 'text-slate-950' : 'text-amber-400'}`} />
        )}
        <span>{isInstallable ? 'Instalar' : 'Instalar'}</span>
      </button>

      {showGuide && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
          <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-2xl bg-[#131722] border border-slate-800 p-5 sm:p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-lg bg-amber-500/15 text-amber-400">
                  <Monitor className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-white">Instalar RiffStudio en tu dispositivo</h3>
                  <p className="text-[11px] text-slate-400">
                    Elige la opción más fácil para tu móvil o PC · {swReady ? 'Lista para instalar' : 'Soporte móvil activo'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="p-2 text-slate-400 hover:text-white rounded-lg"
                aria-label="Cerrar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isInstallable && (
              <button
                type="button"
                onClick={() => void install()}
                className="w-full py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs transition-colors flex items-center justify-center gap-2 shadow-lg"
              >
                <Download className="w-4 h-4" />
                Instalar ahora en este dispositivo
              </button>
            )}

            {isEmbedded && (
              <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 space-y-2.5">
                <p className="text-xs text-amber-200 leading-relaxed">
                  <strong>Paso previo:</strong> Estás dentro de la vista previa. Para instalar la app en tu móvil o PC, ábrela primero directamente en Chrome o Safari:
                </p>
                <a
                  href={currentUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Abrir en Chrome / Safari para instalar
                </a>
              </div>
            )}

            <div className="p-3.5 rounded-xl bg-[#0B0E14] border border-slate-800 space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <Smartphone className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>Opción A: Instalar directo en 2 toques (la más rápida)</span>
              </div>
              {isIOS ? (
                <ol className="text-xs text-slate-300 space-y-1.5 list-decimal list-inside leading-relaxed">
                  <li>En <strong>Safari</strong>, pulsa el botón <strong>Compartir</strong> (abajo en el centro).</li>
                  <li>Pulsa <strong>Añadir a pantalla de inicio</strong>.</li>
                  <li>Ya tendrás el icono en tu móvil y funcionará sin conexión.</li>
                </ol>
              ) : (
                <ol className="text-xs text-slate-300 space-y-1.5 list-decimal list-inside leading-relaxed">
                  <li>
                    <strong>En móvil Android (Chrome):</strong> pulsa los <strong>3 puntos ⋮</strong> arriba a la derecha → <strong>Instalar aplicación</strong>. Android la instala igual que una app normal.
                  </li>
                  <li>
                    <strong>En ordenador (Chrome / Edge):</strong> pulsa el icono de instalar en la barra de arriba o <strong>Menú ⋮ → Instalar RiffStudio</strong>.
                  </li>
                </ol>
              )}
            </div>

            {apkSection}

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="w-full py-2.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-slate-200 font-medium text-xs transition-colors"
            >
              Cerrar
            </button>
          </div>
        </div>
      )}
    </>
  );
};
