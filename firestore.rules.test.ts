/**
 * Security Rules Verification Suite (Payload-First TDD)
 * Documents the 12 adversarial "Dirty Dozen" assertions against firestore.rules.
 * Run with Firebase Emulator Suite when available.
 */
export interface DirtyDozenCase {
  id: number;
  name: string;
  path: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  expected: 'PERMISSION_DENIED';
  rationale: string;
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Unauthenticated Read',
    path: '/users/alice/projects/proj_1',
    operation: 'get',
    expected: 'PERMISSION_DENIED',
    rationale: 'request.auth == null must fail isSignedIn().',
  },
  {
    id: 2,
    name: 'Unverified Email Create',
    path: '/users/alice/projects/proj_1',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    rationale: 'email_verified == false must fail isVerifiedUser().',
  },
  {
    id: 3,
    name: 'Cross-Tenant Read',
    path: '/users/alice/projects/proj_1',
    operation: 'get',
    expected: 'PERMISSION_DENIED',
    rationale: 'bob reading alice path must fail isOwner(userId).',
  },
  {
    id: 4,
    name: 'Cross-Tenant Create',
    path: '/users/alice/projects/proj_1',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    rationale: 'bob writing to alice collection must fail isOwner(userId).',
  },
  {
    id: 5,
    name: 'OwnerId Spoofing',
    path: '/users/alice/projects/proj_1',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    rationale: 'ownerId != request.auth.uid fails isValidTabProject().',
  },
  {
    id: 6,
    name: 'Shadow Field Injection',
    path: '/users/alice/projects/proj_1',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    rationale: 'Extra key like isAdmin fails keys().hasOnly().',
  },
  {
    id: 7,
    name: 'ID Poisoning',
    path: '/users/alice/projects/bad$id!',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    rationale: 'Invalid characters fail isValidId(projectId).',
  },
  {
    id: 8,
    name: 'Document ID Mismatch',
    path: '/users/alice/projects/proj_1',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    rationale: 'payload.id != projectId fails isValidTabProject().',
  },
  {
    id: 9,
    name: 'Client Timestamp Forgery',
    path: '/users/alice/projects/proj_1',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    rationale: 'createdAt != request.time fails temporal integrity gate.',
  },
  {
    id: 10,
    name: 'Immutable Field Mutation',
    path: '/users/alice/projects/proj_1',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
    rationale: 'Mutating ownerId or createdAt fails affectedKeys().hasOnly().',
  },
  {
    id: 11,
    name: 'Value Poisoning / BPM Exhaustion',
    path: '/users/alice/projects/proj_1',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
    rationale: 'bpm=9999 or tracks.size() > 12 fails isValidTabProject().',
  },
  {
    id: 12,
    name: 'Cross-Tenant List Scraping',
    path: '/users/alice/projects',
    operation: 'list',
    expected: 'PERMISSION_DENIED',
    rationale: 'bob listing alice projects fails isOwner(userId) && resource.data.ownerId == request.auth.uid.',
  },
];
