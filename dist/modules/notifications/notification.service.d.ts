export interface CreateNotificationInput {
    userId: string;
    recipientRole?: string;
    patientId?: string;
    notificationType?: string;
    priority?: string;
    actionLink?: string;
    title: string;
    body: string;
    payload?: Record<string, any>;
    alertId?: string;
    isTest?: boolean;
}
export declare function sanitizeNotificationPayload(raw: any): Record<string, any>;
/**
 * Checks if current time is within quiet hours.
 * Expects times in 'HH:MM:SS' format.
 */
export declare function isWithinQuietHours(start: string | null, end: string | null): boolean;
/**
 * Get or create notification settings for a user.
 */
export declare function getOrCreateNotificationSettings(userId: string): Promise<any>;
/**
 * Update notification settings with role-field enforcement and partial semantics.
 * Hidden legacy columns are never reset when omitted.
 */
export declare function updateNotificationSettings(userId: string, rawData: any, options?: {
    skipFamilyMirror?: boolean;
}): Promise<any>;
/**
 * Creates a notification log, emits a real-time WebSocket event,
 * and sends an FCM push notification to the user's devices if permitted by settings.
 */
export declare function createInAppNotification(input: CreateNotificationInput): Promise<any>;
/**
 * Evaluates current server-side authorization for each notification log row
 * and redacts protected title, body, payload, and references when denied.
 */
export declare function resolveNotificationsAccessForCaller(rows: any[], caller: {
    id: string;
    role: string;
}): Promise<any[]>;
export declare function getUnreadNotificationCount(userId: string): Promise<number>;
export declare function getNotificationHistoryPage(userId: string, role: string, params?: {
    limit?: number;
    cursor?: string;
}): Promise<{
    notifications: any[];
    unread_count: number;
    has_more: boolean;
    next_cursor: string | null;
}>;
export declare function getNotificationDetailForUser(notificationId: string, caller: {
    id: string;
    role: string;
}): Promise<any>;
export declare function markNotificationReadForUser(notificationId: string, caller: {
    id: string;
    role: string;
}): Promise<{
    notification: any;
    unread_count: number;
}>;
export declare function markAllNotificationsReadForUser(userId: string): Promise<{
    marked_count: number;
    unread_count: number;
}>;
/**
 * Generates and dispatches scheduled Daily/Weekly family digest summaries.
 * Respects digest_frequency ('DAILY' | 'WEEKLY' | 'NONE'), excludes clinical
 * assessments and GPS coordinates, and deduplicates per user/period.
 */
export declare function runDigestSweep(frequency: 'DAILY' | 'WEEKLY'): Promise<{
    sentCount: number;
}>;
//# sourceMappingURL=notification.service.d.ts.map