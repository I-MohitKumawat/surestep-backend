/**
 * SureStep — modules/memories/memories.router.ts
 *
 * Mounts:
 *   - /patients/:patientId/memories/media (private photo/short-video upload, streaming GET w/ Range, orphan delete)
 *   - /patients/:patientId/memories/unread-status & /viewed (per-user view marker)
 *   - /patients/:patientId/memories (CRUD + person filtering + cursor pagination)
 *   - /patients/:patientId/activities (observational engagement logs)
 */
declare const router: import("express-serve-static-core").Router;
export default router;
//# sourceMappingURL=memories.router.d.ts.map