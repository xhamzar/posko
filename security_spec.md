# POSKO Firestore Security Specification

## 1. Data Invariants
1. Private user records (`/users/{uid}`) contain PII (`email`) and are readable only by the owning user or an admin.
2. Public profiles (`/profiles/{usernameLower}`) contain zero PII; only the owner can edit profile metadata/settings, only valid atomic transactions (daily check-in, activity reward, tip/unlock, or Q&A best-answer reward) or admins can adjust `coins`, and `role` cannot be self-escalated to `admin`.
3. Topics (`/topics/{topicId}`) and Replies (`/replies/{replyId}`) require a verified signed-in user for creation, immutable `authorUid`/`createdAt`, and ownership or node-owner/admin rights for moderation, hiding, or deletion.
4. Topic Polls (`/poll_votes/{topicId}__{uid}`) strictly enforce 1 vote per user via deterministic document ID and `existsAfter()` atomicity with the topic's aggregate `poll.totalVotes`.
5. Direct Message threads (`/dm_threads/{threadId}`) and messages (`/dm_threads/{threadId}/messages/{msgId}`) strictly isolate `get`, `list`, and writes to the two participants (`request.auth.uid in participantUids`).
6. Daily check-ins (`/checkins/{uid}__{dateKey}`) prevent duplicate daily claims via deterministic ID and atomic profile streak/coin updates.
7. Content reports (`/reports/{reportId}`) allow any verified user to file an `'open'` report, restrict reads to the reporter, admin, or relevant node owner, and lock terminal `'resolved'`/`'dismissed'` states against non-admin re-writes.
8. User mute/block preferences (`/user_blocks/{uid}__{targetUid}`) are writable only by the owning user and cannot target oneself.
9. Paid `[jual]` secrets (`/topics/{topicId}/secrets/{blockIdx}` and `/replies/{replyId}/secrets/{blockIdx}`) remain unreadable unless the requester is the author, an admin, or holds a matching unlock receipt.

## 2. The "Dirty Dozen" Payloads (All Must Yield PERMISSION_DENIED)
1. Unauthenticated create on `/topics/t_evil`
2. Spoofed `authorUid` on `/topics/t_spoof` (`authorUid != request.auth.uid`)
3. Oversized document ID (`> 128` chars) on `/topics/{longId}`
4. Shadow/ghost field injection (`isVerified: true`) on `/profiles/warga01`
5. Self-escalation of `role: "admin"` by non-bootstrap user on `/profiles/{id}`
6. Arbitrary self-credit of `coins: 999999` on `/profiles/{id}`
7. Duplicate poll vote or voting without creating `/poll_votes/{topicId}__{uid}`
8. Reading or listing another pair's `/dm_threads/{uidA}__{uidB}` or `/messages/{msgId}`
9. Non-moderator resolving/closing a `/reports/{reportId}` or reopening a closed report
10. Unscoped list query on `/notifs` or `/user_blocks` without matching `uid`
11. Posting a reply to a locked topic (`locked == true`)
12. Client-forged `createdAt` timestamp (`!= request.time`) on `/replies/{id}` or `/checkins/{id}`
