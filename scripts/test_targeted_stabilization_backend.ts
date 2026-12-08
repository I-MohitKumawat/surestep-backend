/**
 * SureStep Backend — scripts/test_targeted_stabilization_backend.ts
 *
 * Verifies Task B backend fixes cleanly with mocked relational store:
 *   B.2: Overdue sweep (> 60 minutes grace window + replacement rule) for 9 AM / 10 AM / 21:00 @ 2 PM
 *   B.3: Offline signOffOccurrence & undoOccurrence preserve clientCompletedAt separately from server_received_at
 *        and accept retroactive offline sign-offs captured before expiration
 *   B.5: Profile photo mutual sync between users.photo_url and family_profiles.avatar_url
 *   B.6: Care Circle getMyFamily deduplication eliminating duplicate Owner rows
 *   B.7: SOS triggerSOSWithDelivery reports emergency_notified=false when 0 recipients are notified
 */
import assert from 'node:assert/strict';
import pool from '../db/config';
import { authoritativeRoutinesService } from '../modules/routines/authoritative-routines.service';
import { getMyFamily } from '../modules/relationships/relationships.service';
import { updateMe, upsertFamilyProfile } from '../modules/users/users.service';
import { authoritativeSafetyService } from '../modules/alerts/authoritative-safety.service';

const queriesExecuted: Array<{ sql: string; params: any[] }> = [];

function normalizeSql(sql: string) {
  return sql.replace(/\s+/g, ' ').trim();
}

const mockClient = {
  query: async (rawSql: string, params: any[] = []) => {
    const sql = normalizeSql(rawSql);
    queriesExecuted.push({ sql, params });

    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
    if (sql.includes('FROM routine_completion_events WHERE patient_id = $1')) {
      return { rows: [] };
    }
    if (sql.includes('SELECT * FROM routine_occurrences WHERE id = $1')) {
      return {
        rows: [
          {
            id: params[0],
            routine_id: 'rtn-med',
            patient_id: 'pat-1',
            scheduled_date: '2026-12-07',
            scheduled_time: '09:00:00',
            status: params[0] === 'occ-overdue-retro' ? 'OVERDUE' : 'ONGOING',
          },
        ],
      };
    }
    if (sql.includes('AS completed_before_overdue')) {
      // Simulate clientCompletedAt = 09:15 IST (< 10:00 overdue cutoff) -> TRUE
      const isValidRetro = String(params[1] || '').startsWith('2026-12-07T03:45');
      return { rows: [{ completed_before_overdue: isValidRetro }] };
    }
    if (sql.startsWith('SELECT category FROM routine_definitions WHERE id = $1')) {
      return { rows: [{ category: params[0] === 'rtn-med' ? 'MEDICATION' : 'EXERCISE' }] };
    }
    if (sql.startsWith("UPDATE routine_occurrences SET status = 'COMPLETED'")) {
      return {
        rows: [
          {
            id: params[0],
            routine_id: 'rtn-med',
            patient_id: 'pat-1',
            status: 'COMPLETED',
            completed_at: params[1],
          },
        ],
      };
    }
    if (sql.startsWith('INSERT INTO routine_completions')) {
      return {
        rows: [
          {
            id: 'comp-1',
            occurrence_id: params[0],
            completed_by: params[1],
            completion_source: params[2],
            notes: params[3],
            completed_at: params[4],
            server_received_at: new Date().toISOString(),
          },
        ],
      };
    }
    if (sql.startsWith('INSERT INTO routine_completion_events')) {
      return {
        rows: [
          {
            id: 'evt-1',
            occurrence_id: params[0],
            event_type: sql.includes("'UNDONE'") ? 'UNDONE' : 'COMPLETED',
            occurred_at: params[params.length - 1],
            server_received_at: new Date().toISOString(),
          },
        ],
      };
    }
    if (sql.includes('FROM care_circle_members') || sql.includes('FROM patient_circle_associations')) {
      return { rows: [] };
    }
    throw new Error(`Unhandled client SQL: ${sql}`);
  },
  release: () => undefined,
};

