"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * CG-01 — MIGRATION 032 FRESH, UPGRADE & BACKFILL IDEMPOTENCY VERIFICATION
 *
 * SAFETY GUARD: Runs ONLY against local *_test PostgreSQL databases.
 */
const strict_1 = __importDefault(require("node:assert/strict"));
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const pg_1 = require("pg");
const migrator_1 = require("../db/migrator");
const PG_PORT = process.env.PG_TEST_PORT || '5436';
const PG_HOST = '127.0.0.1';
const PG_USER = 'postgres';
async function applyMigrationRange(client, fromNum, toNum) {
    const dir = node_path_1.default.resolve(process.cwd(), 'db', 'migrations');
    const files = node_fs_1.default
        .readdirSync(dir)
        .filter((f) => f.endsWith('.sql'))
        .sort()
        .filter((f) => {
        const m = /^(\d+)_/.exec(f);
        if (!m)
            return false;
        const n = Number(m[1]);
        return n >= fromNum && n <= toNum;
    });
    for (const file of files) {
        const sql = node_fs_1.default.readFileSync(node_path_1.default.join(dir, file), 'utf8');
        for (const stmt of (0, migrator_1.splitSqlStatements)(sql)) {
            await client.query(stmt);
        }
    }
}
async function main() {
    console.log('CG-01 MIGRATION 032 FRESH + UPGRADE + BACKFILL VERIFICATION');
    // 1. Fresh DB test (001 -> 032 + re-run 032)
    const freshDb = 'surestep_fresh_test';
    const freshClient = new pg_1.Client({ host: PG_HOST, port: Number(PG_PORT), user: PG_USER, database: freshDb });
    await freshClient.connect();
    try {
        await applyMigrationRange(freshClient, 1, 32);
        // Re-execute 032 twice to confirm SQL idempotency
        await applyMigrationRange(freshClient, 32, 32);
        const tablesRes = await freshClient.query(`
      SELECT tablename FROM pg_tables
      WHERE schemaname = 'public'
        AND tablename IN (
          'caregiver_services',
          'caregiver_availability_slots',
          'care_requirements',
          'saved_opportunities',
          'marketplace_reports'
        )
      ORDER BY tablename
    `);
        strict_1.default.equal(tablesRes.rows.length, 5, 'All 5 migration 032 tables must exist');
        console.log('  ✓ [PASS] 1. Fresh migration 001..032 + re-execution idempotency verified');
    }
    finally {
        await freshClient.end();
    }
    // 2. Existing-data upgrade test (001..031 -> seed -> 032 -> re-run 032)
    const upgDb = 'surestep_upgrade_test';
    const upgClient = new pg_1.Client({ host: PG_HOST, port: Number(PG_PORT), user: PG_USER, database: upgDb });
    await upgClient.connect();
    try {
        await applyMigrationRange(upgClient, 1, 31);
        const cgA = '11111111-1111-4000-8000-000000000001';
        const cgB = '11111111-1111-4000-8000-000000000002';
        const cgC = '11111111-1111-4000-8000-000000000003';
        const pat1 = '11111111-1111-4000-8000-000000000004';
        await upgClient.query(`INSERT INTO users (id, firebase_uid, name, role, phone, city, is_active, onboarding_complete)
       VALUES
         ($1, 'upg-cga', 'Pre Migration Asha', 'CAREGIVER', '+919700000001', 'Bengaluru', TRUE, TRUE),
         ($2, 'upg-cgb', 'Pre Migration Bala', 'CAREGIVER', '+919700000002', 'Chennai', TRUE, TRUE),
         ($3, 'upg-cgc', 'Blank Caregiver', 'CAREGIVER', '+919700000003', NULL, TRUE, FALSE),
         ($4, 'upg-pat1', 'Existing Patient', 'PATIENT', '+919700000004', 'Bengaluru', TRUE, TRUE)`, [cgA, cgB, cgC, pat1]);
        await upgClient.query(`INSERT INTO caregiver_profiles (
         user_id, years_of_experience, specializations, languages_spoken, availability_types,
         service_radius_km, max_patients, hourly_rate, daily_rate, bio, is_discoverable,
         professional_role, care_capabilities, service_city
       )
       VALUES
         ($1, 7, ARRAY['alzheimers'], ARRAY['en','kn'], ARRAY['DAY_SHIFT'], 12, 2, 550.00, 3400.00, 'Experienced dementia nurse in Bengaluru', TRUE, 'NURSE_CLINICAL', ARRAY['medication_prompts'], 'Bengaluru'),
         ($2, 3, ARRAY['mci'], ARRAY['ta','en'], ARRAY[]::text[], 10, 1, NULL, NULL, NULL, TRUE, 'COMPANION', ARRAY['cognitive_stimulation'], NULL),
         ($3, 0, ARRAY[]::text[], ARRAY[]::text[], ARRAY[]::text[], 10, 3, NULL, NULL, NULL, TRUE, NULL, ARRAY[]::text[], NULL)`, [cgA, cgB, cgC]);
        // Apply 032 AND re-run 032 to verify backfill idempotency
        await applyMigrationRange(upgClient, 32, 32);
        await applyMigrationRange(upgClient, 32, 32);
        // Verify existing records & privacy/consent defaults
        const profilesRes = await upgClient.query(`SELECT user_id, is_discoverable, directory_visible_consent, availability_status, transportation_mode
       FROM caregiver_profiles WHERE user_id = ANY($1::uuid[]) ORDER BY user_id`, [[cgA, cgB, cgC]]);
        strict_1.default.equal(profilesRes.rows.length, 3);
        for (const p of profilesRes.rows) {
            strict_1.default.equal(p.is_discoverable, true, 'Legacy is_discoverable preserved');
            strict_1.default.equal(p.directory_visible_consent, false, 'is_discoverable MUST NEVER grant directory_visible_consent');
            strict_1.default.equal(p.availability_status, null, 'availability_status must stay NULL (never auto-marked AVAILABLE)');
            strict_1.default.equal(p.transportation_mode, null, 'transportation_mode stays unspecified (NULL), distinct from NONE');
        }
        // Verify private draft backfill without fabrication
        const svcARes = await upgClient.query(`SELECT * FROM caregiver_services WHERE caregiver_id = $1`, [cgA]);
        strict_1.default.equal(svcARes.rows.length, 1, 'Idempotent backfill created exactly 1 draft for cgA');
        strict_1.default.equal(svcARes.rows[0].is_published, false);
        strict_1.default.equal(svcARes.rows[0].title, null, 'Must not fabricate missing service title');
        strict_1.default.equal(svcARes.rows[0].rate_type, 'HOURLY');
        strict_1.default.equal(Number(svcARes.rows[0].rate_amount_inr), 550);
        strict_1.default.equal(svcARes.rows[0].secondary_rate_type, 'DAILY');
        strict_1.default.equal(Number(svcARes.rows[0].secondary_rate_amount_inr), 3400);
        strict_1.default.equal(svcARes.rows[0].service_city, 'Bengaluru');
        const svcBRes = await upgClient.query(`SELECT * FROM caregiver_services WHERE caregiver_id = $1`, [cgB]);
        strict_1.default.equal(svcBRes.rows.length, 1);
        strict_1.default.equal(svcBRes.rows[0].is_published, false);
        strict_1.default.equal(svcBRes.rows[0].rate_type, null, 'Must not fabricate missing price');
        strict_1.default.equal(svcBRes.rows[0].rate_amount_inr, null);
        strict_1.default.equal(svcBRes.rows[0].service_city, 'Chennai');
        const svcCRes = await upgClient.query(`SELECT * FROM caregiver_services WHERE caregiver_id = $1`, [cgC]);
        strict_1.default.equal(svcCRes.rows.length, 0, 'Empty profile must not get fabricated draft service');
        const slotsRes = await upgClient.query(`SELECT COUNT(*)::int AS c FROM caregiver_availability_slots`);
        strict_1.default.equal(slotsRes.rows[0].c, 0, 'Must never pre-populate caregiver_availability_slots');
        // Verify DB CHECK constraints reject invalid published incomplete rows
        await strict_1.default.rejects(() => upgClient.query(`UPDATE caregiver_services SET is_published = TRUE WHERE caregiver_id = $1`, [cgA]), 'DB CHECK chk_cg_service_publish_ready must reject incomplete service publish');
        await strict_1.default.rejects(() => upgClient.query(`INSERT INTO care_requirements (patient_id, posted_by, title, care_summary, city, schedule_type, required_capabilities, budget_type, budget_max_inr, status, public_visibility_consent)
         VALUES ($1, $1, 'Valid Title', 'Valid summary text at least 15 chars', 'Bengaluru', 'FLEXIBLE', ARRAY['hygiene_bathing'], 'HOURLY', 400, 'OPEN', FALSE)`, [pat1]), 'DB CHECK chk_care_reqmt_publish_ready must reject OPEN without public_visibility_consent=TRUE');
        console.log('  ✓ [PASS] 2. Existing-data upgrade, non-fabricating private draft backfill & SQL CHECK constraints verified');
        console.log('\n✅ CG-01 MIGRATION UPGRADE SUITE PASSED');
    }
    finally {
        await upgClient.end();
    }
}
main().catch((err) => {
    console.error('❌ MIGRATION TEST FAILED:', err);
    process.exit(1);
});
//# sourceMappingURL=test_cg01_migration_upgrade.js.map