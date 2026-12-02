export type SafetyObservationStatus = 'SOS_ACTIVE' | 'SHARING_DISABLED' | 'LOCATION_UNAVAILABLE' | 'INACCURATE_LOCATION' | 'STALE_LOCATION' | 'NO_SAFE_ZONES' | 'OUTSIDE_ZONE' | 'APPROACHING_BOUNDARY' | 'BOUNDARY_UNCERTAIN' | 'CONFIRMED_IN_ZONE';
export interface DerivedSafetyObservation {
    incident_status: 'OPEN' | 'NONE';
    open_incidents_count: number;
    has_open_incident: boolean;
    location_sharing_enabled: boolean;
    location_access_allowed: boolean;
    location_freshness: 'CURRENT' | 'RECENT' | 'STALE' | 'UNAVAILABLE' | 'DISABLED';
    freshness_tier: 'CURRENT' | 'RECENT' | 'STALE' | 'UNAVAILABLE' | 'DISABLED';
    is_low_confidence: boolean;
    monitored_zone_count: number;
    has_active_safe_zone: boolean;
    safety_verified: boolean;
    safety_observation_status: SafetyObservationStatus;
    safety_state: 'SAFE' | 'APPROACHING' | 'BREACH' | 'CRITICAL' | 'UNVERIFIED';
}
export declare function deriveSafetyObservation(params: {
    locationSharingEnabled: boolean;
    lastPingAt: string | Date | null | undefined;
    accuracyM?: number | null;
    monitoredZoneCount: number;
    rawSafetyState?: string | null;
    locationState?: string | null;
    sosActive?: boolean;
    openAlertsCount?: number;
    confirmedInside?: boolean;
    boundaryUncertain?: boolean;
    geofenceState?: string | null;
    isPatientSelf?: boolean;
}): DerivedSafetyObservation;
//# sourceMappingURL=safetyObservation.d.ts.map