const mockPoolQuery = async (rawSql: string, params: any[] = []) => {
  const sql = normalizeSql(rawSql);
  queriesExecuted.push({ sql, params });

  // B.2: sweepOccurrenceStates
  if (sql.startsWith("UPDATE routine_occurrences o SET status = 'ONGOING'")) {
    return { rows: [], rowCount: 1 };
  }
  if (sql.startsWith("UPDATE routine_occurrences o SET status = 'OVERDUE'")) {
    assert.ok(
      sql.includes("INTERVAL '60 minutes'"),
      'sweepOccurrenceStates must include 60-minute completion grace window for standalone daily routines',
    );
    assert.ok(
      sql.includes('n.routine_id = o.routine_id'),
      'sweepOccurrenceStates must also retain replacement rule for same-routine slots',
    );
    return { rows: [], rowCount: 1 };
  }

  // B.5: users/family mutual photo sync
  if (sql.startsWith('UPDATE users SET photo_url = $1')) {
    return { rows: [{ id: params[1], photo_url: params[0], preferred_language: 'en' }] };
  }
  if (sql.startsWith('UPDATE family_profiles SET avatar_url = $1')) {
    return { rows: [{ user_id: params[1], avatar_url: params[0] }] };
  }
  if (sql.startsWith('INSERT INTO family_profiles')) {
    return { rows: [{ user_id: params[0], avatar_url: params[4] }] };
  }
  if (sql.startsWith('UPDATE users SET onboarding_complete = TRUE')) {
    return { rows: [] };
  }

  // B.6: getMyFamily duplicate rows check + SQL NOT EXISTS check
  if (sql.includes('FROM patient_circle_associations pca') && sql.includes("'Owner' as relationship_type")) {
    assert.ok(
      sql.includes('AND NOT EXISTS ( SELECT 1 FROM care_circle_members ccm2 WHERE ccm2.circle_id = c.id AND ccm2.user_id = c.owner_id )'),
      'getMyFamily Owner UNION branch must exclude owners already present in care_circle_members',
    );
    return {
      rows: [
        { id: 'owner-1', name: 'Priya', photo_url: '/api/v1/media/profile-photos/111', relationship_type: 'CIRCLE_MEMBER', status: 'CONFIRMED' },
        { id: 'owner-1', name: 'Priya', photo_url: '/api/v1/media/profile-photos/111', relationship_type: 'Owner', status: 'CONFIRMED' },
        { id: 'fam-2', name: 'Rohan', photo_url: null, relationship_type: 'CIRCLE_MEMBER', status: 'CONFIRMED' },
      ],
    };
  }

  // B.7: triggerSOSWithDelivery when Care Circle has 0 external recipients
  if (sql.includes('SELECT pca.circle_id FROM patient_circle_associations pca')) {
    return { rows: [{ circle_id: 'circle-solo' }] };
  }
  if (sql.includes('SELECT location_sharing_enabled FROM patient_profiles')) {
    return { rows: [{ location_sharing_enabled: true }] };
  }
  if (sql.startsWith('INSERT INTO safety_alerts')) {
    return {
      rows: [
        {
          id: 'alert-sos-1',
          circle_id: 'circle-solo',
          patient_id: 'pat-1',
          alert_type: 'SOS_MANUAL',
          status: 'TRIGGERED',
          trigger_lat: null,
          trigger_lng: null,
          triggered_at: new Date().toISOString(),
        },
      ],
    };
  }
  if (sql.startsWith('INSERT INTO patient_states')) {
    return { rows: [] };
  }
  if (sql.startsWith('SELECT name FROM users WHERE id = $1')) {
    return { rows: [{ name: 'Asha Devi' }] };
  }
  if (sql.includes('SELECT c.owner_id as related_user_id') && sql.includes('sendToCareCircle') === false) {
    // 0 external Care Circle recipients
    return { rows: [] };
  }

  return { rows: [] };
};

(pool as any).query = mockPoolQuery;
(pool as any).connect = async () => mockClient;

