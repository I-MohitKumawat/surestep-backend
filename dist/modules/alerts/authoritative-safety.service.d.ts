/**
 * SureStep — modules/alerts/authoritative-safety.service.ts
 *
 * Authoritative Safety Alerts Lifecycle and Decoupled Responder Service.
 * Baselines:
 *   - docs/architecture/TARGET_ARCHITECTURE.md (Sections 3.6, 4.3, 5.3)
 *   - docs/workflows/07-SAFETY.md
 *
 * Invariants:
 *   - SOS and Safe Zone breaches stored in safety_alerts.
 *   - Status: TRIGGERED -> ACTIVE -> VIEWED -> RESOLVED.
 *   - Responder actions recorded in safety_alert_responses (action: IM_RESPONDING).
 *   - Multiple responders permitted; does NOT mutate alert status away from active visibility.
 *   - Alert resolution is STRICTLY Circle Owner only in V1. Non-Owners receive 403 Forbidden.
 *   - No FALSE_ALARM status in V1.
 */
import { User } from '../../shared/types';
export declare function sanitizeAlertRow<T extends Record<string, any>>(row: T, locationAccessAllowed: boolean): T & {
    location_access_allowed: boolean;
    trigger_lat: number | null;
    trigger_lng: number | null;
};
export declare class AuthoritativeSafetyService {
    private getPatientSharingEnabled;
    canAccessPatientLocation(actor: {
        id: string;
        role: string;
    } | undefined, patientId: string, circleId?: string | null): Promise<boolean>;
    sanitizeAlertsForActor<T extends Record<string, any>>(rows: T[], actor?: {
        id: string;
        role: string;
    }): Promise<(T & {
        location_access_allowed: boolean;
        trigger_lat: number | null;
        trigger_lng: number | null;
    })[]>;
    /**
     * 1. Trigger SOS Alert (Patient-initiated)
     */
    triggerSOSWithDelivery(patientId: string, lat?: number | null, lng?: number | null): Promise<{
        alert: any;
        delivery: {
            circle_id: any;
            external_recipient_count: number;
            notifications_sent: number;
            emergency_notified: boolean;
        };
    }>;
    triggerSOS(patientId: string, lat?: number | null, lng?: number | null): Promise<any>;
    /**
     * 1b. Create a Safe Zone breach alert (canonical ZONE_BREACH model).
     *
     * Deduplicated per zone/patient/window so repeated telemetry cannot flood the
     * alert ledger. Returns null when the slot was already recorded.
     */
    createZoneBreachAlert(params: {
        patientId: string;
        circleId: string;
        zoneId: string;
        zoneName?: string | null;
        lat: number;
        lng: number;
        recordedAt?: string | Date;
        dedupWindowMinutes?: number;
    }): Promise<any>;
    /**
     * 2. Record "I'm Responding" Action
     * Decoupled responder ledger: records action without granting exclusive ownership or resolving alert.
     */
    respondToAlert(alertId: string, responderUser: User, notes?: string): Promise<{
        alert: any;
        response: any;
        already_responded: boolean;
    }>;
    /**
     * 3. Resolve Safety Alert
     * INVARIANT: Resolving an alert is strictly Circle Owner only in V1 (TARGET_ARCHITECTURE.md §3.6, §4.3, §5.3).
     * Responding does NOT grant resolution authority.
     * Circle members and caregivers receive 403 Forbidden.
     */
    resolveAlert(alertId: string, resolverUser: User, notes?: string): Promise<{
        alert: any;
        response: any;
        patient_safety_observation: import("../../shared/utils/safetyObservation").DerivedSafetyObservation | null;
    }>;
    /**
     * 4. List Alerts for a Care Circle
     * Strictly scoped by caller role:
     *   - PATIENT: only alerts where patient_id === actor.id
     *   - CAREGIVER: only alerts for patients with an active assignment and ACTIVE/NOTICE_PERIOD relationship
     *   - FAMILY / Circle member: all alerts within the active Circle
     */
    listCircleAlerts(circleId: string, status?: string, actor?: {
        id: string;
        role: string;
    }): Promise<any[]>;
    /**
     * 4b. Get single Safety Alert Detail (strictly authorized recipient only)
     */
    getAlertDetail(alertId: string, actor: {
        id: string;
        role: string;
    }): Promise<any>;
    /**
     * 5. List Alerts for a Patient
     */
    listPatientAlerts(patientId: string, status?: string, actor?: {
        id: string;
        role: string;
    }): Promise<any[]>;
    /**
     * Helper: Assert actor is authorized to receive and respond to alerts for the patient.
     */
    private assertAuthorizedRecipient;
}
export declare const authoritativeSafetyService: AuthoritativeSafetyService;
//# sourceMappingURL=authoritative-safety.service.d.ts.map