/**
 * SureStep — modules/memories/authoritative-memories.service.ts
 *
 * Authoritative Memories & Activity Subsystem Service.
 * Implements:
 *   - Familiar Memories management (photos, short videos, text memories)
 *   - Private patient-scoped media linkage & safe orphan cleanup
 *   - Per-user fresh/unread memory markers
 *   - Observational activity attempts logging (zero dementia clinical progression scoring)
 *   - Gated by canonical delegatable permission 'Manage Patient Memories'
 */
export interface CreateMemoryDTO {
    title: string;
    mediaType?: 'PHOTO' | 'VIDEO' | 'TEXT';
    media_type?: 'PHOTO' | 'VIDEO' | 'TEXT';
    mediaKey?: string | null;
    media_key?: string | null;
    mediaAssetId?: string | null;
    media_asset_id?: string | null;
    caption?: string | null;
    associatedPersonId?: string | null;
    associated_person_id?: string | null;
}
export interface UpdateMemoryDTO {
    title?: string;
    mediaType?: 'PHOTO' | 'VIDEO' | 'TEXT';
    media_type?: 'PHOTO' | 'VIDEO' | 'TEXT';
    mediaKey?: string | null;
    media_key?: string | null;
    mediaAssetId?: string | null;
    media_asset_id?: string | null;
    caption?: string | null;
    associatedPersonId?: string | null;
    associated_person_id?: string | null;
}
export declare const ALLOWED_ACTIVITY_TYPES: readonly ["PHOTO_MATCH", "MEMORY_MATCH", "WORD_GAME", "PUZZLE", "GENTLE_MOVEMENT", "MUSIC_LISTEN", "QUIET_REFLECTION", "BREATHING_GUIDE"];
export type CanonicalActivityType = (typeof ALLOWED_ACTIVITY_TYPES)[number];
export interface RecordActivityAttemptDTO {
    activityType?: CanonicalActivityType | string;
    activity_type?: CanonicalActivityType | string;
    activityId?: string | null;
    activity_id?: string | null;
    variant?: string | null;
    clientSessionId?: string | null;
    client_session_id?: string | null;
    durationSeconds?: number;
    duration_seconds?: number;
    completed?: boolean;
    metrics?: Record<string, any>;
}
export declare class AuthoritativeMemoriesService {
    private emitMemoryEvent;
    private assertAssociatedPersonConnected;
    private resolveMemoryMediaReference;
    /**
     * 1. createMemory
     * Creates a familiar memory for a patient.
     * Gated by Circle Owner or canonical permission 'Manage Patient Memories'.
     */
    createMemory(patientId: string, creatorId: string, dto: CreateMemoryDTO): Promise<any>;
    /**
     * 2. getMemories
     * Returns memories for a patient, joined with creator and associated person details.
     * Paginated with limit and lossless cursor (`created_at|id` or ISO timestamp).
     */
    getMemories(patientId: string, limit?: number, cursor?: string, personId?: string): Promise<{
        memories: any[];
        has_more: boolean;
        next_cursor: string | null;
    }>;
    /**
     * 3. getMemoryById
     */
    getMemoryById(patientId: string, memoryId: string): Promise<any>;
    /**
     * 4. updateMemory
     * Updates an existing memory cleanly, preserving existing media on metadata-only
     * updates and safely cleaning up replaced media assets if unreferenced.
     */
    updateMemory(patientId: string, memoryId: string, dto: UpdateMemoryDTO): Promise<any>;
    /**
     * 5. deleteMemory
     * Deletes a memory record.
     * Authorization: Circle Owner or a member holding 'Manage Patient Memories'.
     * Being the original creator does not preserve management authority after revocation.
     */
    deleteMemory(patientId: string, memoryId: string, actorUserId: string): Promise<{
        id: string;
        deleted: boolean;
    }>;
    getUnreadStatus(patientId: string, viewerUserId: string): Promise<{
        hasUnread: boolean;
        unreadCount: number;
        latestMemoryAt: any;
        lastViewedAt: any;
    }>;
    markViewed(patientId: string, viewerUserId: string): Promise<{
        lastViewedAt: any;
    }>;
    recordActivityAttempt(patientId: string, dto: RecordActivityAttemptDTO): Promise<any>;
    recordActivityAttemptWithStatus(patientId: string, actorUserId: string, dto: RecordActivityAttemptDTO): Promise<{
        activity: any;
        deduplicated: boolean;
    }>;
    getActivityAttempts(patientId: string, limit?: number, cursor?: string): Promise<{
        activities: any[];
        has_more: boolean;
        next_cursor: string | null;
        clinical_disclaimer: string;
    }>;
}
export declare const authoritativeMemoriesService: AuthoritativeMemoriesService;
//# sourceMappingURL=authoritative-memories.service.d.ts.map