async function main() {
  console.log('======================================================================');
  console.log('TARGETED STABILIZATION BACKEND VERIFICATION');
  console.log('======================================================================\n');

  // B.2: sweepOccurrenceStates includes 60m window + replacement rule
  await authoritativeRoutinesService.sweepOccurrenceStates('pat-1');
  console.log('  ✓ [PASS] B.2 sweepOccurrenceStates SQL includes 60-minute completion grace window + replacement rule');

  // B.3: Offline sign-off preserves original clientCompletedAt separately from server_received_at
  const clientCompletedAt = '2026-12-07T03:45:00.000Z';
  const signOffRes = await authoritativeRoutinesService.signOffOccurrence(
    'pat-1',
    'rtn-med',
    'occ-1',
    { id: 'pat-1', role: 'PATIENT' } as any,
    'Completed offline',
    { clientOpId: 'op-offline-1', clientCompletedAt },
  );
  assert.strictEqual(signOffRes.occurrence.completed_at, clientCompletedAt);
  assert.strictEqual(signOffRes.completion.completed_at, clientCompletedAt);
  assert.ok(signOffRes.completion.server_received_at);

  // Retroactive offline completion captured BEFORE expiration succeeds even if swept OVERDUE
  const retroRes = await authoritativeRoutinesService.signOffOccurrence(
    'pat-1',
    'rtn-med',
    'occ-overdue-retro',
    { id: 'pat-1', role: 'PATIENT' } as any,
    'Completed offline before expiry',
    { clientOpId: 'op-offline-retro', clientCompletedAt },
  );
  assert.strictEqual(retroRes.occurrence.status, 'COMPLETED');

  // Expired clientCompletedAt after window fails closed
  await assert.rejects(
    () =>
      authoritativeRoutinesService.signOffOccurrence(
        'pat-1',
        'rtn-med',
        'occ-overdue-retro',
        { id: 'pat-1', role: 'PATIENT' } as any,
        'Too late',
        { clientOpId: 'op-offline-late', clientCompletedAt: '2026-12-07T08:30:00.000Z' },
      ),
    (err: any) => err?.code === 'INVALID_STATE',
  );
  console.log('  ✓ [PASS] B.3 Offline completion timestamps & pre-expiry retroactive sync verified');

  // B.5: Mutual photo_url <-> avatar_url sync
  queriesExecuted.length = 0;
  await updateMe('fam-1', { photo_url: '/api/v1/media/profile-photos/22222222-2222-4222-8222-222222222222' });
  assert.ok(
    queriesExecuted.some((q) => q.sql.startsWith('UPDATE family_profiles SET avatar_url = $1')),
    'updateMe with photo_url must mirror to family_profiles.avatar_url',
  );
  queriesExecuted.length = 0;
  await upsertFamilyProfile('fam-1', { avatar_url: '/api/v1/media/profile-photos/33333333-3333-4333-8333-333333333333' });
  assert.ok(
    queriesExecuted.some((q) => q.sql.includes('photo_url = COALESCE($2, photo_url)')),
    'upsertFamilyProfile with avatar_url must mirror to users.photo_url',
  );
  console.log('  ✓ [PASS] B.5 Profile photo sync across users & family_profiles verified');

  // B.6: getMyFamily deduplication
  const famRows = await getMyFamily('pat-1', 'PATIENT');
  assert.strictEqual(famRows.length, 2, 'getMyFamily must deduplicate duplicate Owner entries');
  assert.strictEqual(famRows.find((r: any) => r.id === 'owner-1')?.relationship_type, 'Owner');
  console.log('  ✓ [PASS] B.6 Care Circle getMyFamily owner deduplication verified');

  // B.7: triggerSOSWithDelivery when 0 recipients notified
  const sosRes = await authoritativeSafetyService.triggerSOSWithDelivery('pat-1');
  assert.strictEqual(sosRes.delivery.external_recipient_count, 0);
  assert.strictEqual(sosRes.delivery.notifications_sent, 0);
  assert.strictEqual(sosRes.delivery.emergency_notified, false);
  console.log('  ✓ [PASS] B.7 SOS triggerSOSWithDelivery reports emergency_notified=false when 0 recipients notified');

  console.log('\n✅ ALL TARGETED STABILIZATION BACKEND CHECKS PASSED!');
}

main().catch((err) => {
  console.error('❌ Backend verification failed:', err);
  process.exit(1);
});
