import { Request, Response } from 'express';
import { ok, created } from '../../shared/utils/response';
import { z } from 'zod';
import * as svc from './location.service';
import { evaluateAwareness } from '../awareness/awareness.service';
import { sendSilentLocationRequest } from '../notifications/fcm.service';
import pool from '../../db/config';
import { AppError } from '../../shared/errors/AppError';

const PingSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracy_m: z.number().optional(),
  source: z.enum(['PHONE','WEARABLE','GLASS','MANUAL']).optional(),
  speed_kmh: z.number().optional(),
  heading: z.number().optional(),
  battery_pct: z.number().int().min(0).max(100).optional(),
  network_status: z.string().optional(),
  recorded_at: z.string().datetime(),
  consent_granted: z.boolean().optional(),
  location_sharing_consent: z.boolean().optional(),
});

const ConsentToggleSchema = z.object({
  sharing_enabled: z.boolean(),
});

function isReliableMemberPing(ping: z.infer<typeof PingSchema>): boolean {
  if (!Number.isFinite(ping.lat) || !Number.isFinite(ping.lng)) return false;
  if (Math.abs(ping.lat) < 0.0001 && Math.abs(ping.lng) < 0.0001) return false;
  if (ping.accuracy_m == null || !Number.isFinite(ping.accuracy_m) || ping.accuracy_m < 0 || ping.accuracy_m > svc.MAX_RELIABLE_ACCURACY_M) {
    return false;
  }
  const ts = new Date(ping.recorded_at).getTime();
  if (!Number.isFinite(ts)) return false;
  const now = Date.now();
  if (ts > now + svc.MAX_FUTURE_CLOCK_SKEW_MS) return false;
  if (now - ts > svc.MAX_MEMBER_LOCATION_AGE_MS) return false;
  return true;
}

export async function getMemberConsent(req: Request, res: Response) {
  const consent = await svc.getMemberLocationConsent(req.user!.id);
  ok(res, { consent });
}

export async function updateMemberConsent(req: Request, res: Response) {
  const { sharing_enabled } = ConsentToggleSchema.parse(req.body ?? {});
  const consent = await svc.setMemberLocationConsent(req.user!.id, sharing_enabled);
  const patientIds = await svc.resolveAuthorizedPatientIdsForMember(req.user!.id, req.user!.role);

  try {
    const { io } = await import('../../server');
    for (const pid of patientIds) {
      io.to(`patient:${pid}`).emit('care-circle:member-consent', {
        patient_id: pid,
        user_id: req.user!.id,
        role: req.user!.role,
        sharing_enabled: Boolean(consent.sharing_enabled),
      });
    }
  } catch (_) {}

  ok(res, { consent });
}

const ObservationSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracyMeters: z.number().positive().max(10000).optional(),
  accuracy_m: z.number().positive().max(10000).optional(),
  altitudeMeters: z.number().optional(),
  batteryPct: z.number().int().min(0).max(100).optional(),
  isCharging: z.boolean().optional(),
  recordedAt: z.string().datetime().optional(),
  recorded_at: z.string().datetime().optional(),
});

async function isPatientLocationSharingEnabled(patientId: string): Promise<boolean> {
  const res = await pool.query(
    `SELECT location_sharing_enabled FROM patient_profiles WHERE user_id = $1 LIMIT 1`,
    [patientId],
  );
  return res.rows[0]?.location_sharing_enabled === true;
}

export async function recordObservation(req: Request, res: Response) {
  // Identity invariant: observations are emitted by the Patient's own device.
  // A caller may never nominate another Patient's UUID.
  if (req.user!.role !== 'PATIENT') {
    throw new AppError(
      'OBSERVATION_SELF_ONLY',
      'Location observations may only be submitted by the Patient for their own device',
      403,
    );
  }

  const patientId = req.params.patientId ?? req.user!.id;
  if (patientId !== req.user!.id) {
    throw new AppError(
      'OBSERVATION_SELF_ONLY',
      'Location observations may only be submitted for the authenticated Patient',
      403,
    );
  }

  const sharingEnabled = await isPatientLocationSharingEnabled(patientId);
  if (!sharingEnabled) {
    ok(res, { skipped: true, sharing_enabled: false, reason: 'LOCATION_SHARING_DISABLED' });
    return;
  }

  const body = ObservationSchema.parse(req.body);
  const { authoritativeSafeZonesService } = await import('./authoritative-safe-zones.service');
  const result = await authoritativeSafeZonesService.ingestLocationObservation(patientId, {
    lat: body.lat,
    lng: body.lng,
    accuracyMeters: body.accuracyMeters ?? body.accuracy_m ?? 10,
    altitudeMeters: body.altitudeMeters ?? null,
    batteryPct: body.batteryPct ?? null,
    isCharging: body.isCharging ?? false,
    recordedAt: body.recordedAt ?? body.recorded_at ?? new Date().toISOString(),
  });
  created(res, result);
}

