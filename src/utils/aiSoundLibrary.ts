import { SavedAiSoundPreset } from '../types/music';

const AI_SOUND_LIBRARY_KEY = 'luthier_pro_ai_sounds_v1';

export function loadSavedAiSounds(): SavedAiSoundPreset[] {
  try {
    const raw = localStorage.getItem(AI_SOUND_LIBRARY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is SavedAiSoundPreset =>
        Boolean(item && typeof item.id === 'string' && typeof item.name === 'string' && item.tone)
    );
  } catch {
    return [];
  }
}

export function persistSavedAiSounds(list: SavedAiSoundPreset[]): void {
  try {
    localStorage.setItem(AI_SOUND_LIBRARY_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage quota errors
  }
}
