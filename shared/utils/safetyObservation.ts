import { computeLocationFreshness } from './locationFreshness';

export type SafetyObservationStatus =
  | 'SOS_ACTIVE'
  | 'SHARING_DISABLED'
  | 'LOCATION_UNAVAILABLE'
  | 'INACCURATE_LOCATION'
  | 'STALE_LOCATION'
  | 'NO_SAFE_ZONES'
  | 'OUTSIDE_ZONE'
  | 'APPROACHING_BOUNDARY'
  | 'BOUNDARY_UNCERTAIN'
  | 'CONFIRMED_IN_ZONE';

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

export function deriveSafetyObservation(params: {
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
}): DerivedSafetyObservation {
  const sharingEnabled = params.locationSharingEnabled !== false;
  const openCount = Math.max(0, Number(params.openAlertsCount ?? 0));
  const sosActive = Boolean(params.sosActive);
  const hasOpenIncident = sosActive || openCount > 0;
  const monitoredZoneCount = Math.max(0, Number(params.monitoredZoneCount ?? 0));
  const hasActiveSafeZone = monitoredZoneCount > 0;

  const rawFreshness = computeLocationFreshness(params.lastPingAt, params.accuracyM);
  const isNoSignal = params.locationState === 'NO_SIGNAL';
  const effectiveFreshness = !sharingEnabled
    ? 'DISABLED'
    : isNoSignal
      ? 'UNAVAILABLE'
      : rawFreshness.freshness_tier;

  const isCurrentAccurate =
    sharingEnabled &&
    !isNoSignal &&
    rawFreshness.freshness_tier === 'CURRENT' &&
    !rawFreshness.is_low_confidence;

  const effectiveGeoState = isCurrentAccurate
    ? params.geofenceState ?? params.rawSafetyState ?? null
    : null;

  const confirmedInside =
    isCurrentAccurate &&
    hasActiveSafeZone &&
    (params.confirmedInside ?? effectiveGeoState === 'SAFE') &&
    !params.boundaryUncertain &&
    params.locationState !== 'STATIONARY_UNKNOWN';

  let safety_observation_status: SafetyObservationStatus;
  if (sosActive) {
    safety_observation_status = 'SOS_ACTIVE';
  } else if (!sharingEnabled) {
    safety_observation_status = 'SHARING_DISABLED';
  } else if (effectiveFreshness === 'UNAVAILABLE') {
    safety_observation_status = 'LOCATION_UNAVAILABLE';
  } else if (rawFreshness.is_low_confidence) {
    safety_observation_status = 'INACCURATE_LOCATION';
  } else if (effectiveFreshness === 'STALE' || effectiveFreshness === 'RECENT') {
    safety_observation_status = 'STALE_LOCATION';
  } else if (!hasActiveSafeZone) {
    safety_observation_status = 'NO_SAFE_ZONES';
  } else if (effectiveGeoState === 'BREACH' || (openCount > 0 && params.rawSafetyState === 'BREACH')) {
    safety_observation_status = 'OUTSIDE_ZONE';
  } else if (effectiveGeoState === 'APPROACHING') {
    safety_observation_status = 'APPROACHING_BOUNDARY';
  } else if (confirmedInside && !hasOpenIncident) {
    safety_observation_status = 'CONFIRMED_IN_ZONE';
  } else {
    safety_observation_status = 'BOUNDARY_UNCERTAIN';
  }

  const safety_verified =
    !hasOpenIncident && safety_observation_status === 'CONFIRMED_IN_ZONE';

  let safety_state: DerivedSafetyObservation['safety_state'];
  if (sosActive) {
    safety_state = 'CRITICAL';
  } else if (safety_observation_status === 'OUTSIDE_ZONE') {
    safety_state = 'BREACH';
  } else if (safety_observation_status === 'APPROACHING_BOUNDARY') {
    safety_state = 'APPROACHING';
  } else if (safety_verified) {
    safety_state = 'SAFE';
  } else {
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