export async function ping(req: Request, res: Response) {
  const data = PingSchema.parse(req.body);

  if (req.user!.role === 'PATIENT') {
    const sharingEnabled = await isPatientLocationSharingEnabled(req.user!.id);
    if (!sharingEnabled) {
      ok(res, { skipped: true, sharing_enabled: false, reason: 'LOCATION_SHARING_DISABLED' });
      return;
    }
    const ping = await svc.recordPing(req.user!.id, data);

    // Fire authoritative Safe Zone evaluation and awareness asynchronously
    setImmediate(async () => {
      try {
        const { authoritativeSafeZonesService } = await import('./authoritative-safe-zones.service');
        await authoritativeSafeZonesService.ingestLocationObservation(req.user!.id, {
          lat: data.lat,
          lng: data.lng,
          accuracyMeters: data.accuracy_m || 10,
          batteryPct: data.battery_pct,
          recordedAt: data.recorded_at,
        });
      } catch (e) {
        console.error('[SafeZone eval error]', e);
      }

      try {
        await evaluateAwareness(
          req.user!.id,
          data.lat,
          data.lng,
          data.speed_kmh ?? 0,
          data.accuracy_m,   // GPS confidence filter
          data.battery_pct,
          data.network_status,
          data.recorded_at,
        );
      } catch (e) {
        console.error('[Awareness eval error]', e);
      }
    });

    created(res, { ping });
  } else {
    // Caregiver or Family location sharing requires both explicit payload consent AND persistent DB opt-in
    const explicitConsent =
      data.consent_granted === true || data.location_sharing_consent === true;
    if (!explicitConsent) {
      ok(res, {
        skipped: true,
        sharing_enabled: false,
        reason: 'EXPLICIT_CONSENT_REQUIRED',
      });
      return;
    }
    const serverConsent = await svc.getMemberLocationConsent(req.user!.id);
    if (!serverConsent.sharing_enabled) {
      ok(res, {
        skipped: true,
        sharing_enabled: false,
        reason: 'MEMBER_CONSENT_DISABLED',
      });
      return;
    }

    if (!isReliableMemberPing(data)) {
      ok(res, {
        skipped: true,
        sharing_enabled: true,
        reason: 'LOW_ACCURACY_OR_INVALID_SAMPLE',
      });
      return;
    }

    await svc.upsertUserLocation(req.user!.id, data);
    const patientIds = await svc.resolveAuthorizedPatientIdsForMember(req.user!.id, req.user!.role);

    try {
      const { io } = await import('../../server');
      for (const pid of patientIds) {
        io.to(`patient:${pid}`).emit('care-circle:location-update', {
          patient_id: pid,
          member: {
            id: req.user!.id,
            role: req.user!.role,
            photo_url: req.user!.photo_url ?? null,
            name: req.user!.name,
            lat: data.lat,
            lng: data.lng,
            accuracy_m: data.accuracy_m ?? null,
            recorded_at: data.recorded_at,
            sharing_enabled: true,
          }
        });
      }
    } catch (_) {}

    created(res, { success: true });
  }
}

