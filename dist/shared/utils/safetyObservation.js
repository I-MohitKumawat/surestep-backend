"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.deriveSafetyObservation = deriveSafetyObservation;
const locationFreshness_1 = require("./locationFreshness");
function deriveSafetyObservation(params) {
    const sharingEnabled = params.locationSharingEnabled !== false;
    const openCount = Math.max(0, Number(params.openAlertsCount ?? 0));
    const sosActive = Boolean(params.sosActive);
    const hasOpenIncident = sosActive || openCount > 0;
    const monitoredZoneCount = Math.max(0, Number(params.monitoredZoneCount ?? 0));
    const hasActiveSafeZone = monitoredZoneCount > 0;
    const rawFreshness = (0, locationFreshness_1.computeLocationFreshness)(params.lastPingAt, params.accuracyM);
    const isNoSignal = params.locationState === 'NO_SIGNAL';
    const effectiveFreshness = !sharingEnabled
        ? 'DISABLED'
        : isNoSignal
            ? 'UNAVAILABLE'
            : rawFreshness.freshness_tier;
    const isCurrentAccurate = sharingEnabled &&
        !isNoSignal &&
        rawFreshness.freshness_tier === 'CURRENT' &&
        !rawFreshness.is_low_confidence;
    const effectiveGeoState = isCurrentAccurate
        ? params.geofenceState ?? params.rawSafetyState ?? null
        : null;
    const confirmedInside = isCurrentAccurate &&
        hasActiveSafeZone &&
        (params.confirmedInside ?? effectiveGeoState === 'SAFE') &&
        !params.boundaryUncertain &&
        params.locationState !== 'STATIONARY_UNKNOWN';
    let safety_observation_status;
    if (sosActive) {
        safety_observation_status = 'SOS_ACTIVE';
    }
    else if (!sharingEnabled) {
        safety_observation_status = 'SHARING_DISABLED';
    }
    else if (effectiveFreshness === 'UNAVAILABLE') {
        safety_observation_status = 'LOCATION_UNAVAILABLE';
    }
    else if (rawFreshness.is_low_confidence) {
        safety_observation_status = 'INACCURATE_LOCATION';
    }
    else if (effectiveFreshness === 'STALE' || effectiveFreshness === 'RECENT') {
        safety_observation_status = 'STALE_LOCATION';
    }
    else if (!hasActiveSafeZone) {
        safety_observation_status = 'NO_SAFE_ZONES';
    }
    else if (effectiveGeoState === 'BREACH' || (openCount > 0 && params.rawSafetyState === 'BREACH')) {
        safety_observation_status = 'OUTSIDE_ZONE';
    }
    else if (effectiveGeoState === 'APPROACHING') {
        safety_observation_status = 'APPROACHING_BOUNDARY';
    }
    else if (confirmedInside && !hasOpenIncident) {
        safety_observation_status = 'CONFIRMED_IN_ZONE';
    }
    else {
        safety_observation_status = 'BOUNDARY_UNCERTAIN';
    }
    const safety_verified = !hasOpenIncident && safety_observation_status === 'CONFIRMED_IN_ZONE';
    let safety_state;
    if (sosActive) {
        safety_state = 'CRITICAL';
    }
    else if (safety_observation_status === 'OUTSIDE_ZONE') {
        safety_state = 'BREACH';
    }
    else if (safety_observation_status === 'APPROACHING_BOUNDARY') {
        safety_state = 'APPROACHING';
    }
    else if (safety_verified) {
        safety_state = 'SAFE';
    }
    else {
        safety_state = 'UNVERIFIED';
    }
    return {
        incident_status: hasOpenIncident ? 'OPEN' : 'NONE',
        open_incidents_count: openCount,
        has_open_incident: hasOpenIncident,
        location_sharing_enabled: sharingEnabled,
        location_access_allowed: Boolean(params.isPatientSelf || sharingEnabled),
        location_freshness: effectiveFreshness,
        freshness_tier: effectiveFreshness,
        is_low_confidence: rawFreshness.is_low_confidence,
        monitored_zone_count: monitoredZoneCount,
        has_active_safe_zone: hasActiveSafeZone,
        safety_verified,
        safety_observation_status,
        safety_state,
    };
}
//# sourceMappingURL=safetyObservation.js.map