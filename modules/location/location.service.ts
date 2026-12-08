import pool from '../../db/config';
import { haversineMetres } from '../../shared/utils/helpers';
import { AppError } from '../../shared/errors/AppError';
import { computeLocationFreshness } from '../../shared/utils/locationFreshness';
import { deriveSafetyObservation } from '../../shared/utils/safetyObservation';

// ─── Ping Ingestion ───────────────────────────────────────────────────────────

export async function recordPing(patientId: string, data: {
  lat: number; lng: number; accuracy_m?: number;
  source?: string; speed_kmh?: number; heading?: number;
  battery_pct?: number; network_status?: string; recorded_at: string;
  is_offline_sync?: boolean;
}) {
  const result = await pool.query(
    `INSERT INTO location_pings
       (patient_id, lat, lng, accuracy_m, source, speed_kmh, heading, battery_pct, recorded_at, is_offline_sync)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     RETURNING *`,
    [
      patientId, data.lat, data.lng, data.accuracy_m ?? null,
      data.source ?? 'PHONE', data.speed_kmh ?? null, data.heading ?? null,
      data.battery_pct ?? null, data.recorded_at, data.is_offline_sync ?? false,
    ],
  );
  return result.rows[0];
}


// ─── Trail & Current ──────────────────────────────────────────────────────────

export async function getCurrentLocation(patientId: string, isPatientSelf = false) {
  const result = await pool.query(
    `SELECT lp.*,
            ps.safety_state, ps.location_state, ps.sos_active,
            sz.name AS zone_name,
            COALESCE(pp.location_sharing_enabled, TRUE) AS location_sharing_enabled,
            (
              SELECT COUNT(*)::int
              FROM safe_zone_monitors szm
              JOIN safe_zones sz2 ON sz2.id = szm.safe_zone_id
              JOIN care_circles c2 ON sz2.circle_id = c2.id
              WHERE szm.patient_id = lp.patient_id
                AND sz2.is_active = TRUE
                AND c2.terminated_at IS NULL
            ) AS monitored_zone_count,
            (
              SELECT COUNT(*)::int
              FROM safety_alerts open_al
              WHERE open_al.patient_id = lp.patient_id AND open_al.status <> 'RESOLVED'
            ) AS open_alerts_count
     FROM location_pings lp
     LEFT JOIN patient_states ps ON ps.patient_id = lp.patient_id
     LEFT JOIN patient_profiles pp ON pp.user_id = lp.patient_id
     LEFT JOIN safe_zones sz ON sz.id = ps.last_known_zone_id
     WHERE lp.patient_id = $1
     ORDER BY lp.recorded_at DESC
     LIMIT 1`,
    [patientId],
  );
  const row = result.rows[0];
  if (!row) return null;

  const sharingEnabled = row.location_sharing_enabled !== false;
  const hideCoords = !sharingEnabled && !isPatientSelf;
  const freshness = computeLocationFreshness(row.recorded_at, row.accuracy_m);
  const monitoredZoneCount = Number(row.monitored_zone_count ?? 0);
  const derived = deriveSafetyObservation({
    locationSharingEnabled: sharingEnabled,
    lastPingAt: row.recorded_at,
    accuracyM: row.accuracy_m,
    monitoredZoneCount,
    rawSafetyState: row.safety_state,
    locationState: row.location_state,
    sosActive: row.sos_active,
    openAlertsCount: row.open_alerts_count,
    isPatientSelf,
  });
  const zoneName = !hideCoords && derived.has_active_safe_zone ? (row.zone_name ?? null) : null;

  return {
    ...row,
    lat: hideCoords ? null : row.lat,
    lng: hideCoords ? null : row.lng,
    latitude: !hideCoords && row.lat != null ? Number(row.lat) : null,
    longitude: !hideCoords && row.lng != null ? Number(row.lng) : null,
    accuracy_meters: row.accuracy_m != null ? Number(row.accuracy_m) : null,
    speed_kmh: !hideCoords && row.speed_kmh != null && Number.isFinite(Number(row.speed_kmh)) ? Number(row.speed_kmh) : null,
    battery_pct: row.battery_pct ?? row.state_battery_pct ?? null,
    network_status: row.network_status ?? row.state_network_status ?? null,
    last_ping_at: hideCoords ? null : (row.recorded_at ?? null),
    safety_state: derived.safety_state,
    safety_verified: derived.safety_verified,
    safety_observation_status: derived.safety_observation_status,
    incident_status: derived.incident_status,
    open_incidents_count: derived.open_incidents_count,
    location_sharing_enabled: sharingEnabled,
    location_access_allowed: derived.location_access_allowed,
    freshness_tier: derived.freshness_tier,
    location_freshness: derived.location_freshness,
    is_low_confidence: freshness.is_low_confidence,
    monitored_zone_count: monitoredZoneCount,
    has_active_safe_zone: derived.has_active_safe_zone,
    current_zone_name: derived.freshness_tier === 'CURRENT' && !freshness.is_low_confidence ? zoneName : null,
    last_known_zone_name: zoneName,
  };
}