// Batch offline sync — processes queued offline pings in chronological order
export async function batchSync(req: Request, res: Response) {
  const pings = z.array(PingSchema).max(200).parse(req.body);

  if (req.user!.role === 'PATIENT') {
    const sharingEnabled = await isPatientLocationSharingEnabled(req.user!.id);
    if (!sharingEnabled) {
      ok(res, { synced: 0, skipped: true, sharing_enabled: false, reason: 'LOCATION_SHARING_DISABLED' });
      return;
    }

    // Sort oldest-first for correct sequential awareness evaluation
    const sorted = [...pings].sort(
      (a, b) => new Date(a.recorded_at).getTime() - new Date(b.recorded_at).getTime(),
    );

    const saved: any[] = [];
    for (const p of sorted) {
      const row = await svc.recordPing(req.user!.id, { ...p, is_offline_sync: true });
      saved.push(row);
    }

    // Run awareness on the most recent ping only (avoids 200x DB writes)
    if (sorted.length > 0) {
      const last = sorted[sorted.length - 1]!;
      setImmediate(async () => {
        try {
          await evaluateAwareness(
            req.user!.id,
            last.lat,
            last.lng,
            last.speed_kmh ?? 0,
            last.accuracy_m,
            last.battery_pct,
            last.network_status,
            last.recorded_at,
          );
        } catch (e) {
          console.error('[Batch awareness eval error]', e);
        }
      });
    }

    created(res, { synced: saved.length });
  } else {
    // Caregiver or Family batch sync — enforce persistent DB consent, payload consent, and sample reliability
    const serverConsent = await svc.getMemberLocationConsent(req.user!.id);
    if (!serverConsent.sharing_enabled) {
      ok(res, {
        synced: 0,
        skipped: true,
        sharing_enabled: false,
        reason: 'MEMBER_CONSENT_DISABLED',
      });
      return;
    }

    const consentedPings = pings.filter(
      (p) =>
        (p.consent_granted === true || p.location_sharing_consent === true) &&
        isReliableMemberPing(p),
    );
    if (consentedPings.length === 0) {
      ok(res, {
        synced: 0,
        skipped: true,
        sharing_enabled: true,
        reason: 'NO_VALID_CONSENTED_SAMPLES',
      });
      return;
    }

    const sorted = [...consentedPings].sort(
      (a, b) => new Date(a.recorded_at).getTime() - new Date(b.recorded_at).getTime(),
    );
    for (const p of sorted) {
      await svc.upsertUserLocation(req.user!.id, p);
    }

    if (sorted.length > 0) {
      const last = sorted[sorted.length - 1]!;
      const patientIds = await svc.resolveAuthorizedPatientIdsForMember(req.user!.id, req.user!.role);

      try {
        const { io } = await import('../../server');
        for (const pid of patientIds) {
          io.to(`patient:${pid}`).emit('care-circle:location-update', {
            patient_id: pid,
            member: {
              id: req.user!.id,
              role: req.user!.role,
              photo_url: req.user!.photo_url ?? null,
              name: req.user!.name,
              lat: last.lat,
              lng: last.lng,
              accuracy_m: last.accuracy_m ?? null,
              recorded_at: last.recorded_at,
              sharing_enabled: true,
            }
          });
        }
      } catch (_) {}
    }

    created(res, { synced: sorted.length });
  }
}

export async function getCurrentLocation(req: Request, res: Response) {
  const isPatientSelf = req.user!.id === req.params.patientId;
  const sharingEnabled = await isPatientLocationSharingEnabled(req.params.patientId);
  if (!sharingEnabled && !isPatientSelf) {
    ok(res, {
      location: null,
      sharing_enabled: false,
      location_access_allowed: false,
      freshness_tier: 'UNAVAILABLE',
      location_freshness: 'DISABLED',
    });
    return;
  }
  const location = await svc.getCurrentLocation(req.params.patientId, isPatientSelf);
  ok(res, {
    location,
    sharing_enabled: sharingEnabled,
    location_access_allowed: location?.location_access_allowed ?? (sharingEnabled || isPatientSelf),
    freshness_tier: location?.freshness_tier ?? 'UNAVAILABLE',
    location_freshness: location?.location_freshness ?? (sharingEnabled ? 'UNAVAILABLE' : 'DISABLED'),
  });
}

export async function requestLocationRefresh(req: Request, res: Response) {
  const { patientId } = req.params;
  const sharingEnabled = await isPatientLocationSharingEnabled(patientId);
  if (!sharingEnabled) {
    ok(res, { skipped: true, sharing_enabled: false, message: 'Patient has disabled location sharing' });
    return;
  }

  // 1. WebSocket trigger
  try {
    const { io } = await import('../../server');
    io.to(`patient:${patientId}`).emit('location:request', { patientId });
  } catch (err) {
    console.warn('[location.controller] Socket emit failed:', err);
  }

  // 2. Silent FCM Push Notification trigger
  await sendSilentLocationRequest(patientId);

  ok(res, { message: 'Location refresh request dispatched' });
}

export async function getTrail(req: Request, res: Response) {
  const sharingEnabled = await isPatientLocationSharingEnabled(req.params.patientId);
  if (!sharingEnabled && req.user!.id !== req.params.patientId) {
    ok(res, { pings: [], has_more: false, next_cursor: null, sharing_enabled: false });
    return;
  }
  const { limit = '100', cursor } = req.query as any;
  const result = await svc.getLocationTrail(req.params.patientId, parseInt(limit), cursor);
  ok(res, { ...result, sharing_enabled: sharingEnabled });
}

export async function getCareCircleMap(req: Request, res: Response) {
  const sharingEnabled = await isPatientLocationSharingEnabled(req.params.patientId);
  const result = await svc.getCareCircleMapLocations(req.params.patientId);
  if (!sharingEnabled && req.user!.id !== req.params.patientId && result?.patient) {
    ok(res, {
      ...result,
      sharing_enabled: false,
      patient: {
        ...result.patient,
        lat: null,
        lng: null,
        recorded_at: null,
      },
    });
    return;
  }
  ok(res, { ...result, sharing_enabled: sharingEnabled });
}
