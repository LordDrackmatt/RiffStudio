# Security Specification & Payload-First TDD — Luthier Pro

## 1. Data Invariants
1. **User Isolation**: `/users/{userId}` and `/users/{userId}/projects/{projectId}` are strictly owned by `userId`. Only an authenticated, email-verified user whose `request.auth.uid == userId` may read, create, update, or delete their own documents.
2. **No Shadow Fields**: Both `UserProfile` and `TabProject` enforce exact `hasAll(...) && hasOnly(...)` on create and `affectedKeys().hasOnly(...)` on update.
3. **Path Variable & ID Integrity**: Every `{userId}` and `{projectId}` matches `^[a-zA-Z0-9_-]+$` (`<= 128` chars), and `incoming().id == projectId`, `incoming().ownerId == userId == request.auth.uid`.
4. **Immutable Ownership & Timestamps**: `uid`, `ownerId`, `id`, and `createdAt` cannot be modified after creation. `createdAt == request.time` on create; `updatedAt == request.time` on both create and update.
5. **Bounded Payloads (DoW Prevention)**: `title` (`1..120`), `artist` (`0..100`), `bpm` (`30..300`), `tracks` (`1..12` bounded list with element type guard `tracks[0] is map`).
6. **Master Gate on Subcollection**: Creating or updating `/users/{userId}/projects/{projectId}` verifies the user is the authenticated, email-verified owner of `{userId}` and enforces relational ownership (`ownerId == userId`).
7. **Secure List Queries**: `allow list` explicitly checks `request.auth.uid == userId && resource.data.ownerId == request.auth.uid` without calling `get()`/`exists()` inside `allow list`.

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Return PERMISSION_DENIED)
1. **Unauthenticated Read/Write**: `request.auth == null` reading `/users/alice/projects/p1`.
2. **Unverified Email Write**: `request.auth.token.email_verified == false` creating `/users/alice/projects/p1`.
3. **Cross-Tenant Read**: `bob` reading `/users/alice/projects/p1`.
4. **Cross-Tenant Create (Identity Spoofing)**: `bob` creating `/users/alice/projects/p1` with `ownerId: "bob"`.
5. **OwnerId Spoofing Inside Own Path**: `alice` creating `/users/alice/projects/p1` with `ownerId: "bob"`.
6. **Shadow Field Injection**: `alice` creating project with extra `"isAdmin": true` or `"role": "pro"`.
7. **ID Poisoning**: `alice` creating `/users/alice/projects/../../other` or `id` > 128 chars.
8. **Document ID Mismatch**: `alice` creating `/users/alice/projects/p1` with payload `id: "p2"`.
9. **Client Timestamp Forgery**: `alice` creating project with backdated `createdAt` (`!= request.time`).
10. **Immutable Field Mutation**: `alice` updating `ownerId` or `createdAt` on existing project.
11. **Value Poisoning / DoW Exhaustion**: `alice` setting `bpm: 999999`, `title: ""`, or `tracks` with 500 elements (`> 12`).
12. **Blanket List Scraping**: `bob` listing `/users/alice/projects` without owning `alice`.