export const MAX_RELIABLE_ACCURACY_M = 50;
export const MAX_MEMBER_LOCATION_AGE_MS = 30 * 60 * 1000;
export const MAX_TRAIL_AGE_HOURS = 6;
export const MAX_FUTURE_CLOCK_SKEW_MS = 2 * 60 * 1000;

function isValidCoordinates(lat: unknown, lng: unknown): boolean {
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng)) return false;
  if (nLat < -90 || nLat > 90 || nLng < -180 || nLng > 180) return false;
  if (Math.abs(nLat) < 0.0001 && Math.abs(nLng) < 0.0001) return false;
  return true;
}

function isReliableRecordedTimestamp(recordedAt: unknown, maxAgeMs: number, nowMs = Date.now()): boolean {
  if (!recordedAt) return false;
  const ts = new Date(recordedAt as string | Date).getTime();
  if (!Number.isFinite(ts)) return false;
  if (ts > nowMs + MAX_FUTURE_CLOCK_SKEW_MS) return false;
  return nowMs - ts <= maxAgeMs;
}

function isReliableMemberSample(row: any, nowMs = Date.now()): boolean {
  if (!row || row.sharing_enabled !== true) return false;
  if (row.lat == null || row.lng == null) return false;
  if (!isValidCoordinates(row.lat, row.lng)) return false;
  const acc = row.accuracy_m != null ? Number(row.accuracy_m) : NaN;
  if (!Number.isFinite(acc) || acc < 0 || acc > MAX_RELIABLE_ACCURACY_M) return false;
  return isReliableRecordedTimestamp(row.recorded_at, MAX_MEMBER_LOCATION_AGE_MS, nowMs);
}

function formatAuthorizedMemberLocation(row: any, nowMs = Date.now()) {
  const sharingEnabled = row.sharing_enabled === true;
  const reliable = isReliableMemberSample(row, nowMs);
  return {
    id: row.id,
    role: row.role,
    photo_url: row.photo_url ?? null,
    name: row.name,
    sharing_enabled: sharingEnabled,
    location_available: reliable,
    lat: reliable ? Number(row.lat) : null,
    lng: reliable ? Number(row.lng) : null,
    accuracy_m: reliable && row.accuracy_m != null ? Number(row.accuracy_m) : null,
    recorded_at: reliable ? row.recorded_at ?? null : null,
  };
}

export async function getMemberLocationConsent(userId: string) {
  const res = await pool.query(
    `SELECT user_id, sharing_enabled, granted_at, revoked_at, updated_at
     FROM member_location_consents
     WHERE user_id = $1`,
    [userId],
  );
  const row = res.rows[0];
  return {
    user_id: userId,
    sharing_enabled: row ? Boolean(row.sharing_enabled) : false,
    granted_at: row?.granted_at ?? null,
    revoked_at: row?.revoked_at ?? null,
    updated_at: row?.updated_at ?? null,
  };
}

