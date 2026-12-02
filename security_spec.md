# Security Specification — PC Control Ultimate (Firebase Profile & Intelligent Assistant)

## 1. Data Invariants
1. **Strict Ownership (`/users/{userId}`)**: A user profile document at `/users/{userId}` can only be read, created, updated, or deleted by the authenticated owner whose `request.auth.uid == userId`, with `request.auth.token.email_verified == true`.
2. **Identity Integrity**: Inside `/users/{userId}`, the `uid` field MUST strictly match `request.auth.uid` and `userId`, and is immutable after creation (`incoming().uid == existing().uid`).
3. **Subcollection Master Gate (`/users/{userId}/assistantMessages/{messageId}`)**: An assistant message document can only exist under an existing `/users/{userId}` profile owned by `request.auth.uid == userId` (`exists(/databases/$(database)/documents/users/$(userId))`), and its `userId` field must equal `request.auth.uid` and `userId`.
4. **Temporal Integrity**: `createdAt` must equal `request.time` on creation and remain immutable on update. `updatedAt` must equal `request.time` on both creation and update.
5. **Schema & Boundary Enforcement**: Every string has a strict `.size()` upper bound, `usageFocus` is restricted to `['competitive_gaming', 'aaa_gaming', 'work_creation', 'balanced']`, `role` in `assistantMessages` is restricted to `['user', 'assistant']`, and `appBackups` restricts `apps` to a list with `apps.size() <= 200` and `appCount == apps.size()`. No shadow/ghost fields are allowed (`hasOnly`).
6. **Subcollection Master Gate (`/users/{userId}/appBackups/{backupId}`)**: Post-format application backup lists can only be read, created, updated, or deleted by their verified owner (`request.auth.uid == userId`), require an existing parent `/users/{userId}` document (`get(...).data.uid == request.auth.uid`), and keep `userId` and `createdAt` immutable.

## 2. The "Dirty Dozen" Payloads (All Must Return `PERMISSION_DENIED`)
1. **Unauthenticated Profile Read**: `auth = null`, `GET /users/user_123`
2. **Cross-User Profile PII Read**: `auth.uid = 'attacker_1'`, `GET /users/victim_2`
3. **Unverified Email Profile Creation**: `auth.uid = 'user_1'`, `email_verified = false`, `CREATE /users/user_1`
4. **UID Spoofing in Profile Payload**: `auth.uid = 'user_1'`, `CREATE /users/user_1` with `{ uid: 'victim_2', ... }`
5. **Shadow/Ghost Field Injection on Profile Create**: `CREATE /users/user_1` with extra `{ isAdmin: true }`
6. **Shadow Field Injection on Profile Update**: `UPDATE /users/user_1` adding `{ role: 'superadmin' }`
7. **Immutable `createdAt` Mutation on Profile Update**: `UPDATE /users/user_1` changing `createdAt`
8. **Client-Spoofed `updatedAt` Timestamp**: `UPDATE /users/user_1` with past/future `updatedAt != request.time`
9. **Resource Poisoning (Oversized String / Oversized App Backup List)**: `UPDATE /users/user_1` with `assistantCustomInstructions` length > 1000 chars or `CREATE /users/user_1/appBackups/b1` with `apps.size() > 200`
10. **Invalid Enum Value**: `UPDATE /users/user_1` with `usageFocus: 'hacked_mode'`
11. **Orphaned Subcollection Write Without Parent Profile**: `CREATE /users/user_no_profile/assistantMessages/msg_1` or `CREATE /users/user_no_profile/appBackups/b1` when `/users/user_no_profile` does not exist
12. **Cross-User Subcollection List Query**: `auth.uid = 'attacker_1'`, `LIST /users/victim_2/assistantMessages` or `LIST /users/victim_2/appBackups`
