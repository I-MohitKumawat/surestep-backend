export type ActivityCategory = 'SAFETY' | 'ROUTINE' | 'CIRCLE' | 'RELATIONSHIP';
export interface ActivityFeedItem {
    id: string;
    category: ActivityCategory;
    event_type: string;
    title: string;
    subtitle: string | null;
    occurred_at: string;
    patient_id: string | null;
    patient_name: string | null;
    circle_id: string | null;
    entity_type: 'safety_alert' | 'routine_occurrence' | 'care_circle' | 'caregiver_relationship';
    entity_id: string;
    content_access_allowed: boolean;
    destination: {
        screen: string | null;
        params: Record<string, string>;
    };
}
export interface ActivityFeedQuery {
    patientId?: string;
    category?: ActivityCategory;
    cursor?: string;
    limit?: number;
}
export declare class ActivityService {
    /**
     * Resolves currently authorized active patient IDs and active circle IDs
     * for the authenticated actor. Never exposes historical revoked patients
     * or immutable backend audit logs.
     */
    private getAuthorizedScope;
    /**
     * Read-only permission-scoped chronological user-facing Activity feed.
     * Synthesized strictly from domain workflows (safety incidents, routine completions,
     * circle membership, and caregiver relationship lifecycle). Never queries audit logs,
     * notification delivery logs, or location pings.
     */
    getActivityFeed(actor: {
        id: string;
        role: string;
    }, query?: ActivityFeedQuery): Promise<{
        activities: ActivityFeedItem[];
        has_more: boolean;
        next_cursor: string | null;
    }>;
}
export declare const activityService: ActivityService;
//# sourceMappingURL=activity.service.d.ts.map