export async function setMemberLocationConsent(userId: string, sharingEnabled: boolean) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const res = await client.query(
      `INSERT INTO member_location_consents (
         user_id, sharing_enabled, granted_at, revoked_at, updated_at
       ) VALUES (
         $1,
         $2,
         CASE WHEN $2 THEN NOW() ELSE NULL END,
         CASE WHEN $2 THEN NULL ELSE NOW() END,
         NOW()
       )
       ON CONFLICT (user_id) DO UPDATE SET
         sharing_enabled = EXCLUDED.sharing_enabled,
         granted_at = CASE WHEN EXCLUDED.sharing_enabled THEN NOW() ELSE member_location_consents.granted_at END,
         revoked_at = CASE WHEN EXCLUDED.sharing_enabled THEN member_location_consents.revoked_at ELSE NOW() END,
         updated_at = NOW()
       RETURNING user_id, sharing_enabled, granted_at, revoked_at, updated_at`,
      [userId, sharingEnabled],
    );
    if (!sharingEnabled) {
      await client.query(`DELETE FROM user_locations WHERE user_id = $1`, [userId]);
    }
    await client.query('COMMIT');
    return res.rows[0];
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function resolveAuthorizedPatientIdsForMember(
  userId: string,
  role: string,
): Promise<string[]> {
  if (role === 'CAREGIVER') {
    const cgRes = await pool.query(
      `SELECT DISTINCT pa.patient_id
       FROM patient_assignments pa
       JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
       JOIN care_circles c ON cr.circle_id = c.id
       JOIN users u ON u.id = cr.caregiver_id
       WHERE cr.caregiver_id = $1
         AND u.is_active = TRUE
         AND u.deleted_at IS NULL
         AND pa.is_active = TRUE
         AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
         AND c.terminated_at IS NULL`,
      [userId],
    );
    return cgRes.rows.map((r: any) => r.patient_id);
  }
  const famRes = await pool.query(
    `SELECT DISTINCT pca.patient_id
     FROM patient_circle_associations pca
     JOIN care_circles c ON pca.circle_id = c.id
     JOIN users u ON u.id = $1
     WHERE u.is_active = TRUE
       AND u.deleted_at IS NULL
       AND c.terminated_at IS NULL
       AND (
         c.owner_id = $1
         OR EXISTS (
           SELECT 1 FROM care_circle_members m
           WHERE m.circle_id = c.id AND m.user_id = $1
         )
       )`,
    [userId],
  );
  return famRes.rows.map((r: any) => r.patient_id);
}

export async function getLocationTrail(patientId: string, limit = 100, cursor?: string) {
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 250);
  const params: any[] = [patientId, MAX_RELIABLE_ACCURACY_M];
  let query = `
    SELECT *
    FROM location_pings
    WHERE patient_id = $1
      AND lat BETWEEN -90 AND 90
      AND lng BETWEEN -180 AND 180
      AND (ABS(lat) > 0.0001 OR ABS(lng) > 0.0001)
      AND accuracy_m IS NOT NULL
      AND accuracy_m >= 0
      AND accuracy_m <= $2
      AND recorded_at >= NOW() - INTERVAL '${MAX_TRAIL_AGE_HOURS} hours'
      AND recorded_at <= NOW() + INTERVAL '2 minutes'`;
  if (cursor) {
    query += ` AND recorded_at < $3`;
    params.push(cursor);
  }
  query += ` ORDER BY recorded_at DESC LIMIT $${params.length + 1}`;
  params.push(safeLimit + 1);

  const result = await pool.query(query, params);
  const has_more = result.rows.length > safeLimit;
  const rawPings = has_more ? result.rows.slice(0, safeLimit) : result.rows;
  const nowMs = Date.now();
  const pings = rawPings.filter(
    (p: any) =>
      isValidCoordinates(p.lat, p.lng) &&
      p.accuracy_m != null &&
      Number(p.accuracy_m) >= 0 &&
      Number(p.accuracy_m) <= MAX_RELIABLE_ACCURACY_M &&
      isReliableRecordedTimestamp(p.recorded_at, MAX_TRAIL_AGE_HOURS * 60 * 60 * 1000, nowMs),
  );
  return {
    pings,
    has_more,
    next_cursor: has_more && rawPings.length > 0 ? rawPings[rawPings.length - 1].recorded_at : null,
    max_accuracy_m: MAX_RELIABLE_ACCURACY_M,
    max_age_hours: MAX_TRAIL_AGE_HOURS,
  };
}

// ─── Geofence Evaluation (called by Awareness Engine) ────────────────────────

