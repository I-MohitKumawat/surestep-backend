/**
 * SureStep — modules/location/authoritative-safe-zones.service.ts
 *
 * Authoritative Care Circle Safe Zones & Location Telemetry Service.
 * Baselines:
 *   - docs/architecture/TARGET_ARCHITECTURE.md (Sections 3.5, 4.3, 6.1, 6.2)
 *   - docs/workflows/08-LOCATION-AND-SAFE-ZONES.md
 *
 * Invariants:
 *   - Safe Zones are owned by the Care Circle (safe_zones.circle_id).
 *   - Managed strictly by Circle Owner only in V1 (create, edit, delete, attach/detach patients).
 *   - Non-Owner members and caregivers receive 403 Forbidden.
 *   - Stale/offline telemetry (> 20 min or accuracy > 50m) NEVER generates Safe Zone breach alerts.
 *   - Stored in location_observations for historical audit/activity only.
 */

import pool from '../../db/config';
import { AppError } from '../../shared/errors/AppError';
import { authoritativeSafetyService } from '../alerts/authoritative-safety.service';
import { computeLocationFreshness } from '../../shared/utils/locationFreshness';

export interface CreateSafeZoneDTO {
  name: string;
  centerLat: number;
  centerLng: number;
  radiusMeters: number;
  monitoredPatientIds?: string[];
}

export interface UpdateSafeZoneDTO {
  name?: string;
  centerLat?: number;
  centerLng?: number;
  radiusMeters?: number;
  isActive?: boolean;
}

export interface LocationObservationDTO {
  lat: number;
  lng: number;
  accuracyMeters: number;
  altitudeMeters?: number | null;
  batteryPct?: number | null;
  isCharging?: boolean;
  recordedAt: string | Date;
}

export class AuthoritativeSafeZonesService {
  private async assertCaregiverOwnerPatientsAssigned(
    db: { query: (sql: string, params?: any[]) => Promise<any> },
    circleId: string,
    actorId: string,
    patientIds: string[],
  ): Promise<void> {
    if (patientIds.length === 0) return;
    const actorRes = await db.query('SELECT role FROM users WHERE id = $1', [actorId]);
    if (actorRes.rows[0]?.role !== 'CAREGIVER') return;

    for (const pid of patientIds) {
      const assignCheck = await db.query(
        `SELECT 1
         FROM patient_assignments pa
         JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
         WHERE cr.circle_id = $1
           AND cr.caregiver_id = $2
           AND pa.patient_id = $3
           AND pa.is_active = TRUE
           AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
         LIMIT 1`,
        [circleId, actorId, pid],
      );
      if (assignCheck.rows.length === 0) {
        throw new AppError(
          'CAREGIVER_NOT_ASSIGNED',
          'Caregiver Owners can only manage Safe Zone monitoring for assigned Patients',
          403,
        );
      }
    }
  }

