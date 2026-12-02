export declare function recordPing(patientId: string, data: {
    lat: number;
    lng: number;
    accuracy_m?: number;
    source?: string;
    speed_kmh?: number;
    heading?: number;
    battery_pct?: number;
    network_status?: string;
    recorded_at: string;
    is_offline_sync?: boolean;
}): Promise<any>;
export declare function getCurrentLocation(patientId: string, isPatientSelf?: boolean): Promise<any>;
export declare function getLocationTrail(patientId: string, limit?: number, cursor?: string): Promise<{
    pings: any[];
    has_more: boolean;
    next_cursor: any;
}>;
export declare function evaluateGeofence(patientId: string, lat: number, lng: number, accuracyM?: number | null): Promise<{
    state: string;
    breachedZones: any[];
    approachingZones: any[];
    activeZone?: any;
    monitoredZoneCount: number;
    confirmedInside: boolean;
    boundaryUncertain: boolean;
}>;
export declare function upsertUserLocation(userId: string, data: {
    lat: number;
    lng: number;
    accuracy_m?: number;
    speed_kmh?: number;
    heading?: number;
    battery_pct?: number;
    recorded_at: string;
}): Promise<void>;
export declare function getCareCircleMapLocations(patientId: string): Promise<{
    patient: {
        id: any;
        role: any;
        photo_url: any;
        name: any;
        lat: number | null;
        lng: number | null;
        recorded_at: any;
    } | null;
    caregiver: {
        id: any;
        role: any;
        photo_url: any;
        name: any;
        lat: number | null;
        lng: number | null;
        recorded_at: any;
    } | null;
    familyMembers: {
        id: any;
        role: any;
        photo_url: any;
        name: any;
        lat: number | null;
        lng: number | null;
        recorded_at: any;
    }[];
}>;
//# sourceMappingURL=location.service.d.ts.map