export async function evaluateGeofence(
  patientId: string,
  lat: number,
  lng: number,
  accuracyM?: number | null,
): Promise<{
  state: string;
  breachedZones: any[];
  approachingZones: any[];
  activeZone?: any;
  monitoredZoneCount: number;
  confirmedInside: boolean;
  boundaryUncertain: boolean;
}> {
  // Query canonical Care Circle safe zones monitored for this patient
  const zones = await pool.query(
    `SELECT sz.id, sz.circle_id, sz.name AS label, sz.center_lat, sz.center_lng, sz.radius_meters AS radius_m,
            10 AS approach_threshold_pct
     FROM safe_zones sz
     JOIN safe_zone_monitors szm ON sz.id = szm.safe_zone_id
     JOIN care_circles c ON sz.circle_id = c.id
     WHERE szm.patient_id = $1 AND sz.is_active = TRUE AND c.terminated_at IS NULL`,
    [patientId],
  );

  const accuracy = accuracyM != null && Number.isFinite(Number(accuracyM)) && Number(accuracyM) > 0
    ? Number(accuracyM)
    : 0;
  const isLowConfidence = accuracy > 50;

  let insideAny = false;
  const breachedZones: any[] = [];
  const approachingZones: any[] = [];
  const insideZones: any[] = [];
  const confirmedInsideZones: any[] = [];

  for (const zone of zones.rows) {
    const dist = haversineMetres(lat, lng, zone.center_lat, zone.center_lng);
    const radius = Number(zone.radius_m);
    const threshold = radius * (zone.approach_threshold_pct / 100);

    if (dist <= radius) {
      insideAny = true;
      insideZones.push({ ...zone, distance_m: dist });
      // Containment is confirmed only when confidence is acceptable AND
      // the full accuracy circle lies inside the Safe Zone boundary.
      if (!isLowConfidence && dist + accuracy <= radius) {
        confirmedInsideZones.push({ ...zone, distance_m: dist });
      }
    } else if (dist <= radius + (radius - threshold)) {
      approachingZones.push({ ...zone, distance_m: dist });
    } else {
      breachedZones.push({ ...zone, distance_m: dist });
    }
  }

  let state = 'SAFE';
  if (!insideAny && breachedZones.length > 0) state = 'BREACH';
  else if (approachingZones.length > 0) state = 'APPROACHING';

  const confirmedInside = confirmedInsideZones.length > 0;
  const boundaryUncertain =
    zones.rows.length > 0 &&
    ((insideAny && !confirmedInside) || isLowConfidence);

  // Overlapping priority rule: smallest radius (most specific zone) takes precedence
  let activeZone: any = null;
  if (confirmedInside) {
    confirmedInsideZones.sort((a, b) => Number(a.radius_m) - Number(b.radius_m));
    activeZone = confirmedInsideZones[0];
  }

  return {
    state,
    breachedZones,
    approachingZones,
    activeZone,
    monitoredZoneCount: zones.rows.length,
    confirmedInside,
    boundaryUncertain,
  };
}

export async function upsertUserLocation(userId: string, data: {
  lat: number;
  lng: number;
  accuracy_m?: number;
  speed_kmh?: number;
  heading?: number;
  battery_pct?: number;
  recorded_at: string;
}) {
  await pool.query(
    `INSERT INTO user_locations
       (user_id, lat, lng, accuracy_m, speed_kmh, heading, battery_pct, recorded_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       lat = EXCLUDED.lat,
       lng = EXCLUDED.lng,
       accuracy_m = EXCLUDED.accuracy_m,
       speed_kmh = EXCLUDED.speed_kmh,
       heading = EXCLUDED.heading,
       battery_pct = EXCLUDED.battery_pct,
       recorded_at = EXCLUDED.recorded_at,
       updated_at = NOW()`,
    [
      userId,
      data.lat,
      data.lng,
      data.accuracy_m ?? null,
      data.speed_kmh ?? null,
      data.heading ?? null,
      data.battery_pct ?? null,
      data.recorded_at,
    ]
  );
}

