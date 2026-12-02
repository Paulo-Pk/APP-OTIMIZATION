/**
 * Phase 0 & Phase 5 Security Verification Suite for firestore.rules
 * Verifies all "Dirty Dozen" adversarial payloads against the hardened rules invariants.
 */

export interface DirtyDozenScenario {
  id: number;
  name: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  auth: { uid: string; email_verified: boolean } | null;
  payload?: Record<string, unknown>;
  expectedResult: 'PERMISSION_DENIED';
  enforcingGate: string;
}

export const DIRTY_DOZEN_PAYLOADS: DirtyDozenScenario[] = [
  {
    id: 1,
    name: 'Unauthenticated Profile Read',
    operation: 'get',
    path: '/users/user_123',
    auth: null,
    expectedResult: 'PERMISSION_DENIED',
    enforcingGate: 'isOwner(userId) -> isSignedIn()',
  },
  {
    id: 2,
    name: 'Cross-User Profile PII Read',
    operation: 'get',
    path: '/users/victim_2',
    auth: { uid: 'attacker_1', email_verified: true },
    expectedResult: 'PERMISSION_DENIED',
    enforcingGate: 'isOwner(userId) -> request.auth.uid == userId',
  },
  {
    id: 3,
    name: 'Unverified Email Profile Creation',
    operation: 'create',
    path: '/users/user_1',
    auth: { uid: 'user_1', email_verified: false },
    payload: {
      uid: 'user_1',
      displayName: 'Spoofer',
      email: 'spoof@example.com',
      photoURL: '',
      usageFocus: 'competitive_gaming',
      favoriteGames: 'CS2',
      hardwareNotes: '',
      assistantCustomInstructions: '',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcingGate: 'isVerifiedUser() -> request.auth.token.email_verified == true',
  },
  {
    id: 4,
    name: 'UID Spoofing in Profile Payload',
    operation: 'create',
    path: '/users/user_1',
    auth: { uid: 'user_1', email_verified: true },
    payload: {
      uid: 'victim_2',
      displayName: 'User 1',
      email: 'user1@example.com',
      photoURL: '',
      usageFocus: 'competitive_gaming',
      favoriteGames: 'CS2',
      hardwareNotes: '',
      assistantCustomInstructions: '',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcingGate: 'isValidUserProfile -> data.uid == request.auth.uid',
  },
  {
    id: 5,
    name: 'Shadow/Ghost Field Injection on Profile Create',
    operation: 'create',
    path: '/users/user_1',
    auth: { uid: 'user_1', email_verified: true },
    payload: {
      uid: 'user_1',
      displayName: 'User 1',
      email: 'user1@example.com',
      photoURL: '',
      usageFocus: 'competitive_gaming',
      favoriteGames: 'CS2',
      hardwareNotes: '',
      assistantCustomInstructions: '',
      isAdmin: true,
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcingGate: 'isValidUserProfile -> data.keys().hasOnly(...)',
  },
  {
    id: 6,
    name: 'Shadow Field Injection on Profile Update',
    operation: 'update',
    path: '/users/user_1',
    auth: { uid: 'user_1', email_verified: true },
    payload: {
      role: 'superadmin',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcingGate: 'isValidUserProfile(incoming()) && affectedKeys().hasOnly(...)',
  },
  {
    id: 7,
    name: 'Immutable createdAt Mutation on Profile Update',
    operation: 'update',
    path: '/users/user_1',
    auth: { uid: 'user_1', email_verified: true },
    payload: {
      createdAt: '2020-01-01T00:00:00Z',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcingGate: 'incoming().createdAt == existing().createdAt',
  },
  {
    id: 8,
    name: 'Client-Spoofed updatedAt Timestamp',
    operation: 'update',
    path: '/users/user_1',
    auth: { uid: 'user_1', email_verified: true },
    payload: {
      updatedAt: '2099-01-01T00:00:00Z',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcingGate: 'incoming().updatedAt == request.time',
  },
  {
    id: 9,
    name: 'Resource Poisoning (Oversized String > 1000 chars)',
    operation: 'update',
    path: '/users/user_1',
    auth: { uid: 'user_1', email_verified: true },
    payload: {
      assistantCustomInstructions: 'A'.repeat(1005),
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcingGate: 'data.assistantCustomInstructions.size() <= 1000',
  },
  {
    id: 10,
    name: 'Invalid Enum Value on usageFocus',
    operation: 'update',
    path: '/users/user_1',
    auth: { uid: 'user_1', email_verified: true },
    payload: {
      usageFocus: 'hacked_mode',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcingGate: "data.usageFocus in ['competitive_gaming', 'aaa_gaming', 'work_creation', 'balanced']",
  },
  {
    id: 11,
    name: 'Orphaned Subcollection Write Without Parent Profile',
    operation: 'create',
    path: '/users/user_no_profile/assistantMessages/msg_1',
    auth: { uid: 'user_no_profile', email_verified: true },
    payload: {
      userId: 'user_no_profile',
      role: 'user',
      text: 'Hello',
      timestampLabel: '12:00',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcingGate: 'get(/databases/$(database)/documents/users/$(userId)).data.uid == request.auth.uid',
  },
  {
    id: 12,
    name: 'Cross-User Subcollection List Query',
    operation: 'list',
    path: '/users/victim_2/assistantMessages',
    auth: { uid: 'attacker_1', email_verified: true },
    expectedResult: 'PERMISSION_DENIED',
    enforcingGate: 'isOwner(userId) && existing().userId == request.auth.uid',
  },
];
