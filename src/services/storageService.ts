import { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { TabProject } from '../types/music';
import { DEFAULT_TONES, createDemoProjects } from '../data/presets';

const LOCAL_STORAGE_KEY = 'luthier_pro_projects_v1';

function sanitizeLoadedProjects(list: TabProject[]): TabProject[] {
  return list.map((proj) => ({
    ...proj,
    bpm: Number.isFinite(Number(proj.bpm)) ? Math.max(30, Math.min(300, Number(proj.bpm))) : 110,
    timeSignature: proj.timeSignature || { numerator: 4, denominator: 4 },
    tracks: (Array.isArray(proj.tracks) ? proj.tracks : []).map((trk) => {
      const baseTone = DEFAULT_TONES[trk.instrument] || DEFAULT_TONES.electric_clean;
      return {
        ...trk,
        capo: Number.isFinite(Number(trk.capo)) ? Number(trk.capo) : 0,
        volume: Number.isFinite(Number(trk.volume)) ? Number(trk.volume) : 82,
        pan: Number.isFinite(Number(trk.pan)) ? Number(trk.pan) : 0,
        muted: Boolean(trk.muted),
        solo: Boolean(trk.solo),
        tone: {
          ...baseTone,
          ...(trk.tone || {}),
        },
      };
    }),
  }));
}

function sanitizeId(id: string): string {
  const clean = id.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 120);
  return clean || `proj_${Date.now().toString(36)}`;
}

// Strip undefined properties deeply so Firestore native Maps/Lists reject zero invalid fields
function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefined(v);
      }
    }
    return out as T;
  }
  return value;
}

export function loadLocalProjects(): TabProject[] {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) {
      const demos = createDemoProjects('local');
      saveLocalProjects(demos);
      return demos;
    }
    const parsed = JSON.parse(raw) as TabProject[];
    if (!Array.isArray(parsed) || parsed.length === 0) {
      const demos = createDemoProjects('local');
      saveLocalProjects(demos);
      return demos;
    }
    return sanitizeLoadedProjects(parsed);
  } catch {
    return createDemoProjects('local');
  }
}

export function saveLocalProjects(projects: TabProject[]): void {
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(projects));
  } catch (err) {
    console.warn('No se pudo guardar en almacenamiento local:', err);
  }
}

export async function ensureUserProfile(user: User): Promise<void> {
  const userId = sanitizeId(user.uid);
  const path = `users/${userId}`;
  const ref = doc(db, 'users', userId);
  try {
    const snap = await getDoc(ref);
    const displayName = (user.displayName || user.email?.split('@')[0] || 'Músico').slice(0, 100);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: userId,
        displayName,
        preferredNotation: 'tab_and_standard',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        displayName,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export function subscribeUserCloudProjects(
  user: User,
  onProjects: (projects: TabProject[]) => void,
  onError: (err: Error) => void
): () => void {
  const userId = sanitizeId(user.uid);
  const path = `users/${userId}/projects`;
  const q = query(collection(db, 'users', userId, 'projects'), where('ownerId', '==', userId));

  return onSnapshot(
    q,
    { includeMetadataChanges: true },
    (snapshot) => {
      const list: TabProject[] = snapshot.docs.map((d) => {
        const data = d.data();
        const isPending = d.metadata.hasPendingWrites;
        const updatedMs =
          data.updatedAt && typeof data.updatedAt.toMillis === 'function'
            ? data.updatedAt.toMillis()
            : Date.now();
        return {
          id: String(data.id ?? d.id),
          ownerId: String(data.ownerId ?? userId),
          title: String(data.title ?? 'Sin título'),
          artist: String(data.artist ?? ''),
          bpm: Number(data.bpm ?? 120),
          keySignature: String(data.keySignature ?? 'Em'),
          timeSignature: data.timeSignature ?? { numerator: 4, denominator: 4 },
          tracks: Array.isArray(data.tracks) ? data.tracks : [],
          updatedAtMs: updatedMs,
          syncStatus: isPending ? 'pending' : 'synced',
        };
      });
      list.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
      onProjects(list);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}

export async function saveCloudProject(user: User, project: TabProject): Promise<void> {
  const userId = sanitizeId(user.uid);
  const projectId = sanitizeId(project.id);
  const path = `users/${userId}/projects/${projectId}`;
  const ref = doc(db, 'users', userId, 'projects', projectId);

  const safeTitle = (project.title || 'Proyecto sin título').trim().slice(0, 120) || 'Proyecto sin título';
  const safeArtist = (project.artist || '').trim().slice(0, 100);
  const safeBpm = Math.min(300, Math.max(30, Number(project.bpm) || 120));
  const safeKey = (project.keySignature || 'Em').trim().slice(0, 24) || 'Em';
  const safeTimeSig = {
    numerator: Math.min(16, Math.max(1, Math.round(project.timeSignature?.numerator ?? 4))),
    denominator: ([2, 4, 8, 16].includes(project.timeSignature?.denominator)
      ? project.timeSignature.denominator
      : 4) as 2 | 4 | 8 | 16,
  };
  const safeTracks = stripUndefined(project.tracks.slice(0, 12));

  try {
    const existingSnap = await getDoc(ref);
    if (!existingSnap.exists()) {
      await setDoc(ref, {
        id: projectId,
        ownerId: userId,
        title: safeTitle,
        artist: safeArtist,
        bpm: safeBpm,
        keySignature: safeKey,
        timeSignature: safeTimeSig,
        tracks: safeTracks,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        title: safeTitle,
        artist: safeArtist,
        bpm: safeBpm,
        keySignature: safeKey,
        timeSignature: safeTimeSig,
        tracks: safeTracks,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteCloudProject(user: User, projectId: string): Promise<void> {
  const userId = sanitizeId(user.uid);
  const safeProjId = sanitizeId(projectId);
  const path = `users/${userId}/projects/${safeProjId}`;
  try {
    await deleteDoc(doc(db, 'users', userId, 'projects', safeProjId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