export async function getCareCircleMapLocations(patientId: string) {
  const nowMs = Date.now();

  // 1. Patient location — use latest reliable ping and respect location sharing consent
  const patientRes = await pool.query(
    `SELECT u.id, u.role, u.photo_url, u.name,
            COALESCE(pp.location_sharing_enabled, TRUE) AS location_sharing_enabled,
            COALESCE(lp.lat, ps.last_known_lat) AS lat,
            COALESCE(lp.lng, ps.last_known_lng) AS lng,
            lp.accuracy_m,
            COALESCE(lp.recorded_at, ps.last_ping_at) AS recorded_at
     FROM users u
     LEFT JOIN patient_profiles pp ON pp.user_id = u.id
     LEFT JOIN patient_states ps ON ps.patient_id = u.id
     LEFT JOIN LATERAL (
       SELECT lat, lng, accuracy_m, recorded_at
       FROM location_pings
       WHERE patient_id = u.id
         AND lat BETWEEN -90 AND 90
         AND lng BETWEEN -180 AND 180
         AND (ABS(lat) > 0.0001 OR ABS(lng) > 0.0001)
         AND accuracy_m IS NOT NULL
         AND accuracy_m >= 0
         AND accuracy_m <= $2
         AND recorded_at <= NOW() + INTERVAL '2 minutes'
       ORDER BY recorded_at DESC
       LIMIT 1
     ) lp ON TRUE
     WHERE u.id = $1 AND u.role = 'PATIENT' AND u.is_active = TRUE AND u.deleted_at IS NULL`,
    [patientId, MAX_RELIABLE_ACCURACY_M],
  );
  const patientRow = patientRes.rows[0];
  let patient: any = null;
  if (patientRow) {
    const sharingEnabled = patientRow.location_sharing_enabled !== false;
    const freshness = computeLocationFreshness(patientRow.recorded_at, patientRow.accuracy_m);
    const hasCoords = isValidCoordinates(patientRow.lat, patientRow.lng);
    const reliable =
      sharingEnabled &&
      hasCoords &&
      !freshness.is_low_confidence &&
      freshness.freshness_tier === 'CURRENT';
    patient = {
      id: patientRow.id,
      role: patientRow.role,
      photo_url: patientRow.photo_url ?? null,
      name: patientRow.name,
      sharing_enabled: sharingEnabled,
      location_available: reliable,
      lat: reliable ? Number(patientRow.lat) : null,
      lng: reliable ? Number(patientRow.lng) : null,
      accuracy_m: patientRow.accuracy_m != null ? Number(patientRow.accuracy_m) : null,
      recorded_at: reliable ? patientRow.recorded_at ?? null : null,
      freshness_tier: freshness.freshness_tier,
    };
  }

  // 2. All authorized active/notice-period Caregivers with explicit consent & fresh accurate coords
  const caregiverRes = await pool.query(
    `SELECT DISTINCT ON (u.id)
            u.id, u.role, u.photo_url, u.name,
            COALESCE(mlc.sharing_enabled, FALSE) AS sharing_enabled,
            ul.lat, ul.lng, ul.accuracy_m, ul.recorded_at
     FROM patient_assignments pa
     JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
     JOIN care_circles c ON cr.circle_id = c.id
     JOIN users u ON u.id = cr.caregiver_id
     LEFT JOIN member_location_consents mlc ON mlc.user_id = u.id
     LEFT JOIN user_locations ul ON ul.user_id = u.id
     WHERE pa.patient_id = $1
       AND pa.is_active = TRUE
       AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
       AND c.terminated_at IS NULL
       AND u.is_active = TRUE
       AND u.deleted_at IS NULL
     ORDER BY u.id, pa.assigned_at DESC NULLS LAST`,
    [patientId],
  );
  const caregivers = caregiverRes.rows.map((row: any) => formatAuthorizedMemberLocation(row, nowMs));
  const caregiver = caregivers.find((c) => c.location_available) ?? caregivers[0] ?? null;

  // 3. Family members — Circle Owner & active members with explicit consent & fresh accurate coords
  const familyRes = await pool.query(
    `SELECT DISTINCT u.id, u.role, u.photo_url, u.name,
            COALESCE(mlc.sharing_enabled, FALSE) AS sharing_enabled,
            ul.lat, ul.lng, ul.accuracy_m, ul.recorded_at
     FROM patient_circle_associations pca
     JOIN care_circles c ON pca.circle_id = c.id AND c.terminated_at IS NULL
     JOIN users u ON u.role = 'FAMILY'
       AND u.is_active = TRUE
       AND u.deleted_at IS NULL
       AND (
         u.id = c.owner_id
         OR EXISTS (
           SELECT 1 FROM care_circle_members m
           WHERE m.circle_id = c.id AND m.user_id = u.id
         )
       )
     LEFT JOIN member_location_consents mlc ON mlc.user_id = u.id
     LEFT JOIN user_locations ul ON ul.user_id = u.id
     WHERE pca.patient_id = $1
     ORDER BY u.name`,
    [patientId],
  );
  const familyMembers = familyRes.rows.map((row: any) => formatAuthorizedMemberLocation(row, nowMs));

  return { patient, caregiver, caregivers, familyMembers };
}
