# RiffStudio

Estudio profesional de tablaturas tipo Guitar Pro con síntesis física Web Audio, pistas generadas por IA, exportación `.gp5` / `.pdf` / MIDI / MusicXML / WAV, sincronización en la nube con Firebase y soporte offline.

## Cómo generar el instalador `.apk` automáticamente en GitHub

Este repositorio ya incluye un flujo de **GitHub Actions** (`.github/workflows/build-apk.yml`) que compila automáticamente el archivo **`.apk`** para Android sin tener que instalar Android Studio en tu ordenador.

1. Sube todos los archivos de este proyecto a un repositorio en tu cuenta de **GitHub** (rama `main` o `master`).
2. En GitHub, entra en tu repositorio y haz clic en la pestaña **Actions**.
3. Selecciona el flujo **Build Android APK** (si no arrancó solo al subir los archivos, pulsa **Run workflow**).
4. Cuando termine (icono verde ✔, tarda unos 2–3 minutos), baja hasta la sección **Artifacts** y haz clic en **RiffStudio-APK** para descargar el `.zip`.
5. Descomprime el `.zip`, pasa **`RiffStudio.apk`** a tu móvil Android y ábrelo para instalarlo.

> **Nota sobre las funciones IA dentro del APK:** El editor completo, lectura/guardado `.gp5`, exportación `.pdf`, sonido y modo offline funcionan 100% dentro del APK. Si quieres usar también la generación de pistas por IA desde el APK, despliega el servidor (`npm start` con `GEMINI_API_KEY`) y define la variable `VITE_API_BASE_URL` en **Settings → Secrets and variables → Actions → Variables** de tu repositorio de GitHub antes de ejecutar el workflow.

## Ejecución local

```bash
cp .env.example .env
# Añade tu GEMINI_API_KEY en .env
npm install
npm run dev
```

La aplicación quedará disponible en `http://localhost:3000`.