  /**
   * 1. Create a Safe Zone for a Care Circle (Circle Owner only)
   */
  async createSafeZone(circleId: string, actorId: string, dto: CreateSafeZoneDTO) {
    if (!dto.name || dto.name.trim().length < 2) {
      throw new AppError('VALIDATION_ERROR', 'Safe zone name must be at least 2 characters', 400);
    }

    if (!Number.isFinite(dto.radiusMeters) || dto.radiusMeters < 50 || dto.radiusMeters > 10000) {
      throw new AppError('VALIDATION_ERROR', 'Radius must be between 50 and 10,000 meters', 400);
    }

    if (
      !Number.isFinite(dto.centerLat) ||
      !Number.isFinite(dto.centerLng) ||
      dto.centerLat < -90 ||
      dto.centerLat > 90 ||
      dto.centerLng < -180 ||
      dto.centerLng > 180
    ) {
      throw new AppError('VALIDATION_ERROR', 'Invalid latitude or longitude coordinates', 400);
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // 1. Verify Circle exists and is active
      const circleRes = await client.query('SELECT owner_id, terminated_at FROM care_circles WHERE id = $1', [circleId]);
      const circle = circleRes.rows[0];
      if (!circle || circle.terminated_at) {
        throw new AppError('CIRCLE_NOT_FOUND', 'Active Care Circle not found', 404);
      }

      // Owner check: strictly Circle Owner only
      if (circle.owner_id !== actorId) {
        throw new AppError('OWNER_ONLY', 'Only the Circle Owner can create Safe Zones in V1', 403);
      }

      // 2. Insert safe_zone
      const zoneRes = await client.query(
        `INSERT INTO safe_zones (
           circle_id, name, center_lat, center_lng, radius_meters, is_active, created_by
         ) VALUES ($1, $2, $3, $4, $5, TRUE, $6)
         RETURNING *`,
        [circleId, dto.name.trim(), dto.centerLat, dto.centerLng, dto.radiusMeters, actorId]
      );
      const zone = zoneRes.rows[0];

      // 3. Attach monitored patients if specified
      const attachedPatients: string[] = [];
      if (dto.monitoredPatientIds && dto.monitoredPatientIds.length > 0) {
        await this.assertCaregiverOwnerPatientsAssigned(client, circleId, actorId, dto.monitoredPatientIds);
        for (const patientId of dto.monitoredPatientIds) {
          // Verify patient belongs to this Circle
          const checkAssoc = await client.query(
            'SELECT 1 FROM patient_circle_associations WHERE circle_id = $1 AND patient_id = $2',
            [circleId, patientId]
          );
          if (checkAssoc.rows.length === 0) {
            throw new AppError(
              'PATIENT_NOT_IN_CIRCLE',
              `Patient ${patientId} is not associated with this Care Circle`,
              400
            );
          }

          await client.query(
            `INSERT INTO safe_zone_monitors (safe_zone_id, patient_id)
             VALUES ($1, $2)
             ON CONFLICT (safe_zone_id, patient_id) DO NOTHING`,
            [zone.id, patientId]
          );
          attachedPatients.push(patientId);
        }
      }

      await client.query('COMMIT');
      return { ...zone, monitored_patients: attachedPatients };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * 2. Update a Safe Zone (Circle Owner only)
   */
  async updateSafeZone(circleId: string, zoneId: string, actorId: string, dto: UpdateSafeZoneDTO) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const circleRes = await client.query('SELECT owner_id, terminated_at FROM care_circles WHERE id = $1', [circleId]);
      const circle = circleRes.rows[0];
      if (!circle || circle.terminated_at) {
        throw new AppError('CIRCLE_NOT_FOUND', 'Active Care Circle not found', 404);
      }
      if (circle.owner_id !== actorId) {
        throw new AppError('OWNER_ONLY', 'Only the Circle Owner can update Safe Zones in V1', 403);
      }

      const zoneCheck = await client.query(
        'SELECT * FROM safe_zones WHERE id = $1 AND circle_id = $2 FOR UPDATE',
        [zoneId, circleId]
      );
      const zone = zoneCheck.rows[0];
      if (!zone) {
        throw new AppError('NOT_FOUND', 'Safe Zone not found in this Care Circle', 404);
      }

      const attachedRows = await client.query(
        'SELECT patient_id FROM safe_zone_monitors WHERE safe_zone_id = $1',
        [zoneId],
      );
      const attachedIds = attachedRows.rows.map((r: any) => r.patient_id).filter(Boolean);
      await this.assertCaregiverOwnerPatientsAssigned(client, circleId, actorId, attachedIds);

      const name = dto.name !== undefined ? dto.name.trim() : zone.name;
      const lat = dto.centerLat !== undefined ? Number(dto.centerLat) : Number(zone.center_lat);
      const lng = dto.centerLng !== undefined ? Number(dto.centerLng) : Number(zone.center_lng);
      const prevRadius = Number(zone.radius_meters);
      const radius = dto.radiusMeters !== undefined ? Number(dto.radiusMeters) : prevRadius;
      const active = dto.isActive !== undefined ? dto.isActive : zone.is_active;

      if (name.length < 2) {
        throw new AppError('VALIDATION_ERROR', 'Safe zone name must be at least 2 characters', 400);
      }
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        throw new AppError('VALIDATION_ERROR', 'Invalid latitude or longitude coordinates', 400);
      }
      if (
        !Number.isFinite(radius) ||
        (dto.radiusMeters !== undefined && dto.radiusMeters !== prevRadius && (radius < 50 || radius > 10000))
      ) {
        throw new AppError('VALIDATION_ERROR', 'Radius must be between 50 and 10,000 meters', 400);
      }

      const updateRes = await client.query(
        `UPDATE safe_zones
         SET name = $1, center_lat = $2, center_lng = $3, radius_meters = $4, is_active = $5, updated_at = NOW()
         WHERE id = $6 AND circle_id = $7
         RETURNING *`,
        [name, lat, lng, radius, active, zoneId, circleId]
      );

      await client.query('COMMIT');
      return updateRes.rows[0];
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * 3. Delete / Deactivate a Safe Zone (Circle Owner only)
   */
  async deleteSafeZone(circleId: string, zoneId: string, actorId: string) {
    const circleRes = await pool.query('SELECT owner_id, terminated_at FROM care_circles WHERE id = $1', [circleId]);
    const circle = circleRes.rows[0];
    if (!circle || circle.terminated_at) {
      throw new AppError('CIRCLE_NOT_FOUND', 'Active Care Circle not found', 404);
    }
    if (circle.owner_id !== actorId) {
      throw new AppError('OWNER_ONLY', 'Only the Circle Owner can delete Safe Zones in V1', 403);
    }

    const attachedRows = await pool.query(
      'SELECT patient_id FROM safe_zone_monitors WHERE safe_zone_id = $1',
      [zoneId],
    );
    await this.assertCaregiverOwnerPatientsAssigned(
      pool,
      circleId,
      actorId,
      attachedRows.rows.map((r: any) => r.patient_id).filter(Boolean),
    );

    const res = await pool.query(
      `UPDATE safe_zones SET is_active = FALSE, updated_at = NOW()
       WHERE id = $1 AND circle_id = $2
       RETURNING id, name, is_active`,
      [zoneId, circleId]
    );

    if (!res.rows[0]) {
      throw new AppError('NOT_FOUND', 'Safe Zone not found in this Care Circle', 404);
    }

    return res.rows[0];
  }

  /**
   * 4. Attach a Patient to a Safe Zone (Circle Owner only)
   */
  async attachPatient(circleId: string, zoneId: string, patientId: string, actorId: string) {
    const circleRes = await pool.query('SELECT owner_id, terminated_at FROM care_circles WHERE id = $1', [circleId]);
    const circle = circleRes.rows[0];
    if (!circle || circle.terminated_at) {
      throw new AppError('CIRCLE_NOT_FOUND', 'Active Care Circle not found', 404);
    }
    if (circle.owner_id !== actorId) {
      throw new AppError('OWNER_ONLY', 'Only the Circle Owner can manage Safe Zone monitored patients', 403);
    }

    const zoneCheck = await pool.query('SELECT id FROM safe_zones WHERE id = $1 AND circle_id = $2', [zoneId, circleId]);
    if (!zoneCheck.rows[0]) {
      throw new AppError('NOT_FOUND', 'Safe Zone not found in this Care Circle', 404);
    }

    const assocCheck = await pool.query(
      'SELECT 1 FROM patient_circle_associations WHERE circle_id = $1 AND patient_id = $2',
      [circleId, patientId]
    );
    if (!assocCheck.rows[0]) {
      throw new AppError('PATIENT_NOT_IN_CIRCLE', 'Target patient is not associated with this Care Circle', 400);
    }
    await this.assertCaregiverOwnerPatientsAssigned(pool, circleId, actorId, [patientId]);

    const res = await pool.query(
      `INSERT INTO safe_zone_monitors (safe_zone_id, patient_id)
       VALUES ($1, $2)
       ON CONFLICT (safe_zone_id, patient_id) DO NOTHING
       RETURNING *`,
      [zoneId, patientId]
    );

    return res.rows[0] || { safe_zone_id: zoneId, patient_id: patientId, already_attached: true };
  }

  /**
   * 5. Detach a Patient from a Safe Zone (Circle Owner only)
   */
  async detachPatient(circleId: string, zoneId: string, patientId: string, actorId: string) {
    const circleRes = await pool.query('SELECT owner_id, terminated_at FROM care_circles WHERE id = $1', [circleId]);
    const circle = circleRes.rows[0];
    if (!circle || circle.terminated_at) {
      throw new AppError('CIRCLE_NOT_FOUND', 'Active Care Circle not found', 404);
    }
    if (circle.owner_id !== actorId) {
      throw new AppError('OWNER_ONLY', 'Only the Circle Owner can manage Safe Zone monitored patients', 403);
    }
    await this.assertCaregiverOwnerPatientsAssigned(pool, circleId, actorId, [patientId]);

    const res = await pool.query(
      `DELETE FROM safe_zone_monitors
       WHERE safe_zone_id = $1 AND patient_id = $2
       RETURNING id`,
      [zoneId, patientId]
    );

    return { detached: res.rows.length > 0 };
  }

  /**
   * 6. List Safe Zones for a Circle, scoped by caller role.
   */
  async listCircleSafeZones(circleId: string, actor?: { id: string; role: string }) {
    if (actor?.role === 'PATIENT') {
      const res = await pool.query(
        `SELECT sz.*,
                COALESCE(
                  json_agg(
                    json_build_object(
                      'patient_id', szm.patient_id,
                      'patient_name', u.name
                    )
                  ) FILTER (WHERE szm.patient_id = $2),
                  '[]'::json
                ) as monitored_patients
         FROM safe_zones sz
         JOIN safe_zone_monitors szm_self ON sz.id = szm_self.safe_zone_id AND szm_self.patient_id = $2
         LEFT JOIN safe_zone_monitors szm ON sz.id = szm.safe_zone_id AND szm.patient_id = $2
         LEFT JOIN users u ON szm.patient_id = u.id
         WHERE sz.circle_id = $1
         GROUP BY sz.id
         ORDER BY sz.created_at ASC`,
        [circleId, actor.id]
      );
      return res.rows;
    }

    if (actor?.role === 'CAREGIVER') {
      const res = await pool.query(
        `WITH assigned_patients AS (
           SELECT DISTINCT pa.patient_id
           FROM patient_assignments pa
           JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
           JOIN care_circles c ON cr.circle_id = c.id
           WHERE cr.circle_id = $1
             AND cr.caregiver_id = $2
             AND pa.is_active = TRUE
             AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
             AND c.terminated_at IS NULL
         )
         SELECT sz.*,
                COALESCE(
                  json_agg(
                    json_build_object(
                      'patient_id', szm.patient_id,
                      'patient_name', u.name
                    )
                  ) FILTER (WHERE szm.patient_id IN (SELECT patient_id FROM assigned_patients)),
                  '[]'::json
                ) as monitored_patients
         FROM safe_zones sz
         JOIN care_circles c ON sz.circle_id = c.id AND c.terminated_at IS NULL
         LEFT JOIN safe_zone_monitors szm ON sz.id = szm.safe_zone_id
           AND szm.patient_id IN (SELECT patient_id FROM assigned_patients)
         LEFT JOIN users u ON szm.patient_id = u.id
         WHERE sz.circle_id = $1
           AND (
             EXISTS (
               SELECT 1 FROM safe_zone_monitors szm_req
               WHERE szm_req.safe_zone_id = sz.id
                 AND szm_req.patient_id IN (SELECT patient_id FROM assigned_patients)
             )
             OR (
               c.owner_id = $2
               AND sz.created_by = $2
               AND NOT EXISTS (SELECT 1 FROM safe_zone_monitors szm_any WHERE szm_any.safe_zone_id = sz.id)
             )
           )
         GROUP BY sz.id
         ORDER BY sz.created_at ASC`,
        [circleId, actor.id]
      );
      return res.rows;
    }

    const res = await pool.query(
      `SELECT sz.*,
              COALESCE(
                json_agg(
                  json_build_object(
                    'patient_id', szm.patient_id,
                    'patient_name', u.name
                  )
                ) FILTER (WHERE szm.patient_id IS NOT NULL),
                '[]'::json
              ) as monitored_patients
       FROM safe_zones sz
       LEFT JOIN safe_zone_monitors szm ON sz.id = szm.safe_zone_id
       LEFT JOIN users u ON szm.patient_id = u.id
       WHERE sz.circle_id = $1
       GROUP BY sz.id
       ORDER BY sz.created_at ASC`,
      [circleId]
    );

    return res.rows;
  }

  /**
   * 7. Record Location Observation and Evaluate Safe Zones
   * Invariant (TARGET_ARCHITECTURE.md §6.1):
   *   - Stale / offline telemetry (> 20 min or accuracy > 50m) NEVER generates breach alerts.
   *   - Normal monitoring resumes when fresh telemetry arrives.
   */
  async ingestLocationObservation(patientId: string, dto: LocationObservationDTO) {
    if (
      !Number.isFinite(dto.lat) ||
      !Number.isFinite(dto.lng) ||
      Math.abs(dto.lat) > 90 ||
      Math.abs(dto.lng) > 180
    ) {
      throw new AppError('VALIDATION_ERROR', 'Invalid latitude or longitude coordinates', 400);
    }

    const recordedAt = new Date(dto.recordedAt);
    if (Number.isNaN(recordedAt.getTime())) {
      throw new AppError('VALIDATION_ERROR', 'Invalid recordedAt timestamp', 400);
    }
    const now = Date.now();
    const freshness = computeLocationFreshness(recordedAt, dto.accuracyMeters, now);
    const freshnessTier = freshness.freshness_tier;
    const ageMinutes = freshness.age_minutes ?? Infinity;

    // 2. Persist in location_observations (historical time-series)
    const insertRes = await pool.query(
      `INSERT INTO location_observations (
         patient_id, lat, lng, accuracy_meters, altitude_meters, battery_pct, is_charging, recorded_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        patientId,
        dto.lat,
        dto.lng,
        dto.accuracyMeters,
        dto.altitudeMeters || null,
        dto.batteryPct || null,
        dto.isCharging || false,
        recordedAt.toISOString(),
      ]
    );

    const observation = insertRes.rows[0];

    // 3. Safe Zone Evaluation
    // INVARIANT: SureStep must NOT generate a Safe Zone breach alert from stale, future, or out-of-order data
    if (freshnessTier !== 'CURRENT') {
      return {
        observation,
        freshnessTier,
        monitoringActive: false,
        breachAlertGenerated: false,
        reason: `Observation age (${ageMinutes.toFixed(1)}m) or accuracy (${dto.accuracyMeters}m) exceeds freshness threshold. Retrospective breach evaluation suppressed.`,
      };
    }

    const stateRes = await pool.query(
      `SELECT last_ping_at FROM patient_states WHERE patient_id = $1 LIMIT 1`,
      [patientId]
    );
    const prevPingAt = stateRes.rows[0]?.last_ping_at ? new Date(stateRes.rows[0].last_ping_at).getTime() : NaN;
    if (Number.isFinite(prevPingAt) && recordedAt.getTime() < prevPingAt) {
      return {
        observation,
        freshnessTier,
        monitoringActive: false,
        breachAlertGenerated: false,
        reason: 'Out-of-order observation predates latest patient location. Retrospective breach evaluation suppressed.',
      };
    }

    // Evaluate against active monitored safe zones
    const zonesRes = await pool.query(
      `SELECT sz.*, c.id as circle_id
       FROM safe_zones sz
       JOIN safe_zone_monitors szm ON sz.id = szm.safe_zone_id
       JOIN care_circles c ON sz.circle_id = c.id
       WHERE szm.patient_id = $1 AND sz.is_active = TRUE AND c.terminated_at IS NULL`,
      [patientId]
    );

    const triggeredAlerts: any[] = [];

    for (const zone of zonesRes.rows) {
      const distanceMeters = haversineDistance(
        dto.lat,
        dto.lng,
        zone.center_lat,
        zone.center_lng
      );

      // Patient is outside the safe zone boundary
      if (distanceMeters > zone.radius_meters) {
        // Anti-flapping check: breach distance must exceed 1.5 * accuracy or consecutive breaches
        const exitDistance = distanceMeters - zone.radius_meters;
        if (exitDistance > 1.5 * dto.accuracyMeters) {
          const alert = await authoritativeSafetyService.createZoneBreachAlert({
            patientId,
            circleId: zone.circle_id,
            zoneId: zone.id,
            zoneName: zone.name,
            lat: dto.lat,
            lng: dto.lng,
            recordedAt,
          });

          if (alert) {
            triggeredAlerts.push(alert);
          }
        }
      }
    }

    return {
      observation,
      freshnessTier,
      monitoringActive: true,
      breachAlertGenerated: triggeredAlerts.length > 0,
      triggeredAlerts,
    };
  }
}

/**
 * Haversine formula to compute great-circle distance between two points on Earth in meters.
 */
function haversineDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000; // Earth radius in meters
  const dLat = (lat2 - lat1) * (Math.PI / 180);
  const dLon = (lon2 - lon1) * (Math.PI / 180);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * (Math.PI / 180)) *
      Math.cos(lat2 * (Math.PI / 180)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export const authoritativeSafeZonesService = new AuthoritativeSafeZonesService();

