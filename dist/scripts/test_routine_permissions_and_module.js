"use strict";
/**
 * Verification Suite: Routine Permissions & Universal Module Invariants (Phase H)
 *
 * Exercises actual Express authorization guards (`requireRoutineDefinitionCRUDAuthority`,
 * `requireRoutineSignOffAuthority`, `requireOccurrenceSignOffAuthority`,
 * `requireRoutineReadAuthority`) and `PermissionsService` against an in-memory
 * relational state store, plus frontend universal module structure invariants.
 *
 * Run: npx tsx scripts/test_routine_permissions_and_module.ts
 */
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const config_1 = __importDefault(require("../db/config"));
const permissions_service_1 = require("../modules/care-circles/permissions.service");
const authoritative_routines_service_1 = require("../modules/routines/authoritative-routines.service");
const careCircleGuards_1 = require("../shared/middleware/careCircleGuards");
function createBaselineState() {
    return {
        users: new Map([
            ['patient-self', { id: 'patient-self', role: 'PATIENT' }],
            ['patient-assisted-a', { id: 'patient-assisted-a', role: 'PATIENT' }],
            ['patient-assisted-b', { id: 'patient-assisted-b', role: 'PATIENT' }],
            ['family-owner', { id: 'family-owner', role: 'FAMILY' }],
            ['family-delegate', { id: 'family-delegate', role: 'FAMILY' }],
            ['family-outsider', { id: 'family-outsider', role: 'FAMILY' }],
            ['caregiver-main', { id: 'caregiver-main', role: 'CAREGIVER' }],
            ['caregiver-owner-bypass', { id: 'caregiver-owner-bypass', role: 'CAREGIVER' }],
        ]),
        patientProfiles: new Map([
            ['patient-self', { user_id: 'patient-self', onboarding_source: 'SELF' }],
            ['patient-assisted-a', { user_id: 'patient-assisted-a', onboarding_source: 'FAMILY' }],
            ['patient-assisted-b', { user_id: 'patient-assisted-b', onboarding_source: 'FAMILY' }],
        ]),
        circles: new Map([
            ['circle-1', { id: 'circle-1', owner_id: 'family-owner', terminated_at: null }],
            ['circle-cg-owner', { id: 'circle-cg-owner', owner_id: 'caregiver-owner-bypass', terminated_at: null }],
        ]),
        patientCircleAssociations: [
            { patient_id: 'patient-assisted-a', circle_id: 'circle-1' },
            { patient_id: 'patient-assisted-b', circle_id: 'circle-1' },
            { patient_id: 'patient-assisted-a', circle_id: 'circle-cg-owner' },
        ],
        circleMembers: [
            { id: 'mem-owner', circle_id: 'circle-1', user_id: 'family-owner', role_in_circle: 'OWNER' },
            { id: 'mem-fam', circle_id: 'circle-1', user_id: 'family-delegate', role_in_circle: 'MEMBER' },
            { id: 'mem-cg', circle_id: 'circle-1', user_id: 'caregiver-main', role_in_circle: 'CAREGIVER' },
            { id: 'mem-cg-owner', circle_id: 'circle-cg-owner', user_id: 'caregiver-owner-bypass', role_in_circle: 'OWNER' },
        ],
        circlePermissions: [],
        relationships: [
            { id: 'rel-cg-1', circle_id: 'circle-1', caregiver_id: 'caregiver-main', status: 'ACTIVE' },
            { id: 'rel-cg-own', circle_id: 'circle-cg-owner', caregiver_id: 'caregiver-owner-bypass', status: 'ACTIVE' },
        ],
        patientAssignments: [
            { id: 'pa-cg-a', relationship_id: 'rel-cg-1', patient_id: 'patient-assisted-a', is_active: true },
            { id: 'pa-cg-b', relationship_id: 'rel-cg-1', patient_id: 'patient-assisted-b', is_active: true },
            { id: 'pa-cg-own-a', relationship_id: 'rel-cg-own', patient_id: 'patient-assisted-a', is_active: true },
        ],
        definitions: [],
        occurrences: [
            { id: 'occ-a-1', routine_id: 'rtn-a-1', patient_id: 'patient-assisted-a', scheduled_date: '2026-11-28', scheduled_time: '09:00', status: 'SCHEDULED' },
            { id: 'occ-self-1', routine_id: 'rtn-self-1', patient_id: 'patient-self', scheduled_date: '2026-11-28', scheduled_time: '09:00', status: 'SCHEDULED' },
        ],
    };
}
let state = createBaselineState();
let permCounter = 1;
let defCounter = 1;
let occCounter = 10;
async function handleQuery(sqlRaw, params = []) {
    const sql = sqlRaw.replace(/\s+/g, ' ').trim();
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        return { rows: [] };
    }
    // Caregiver 5-condition routine definition CRUD guard (strictly patient-scoped: p.patient_id = $2)
    if (sql.includes("FROM patient_circle_associations pca") && sql.includes("JOIN circle_permissions p")) {
        const [caregiverId, patientId] = params;
        const strictPatientOnly = !sql.includes("p.patient_id IS NULL");
        const rows = state.patientCircleAssociations
            .filter((pca) => pca.patient_id === patientId)
            .flatMap((pca) => {
            const circle = state.circles.get(pca.circle_id);
            if (!circle || circle.terminated_at)
                return [];
            const rels = state.relationships.filter((r) => r.circle_id === circle.id && r.caregiver_id === caregiverId && (r.status === 'ACTIVE' || r.status === 'NOTICE_PERIOD'));
            const hasAssign = rels.some((r) => state.patientAssignments.some((pa) => pa.relationship_id === r.id && pa.patient_id === patientId && pa.is_active));
            if (!hasAssign)
                return [];
            const mems = state.circleMembers.filter((m) => m.circle_id === circle.id && m.user_id === caregiverId);
            return mems.flatMap((m) => state.circlePermissions.filter((p) => p.member_id === m.id &&
                p.permission_name === 'Manage Routines' &&
                p.granted_by !== caregiverId &&
                (strictPatientOnly ? p.patient_id === patientId : p.patient_id === null || p.patient_id === patientId)));
        });
        return { rows: rows.slice(0, 1).map((r) => ({ id: r.id })) };
    }
    // Patient onboarding_source / capability check
    if (sql.includes("FROM patient_profiles") && sql.includes("onboarding_source")) {
        const [patientId] = params;
        const row = state.patientProfiles.get(patientId);
        return { rows: row ? [{ onboarding_source: row.onboarding_source, care_mode: row.onboarding_source === 'FAMILY' ? 'ASSISTED' : 'SELF', can_manage_own_routines: row.onboarding_source !== 'FAMILY' }] : [] };
    }
    // Family member routine definition CRUD guard
    if (sql.includes("FROM patient_circle_associations pca") && sql.includes("role_in_circle != 'CAREGIVER'")) {
        const [patientId, userId] = params;
        const rows = state.patientCircleAssociations
            .filter((pca) => pca.patient_id === patientId)
            .flatMap((pca) => {
            const circle = state.circles.get(pca.circle_id);
            if (!circle || circle.terminated_at)
                return [];
            const isAuth = circle.owner_id === userId ||
                state.circleMembers.some((m) => m.circle_id === circle.id && m.user_id === userId && m.role_in_circle !== 'CAREGIVER');
            return isAuth ? [{ id: circle.id }] : [];
        });
        return { rows };
    }
    // Routine read / sign-off family check
    if (sql.includes("FROM patient_circle_associations pca") && sql.includes("m.user_id = $2")) {
        const [patientId, userId] = params;
        const rows = state.patientCircleAssociations
            .filter((pca) => pca.patient_id === patientId)
            .flatMap((pca) => {
            const circle = state.circles.get(pca.circle_id);
            if (!circle || circle.terminated_at)
                return [];
            const isMember = circle.owner_id === userId ||
                state.circleMembers.some((m) => m.circle_id === circle.id && m.user_id === userId);
            return isMember ? [{ id: circle.id }] : [];
        });
        return { rows };
    }
    // Active caregiver assignment check (read & sign-off)
    if (sql.includes("FROM patient_assignments pa") && sql.includes("JOIN caregiver_relationships cr")) {
        const [caregiverId, patientId] = params;
        const rows = state.patientAssignments
            .filter((pa) => {
            if (!pa.is_active || pa.patient_id !== patientId)
                return false;
            const rel = state.relationships.find((r) => r.id === pa.relationship_id);
            if (!rel || rel.caregiver_id !== caregiverId)
                return false;
            if (rel.status !== 'ACTIVE' && rel.status !== 'NOTICE_PERIOD')
                return false;
            const circle = state.circles.get(rel.circle_id);
            return Boolean(circle && !circle.terminated_at);
        })
            .map((pa) => ({ id: pa.id }));
        return { rows };
    }
    // Occurrence lookup
    if (sql.includes("SELECT id, routine_id, patient_id FROM routine_occurrences")) {
        const [occurrenceId] = params;
        const occ = state.occurrences.find((o) => o.id === occurrenceId);
        return { rows: occ ? [occ] : [] };
    }
    // PermissionsService queries
    if (sql.includes("SELECT owner_id, terminated_at FROM care_circles WHERE id = $1")) {
        const c = state.circles.get(params[0]);
        return { rows: c ? [{ owner_id: c.owner_id, terminated_at: c.terminated_at }] : [] };
    }
    if (sql.includes("SELECT patient_id FROM patient_circle_associations WHERE circle_id = $1")) {
        const [circleId, patientIds] = params;
        const rows = state.patientCircleAssociations
            .filter((p) => p.circle_id === circleId && patientIds.includes(p.patient_id))
            .map((p) => ({ patient_id: p.patient_id }));
        return { rows };
    }
    if (sql.includes("FROM care_circle_members m JOIN users u ON u.id = m.user_id WHERE m.id = $1 AND m.circle_id = $2")) {
        const [memberId, circleId] = params;
        const m = state.circleMembers.find((item) => item.id === memberId && item.circle_id === circleId);
        if (!m)
            return { rows: [] };
        const u = state.users.get(m.user_id);
        return { rows: [{ ...m, user_role: u?.role }] };
    }
    if (sql.includes("SELECT id, user_id, role_in_circle FROM care_circle_members WHERE id = $1 AND circle_id = $2")) {
        const [memberId, circleId] = params;
        const m = state.circleMembers.find((item) => item.id === memberId && item.circle_id === circleId);
        return { rows: m ? [m] : [] };
    }
    if (sql.includes("SELECT role FROM users WHERE id = $1")) {
        const u = state.users.get(params[0]);
        return { rows: u ? [{ role: u.role }] : [] };
    }
    if (sql.includes("SELECT p.permission_name, p.patient_id FROM circle_permissions p") && sql.includes("JOIN care_circle_members m")) {
        const [circleId, actorId] = params;
        const mem = state.circleMembers.find((m) => m.circle_id === circleId && m.user_id === actorId);
        if (!mem)
            return { rows: [] };
        return {
            rows: state.circlePermissions
                .filter((p) => p.member_id === mem.id)
                .map((p) => ({ permission_name: p.permission_name, patient_id: p.patient_id ?? null })),
        };
    }
    if (sql.startsWith("INSERT INTO circle_permissions")) {
        let memberId;
        let permissionName;
        let patientId;
        let grantedBy;
        if (sql.includes("VALUES ($1, 'Manage Routines', $2, $3)")) {
            memberId = params[0];
            permissionName = 'Manage Routines';
            patientId = params[1];
            grantedBy = params[2];
        }
        else if (sql.includes("VALUES ($1, $2, $3, $4)")) {
            [memberId, permissionName, patientId, grantedBy] = params;
        }
        else {
            [memberId, permissionName, grantedBy] = params;
            patientId = null;
        }
        const existing = state.circlePermissions.find((p) => p.member_id === memberId && p.permission_name === permissionName && p.patient_id === patientId);
        if (existing) {
            existing.granted_by = grantedBy;
            return { rows: [existing] };
        }
        const created = {
            id: `perm-${permCounter++}`,
            member_id: memberId,
            permission_name: permissionName,
            patient_id: patientId,
            granted_by: grantedBy,
        };
        state.circlePermissions.push(created);
        return { rows: [created] };
    }
    if (sql.startsWith("DELETE FROM circle_permissions WHERE member_id = $1 AND permission_name = ANY($2::text[])")) {
        const [memberId, permsToRemove] = params;
        state.circlePermissions = state.circlePermissions.filter((p) => !(p.member_id === memberId && permsToRemove.includes(p.permission_name)));
        return { rows: [] };
    }
    if (sql.startsWith("DELETE FROM circle_permissions WHERE member_id = $1 AND permission_name = 'Manage Routines'")) {
        const [memberId] = params;
        state.circlePermissions = state.circlePermissions.filter((p) => !(p.member_id === memberId && p.permission_name === 'Manage Routines'));
        return { rows: [] };
    }
    if (sql.startsWith("DELETE FROM circle_permissions")) {
        const [memberId, permissionName, patientId] = params;
        const removed = [];
        state.circlePermissions = state.circlePermissions.filter((p) => {
            const match = p.member_id === memberId &&
                p.permission_name === permissionName &&
                (patientId ? p.patient_id === patientId : true);
            if (match)
                removed.push(p);
            return !match;
        });
        return { rows: removed.map((r) => ({ id: r.id })) };
    }
    if (sql === "SELECT permission_name FROM circle_permissions WHERE member_id = $1" ||
        sql === "SELECT permission_name, patient_id FROM circle_permissions WHERE member_id = $1") {
        const [memberId] = params;
        return {
            rows: state.circlePermissions
                .filter((p) => p.member_id === memberId)
                .map((p) => ({ permission_name: p.permission_name, patient_id: p.patient_id ?? null })),
        };
    }
    if (sql.includes("FROM circle_permissions WHERE member_id = $1 ORDER BY granted_at ASC")) {
        const [memberId] = params;
        return {
            rows: state.circlePermissions
                .filter((p) => p.member_id === memberId)
                .map((p) => ({ ...p, granted_at: new Date().toISOString() })),
        };
    }
    if (sql.includes("SELECT p.id FROM circle_permissions p")) {
        const [circleId, userId, permissionName, patientId] = params;
        const strictPatientOnly = !sql.includes("p.patient_id IS NULL");
        const user = state.users.get(userId);
        if (!user || user.role === 'PATIENT')
            return { rows: [] };
        const memIds = state.circleMembers
            .filter((m) => m.circle_id === circleId && m.user_id === userId)
            .map((m) => m.id);
        const rows = state.circlePermissions.filter((p) => memIds.includes(p.member_id) &&
            p.permission_name === permissionName &&
            (!patientId
                ? true
                : strictPatientOnly
                    ? p.patient_id === patientId
                    : p.patient_id === null || p.patient_id === patientId));
        return { rows: rows.map((r) => ({ id: r.id })) };
    }
    // Routine Definitions & Occurrences SQL simulation for AuthoritativeRoutinesService
    if (sql.startsWith("INSERT INTO routine_definitions")) {
        const [patientId, title, category, categoryLabel, linkedActivityId, isOptional, scheduleTimezone, description, instructionsJson, notes, patternJson, createdBy,] = params;
        const now = new Date().toISOString();
        const def = {
            id: `rtn-${defCounter++}`,
            patient_id: patientId,
            title,
            category,
            category_label: categoryLabel ?? null,
            linked_activity_id: linkedActivityId ?? null,
            is_optional: Boolean(isOptional),
            schedule_timezone: scheduleTimezone || 'Asia/Kolkata',
            description,
            instructions: instructionsJson ? JSON.parse(instructionsJson) : null,
            notes: notes ?? null,
            schedule_pattern: JSON.parse(patternJson),
            is_active: true,
            created_by: createdBy,
            created_at: now,
            updated_at: now,
        };
        state.definitions.push(def);
        return { rows: [def] };
    }
    if (sql.startsWith("SELECT * FROM routine_definitions WHERE id = $1 AND patient_id = $2")) {
        const [routineId, patientId] = params;
        const found = state.definitions.find((d) => d.id === routineId && d.patient_id === patientId);
        return { rows: found ? [found] : [] };
    }
    if (sql.startsWith("SELECT * FROM routine_definitions WHERE patient_id = $1")) {
        const [patientId] = params;
        const onlyActive = sql.includes("is_active = TRUE");
        const rows = state.definitions.filter((d) => d.patient_id === patientId && (!onlyActive || d.is_active));
        return { rows };
    }
    if (sql.startsWith("UPDATE routine_definitions SET title = $1")) {
        const [title, category, categoryLabel, linkedActivityId, isOptional, scheduleTimezone, desc, instJson, notes, patternJson, isActive, routineId, patientId,] = params;
        const def = state.definitions.find((d) => d.id === routineId && d.patient_id === patientId);
        if (!def)
            return { rows: [] };
        def.title = title;
        def.category = category;
        def.category_label = categoryLabel ?? null;
        def.linked_activity_id = linkedActivityId ?? null;
        def.is_optional = Boolean(isOptional);
        def.schedule_timezone = scheduleTimezone || 'Asia/Kolkata';
        def.description = desc;
        def.instructions = instJson ? JSON.parse(instJson) : null;
        def.notes = notes;
        def.schedule_pattern = JSON.parse(patternJson);
        def.is_active = isActive;
        def.updated_at = new Date().toISOString();
        return { rows: [def] };
    }
    if (sql.startsWith("UPDATE routine_definitions SET is_active = FALSE")) {
        const [routineId, patientId] = params;
        const def = state.definitions.find((d) => d.id === routineId && d.patient_id === patientId);
        if (!def)
            return { rows: [] };
        def.is_active = false;
        def.updated_at = new Date().toISOString();
        return { rows: [def] };
    }
    if (sql.includes("FROM generate_series(")) {
        const [horizonDays] = params;
        const rows = [];
        const base = new Date();
        base.setUTCHours(0, 0, 0, 0);
        for (let i = 0; i < Number(horizonDays || 14); i++) {
            const d = new Date(base.getTime() + i * 86400000);
            rows.push({
                scheduled_date: d.toISOString().slice(0, 10),
                dow: d.getUTCDay(),
            });
        }
        return { rows };
    }
    if (sql.startsWith("INSERT INTO routine_occurrences")) {
        const [routineId, patientId, dates, times] = params;
        const inserted = [];
        for (let i = 0; i < dates.length; i++) {
            const exists = state.occurrences.some((o) => o.routine_id === routineId &&
                o.scheduled_date === dates[i] &&
                o.scheduled_time === times[i] &&
                o.status !== 'CANCELLED');
            if (!exists) {
                const row = {
                    id: `occ-${occCounter++}`,
                    routine_id: routineId,
                    patient_id: patientId,
                    scheduled_date: dates[i],
                    scheduled_time: times[i],
                    status: 'SCHEDULED',
                    started_at: null,
                };
                state.occurrences.push(row);
                inserted.push({ id: row.id });
            }
        }
        return { rows: inserted, rowCount: inserted.length };
    }
    if (sql.startsWith("UPDATE routine_occurrences SET status = 'CANCELLED'")) {
        const [routineId] = params;
        const today = new Date().toISOString().slice(0, 10);
        let count = 0;
        for (const o of state.occurrences) {
            if (o.routine_id === routineId && o.status === 'SCHEDULED' && o.scheduled_date >= today) {
                o.status = 'CANCELLED';
                count++;
            }
        }
        return { rows: [], rowCount: count };
    }
    if (sql.startsWith("UPDATE routine_occurrences o SET status = 'ONGOING'")) {
        const patientId = params[1];
        const now = new Date();
        const today = now.toISOString().slice(0, 10);
        const nowTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
        let started = 0;
        for (const o of state.occurrences) {
            if (patientId && o.patient_id !== patientId)
                continue;
            if (o.status === 'SCHEDULED' &&
                (o.scheduled_date < today || (o.scheduled_date === today && o.scheduled_time <= nowTime))) {
                o.status = 'ONGOING';
                o.started_at = now.toISOString();
                started++;
            }
        }
        return { rows: [], rowCount: started };
    }
    if (sql.startsWith("UPDATE routine_occurrences o SET status = 'OVERDUE'")) {
        const patientId = params[1];
        const now = new Date();
        const today = now.toISOString().slice(0, 10);
        const nowTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
        let overdue = 0;
        for (const o of state.occurrences) {
            if (patientId && o.patient_id !== patientId)
                continue;
            if (o.status !== 'ONGOING')
                continue;
            const hasArrivedLater = state.occurrences.some((n) => n.routine_id === o.routine_id &&
                n.status !== 'CANCELLED' &&
                (n.scheduled_date > o.scheduled_date ||
                    (n.scheduled_date === o.scheduled_date && n.scheduled_time > o.scheduled_time)) &&
                (n.scheduled_date < today || (n.scheduled_date === today && n.scheduled_time <= nowTime)));
            if (hasArrivedLater) {
                o.status = 'OVERDUE';
                overdue++;
            }
        }
        return { rows: [], rowCount: overdue };
    }
    // CareCircle notification lookups inside notifyPermissionsChanged
    if (sql.includes("SELECT user_id FROM care_circle_members WHERE circle_id = $1") || sql.includes("INSERT INTO notifications") || sql.startsWith("INSERT INTO routine_completion_events")) {
        return { rows: [] };
    }
    throw new Error(`Unexpected SQL in mock pool: ${sql}`);
}
config_1.default.query = handleQuery;
config_1.default.connect = async () => ({
    query: handleQuery,
    release: () => undefined,
});
async function runGuard(mw, user, params) {
    let caught;
    let calledNext = false;
    const req = { user, params, body: {} };
    const res = {};
    await mw(req, res, (err) => {
        if (err)
            caught = err;
        else
            calledNext = true;
    });
    return { allowed: calledNext && !caught, error: caught };
}
async function runTests() {
    const permissionsService = new permissions_service_1.PermissionsService();
    const crudGuard = (0, careCircleGuards_1.requireRoutineDefinitionCRUDAuthority)('patientId');
    const readGuard = (0, careCircleGuards_1.requireActivePatientAssignment)('patientId');
    const signOffPatientGuard = (0, careCircleGuards_1.requireRoutineSignOffAuthority)('patientId');
    const signOffOccGuard = (0, careCircleGuards_1.requireOccurrenceSignOffAuthority)('occurrenceId');
    // 1. Self-managed Patient can create/edit/delete own routines
    {
        const r = await runGuard(crudGuard, { id: 'patient-self', role: 'PATIENT' }, { patientId: 'patient-self' });
        strict_1.default.equal(r.allowed, true, 'Self-managed Patient should pass routine CRUD guard');
    }
    // 2. Assisted Patient cannot create/edit/delete own routines
    {
        const r = await runGuard(crudGuard, { id: 'patient-assisted-a', role: 'PATIENT' }, { patientId: 'patient-assisted-a' });
        strict_1.default.equal(r.allowed, false);
        strict_1.default.equal(r.error.code, 'ASSISTED_PATIENT_ROUTINE_CRUD_FORBIDDEN');
    }
    // 3. Family member in Patient's Care Circle can create/edit/delete Patient routines
    {
        const r = await runGuard(crudGuard, { id: 'family-delegate', role: 'FAMILY' }, { patientId: 'patient-assisted-a' });
        strict_1.default.equal(r.allowed, true, 'Family Circle member should pass routine CRUD guard');
        const outsider = await runGuard(crudGuard, { id: 'family-outsider', role: 'FAMILY' }, { patientId: 'patient-assisted-a' });
        strict_1.default.equal(outsider.allowed, false);
    }
    // 4 & 6. Caregiver WITH 'Manage Routines' scoped to Patient A passes for A and fails for B
    {
        state = createBaselineState();
        await permissionsService.grantPermission('circle-1', 'family-owner', 'mem-cg', 'Manage Routines', 'patient-assisted-a');
        const resA = await runGuard(crudGuard, { id: 'caregiver-main', role: 'CAREGIVER' }, { patientId: 'patient-assisted-a' });
        strict_1.default.equal(resA.allowed, true, 'Caregiver granted Manage Routines for Patient A must be allowed on A');
        const resB = await runGuard(crudGuard, { id: 'caregiver-main', role: 'CAREGIVER' }, { patientId: 'patient-assisted-b' });
        strict_1.default.equal(resB.allowed, false, 'Caregiver granted Manage Routines only for Patient A must be denied on Patient B');
        strict_1.default.equal(resB.error.code, 'CAREGIVER_ROUTINE_CRUD_FORBIDDEN');
    }
    // 5. Caregiver WITHOUT 'Manage Routines' is denied CRUD
    {
        state = createBaselineState();
        const res = await runGuard(crudGuard, { id: 'caregiver-main', role: 'CAREGIVER' }, { patientId: 'patient-assisted-a' });
        strict_1.default.equal(res.allowed, false);
        strict_1.default.equal(res.error.code, 'CAREGIVER_ROUTINE_CRUD_FORBIDDEN');
    }
    // 7. Caregiver WITH revoked 'Manage Routines' is immediately denied
    {
        state = createBaselineState();
        await permissionsService.grantPermission('circle-1', 'family-owner', 'mem-cg', 'Manage Routines', 'patient-assisted-a');
        await permissionsService.revokePermission('circle-1', 'family-owner', 'mem-cg', 'Manage Routines', 'patient-assisted-a');
        const res = await runGuard(crudGuard, { id: 'caregiver-main', role: 'CAREGIVER' }, { patientId: 'patient-assisted-a' });
        strict_1.default.equal(res.allowed, false);
        strict_1.default.equal(res.error.code, 'CAREGIVER_ROUTINE_CRUD_FORBIDDEN');
    }
    // 8. Caregiver removed from Care Circle membership is denied even if permission row remained
    {
        state = createBaselineState();
        await permissionsService.grantPermission('circle-1', 'family-owner', 'mem-cg', 'Manage Routines', 'patient-assisted-a');
        state.circleMembers = state.circleMembers.filter((m) => m.id !== 'mem-cg');
        const res = await runGuard(crudGuard, { id: 'caregiver-main', role: 'CAREGIVER' }, { patientId: 'patient-assisted-a' });
        strict_1.default.equal(res.allowed, false);
        strict_1.default.equal(res.error.code, 'CAREGIVER_ROUTINE_CRUD_FORBIDDEN');
    }
    // 9. Caregiver whose patient assignment / relationship ends is denied
    {
        state = createBaselineState();
        await permissionsService.grantPermission('circle-1', 'family-owner', 'mem-cg', 'Manage Routines', 'patient-assisted-a');
        state.patientAssignments[0].is_active = false;
        const res = await runGuard(crudGuard, { id: 'caregiver-main', role: 'CAREGIVER' }, { patientId: 'patient-assisted-a' });
        strict_1.default.equal(res.allowed, false);
        strict_1.default.equal(res.error.code, 'CAREGIVER_ROUTINE_CRUD_FORBIDDEN');
    }
    // 10. Self-granted permission neither succeeds via API nor bypasses SQL guard
    {
        state = createBaselineState();
        state.circlePermissions.push({
            id: 'perm-mem-cg-mgr',
            member_id: 'mem-cg',
            permission_name: 'Manage Member Permissions',
            patient_id: null,
            granted_by: 'family-owner',
        });
        state.circlePermissions.push({
            id: 'perm-self-grant',
            member_id: 'mem-cg',
            permission_name: 'Manage Routines',
            patient_id: 'patient-assisted-a',
            granted_by: 'caregiver-main', // self-granted row must fail `p.granted_by <> $1`
        });
        await strict_1.default.rejects(() => permissionsService.grantPermission('circle-1', 'caregiver-main', 'mem-cg', 'Manage Routines', 'patient-assisted-a'), (err) => err?.code === 'SELF_GRANT_FORBIDDEN');
        const guardRes = await runGuard(crudGuard, { id: 'caregiver-main', role: 'CAREGIVER' }, { patientId: 'patient-assisted-a' });
        strict_1.default.equal(guardRes.allowed, false);
        strict_1.default.equal(guardRes.error.code, 'CAREGIVER_ROUTINE_CRUD_FORBIDDEN');
    }
    // 11. Caregiver who happens to be Circle Owner cannot bypass missing Manage Routines
    {
        state = createBaselineState();
        const hasPerm = await permissionsService.hasPermission('circle-cg-owner', 'caregiver-owner-bypass', 'Manage Routines', 'patient-assisted-a');
        strict_1.default.equal(hasPerm, false, 'hasPermission must return false for CAREGIVER Owner without explicit Manage Routines');
        const guardRes = await runGuard(crudGuard, { id: 'caregiver-owner-bypass', role: 'CAREGIVER' }, { patientId: 'patient-assisted-a' });
        strict_1.default.equal(guardRes.allowed, false);
        strict_1.default.equal(guardRes.error.code, 'CAREGIVER_ROUTINE_CRUD_FORBIDDEN');
    }
    // 12 & 13. Caregiver WITHOUT Manage Routines CAN read + sign off while assigned; removed assignment fails
    {
        state = createBaselineState();
        const readRes = await runGuard(readGuard, { id: 'caregiver-main', role: 'CAREGIVER' }, { patientId: 'patient-assisted-a' });
        strict_1.default.equal(readRes.allowed, true);
        const signPatientRes = await runGuard(signOffPatientGuard, { id: 'caregiver-main', role: 'CAREGIVER' }, { patientId: 'patient-assisted-a' });
        strict_1.default.equal(signPatientRes.allowed, true);
        const signOccRes = await runGuard(signOffOccGuard, { id: 'caregiver-main', role: 'CAREGIVER' }, { occurrenceId: 'occ-a-1' });
        strict_1.default.equal(signOccRes.allowed, true);
        // Revoke assignment -> sign off fails
        state.patientAssignments[0].is_active = false;
        const revokedSign = await runGuard(signOffOccGuard, { id: 'caregiver-main', role: 'CAREGIVER' }, { occurrenceId: 'occ-a-1' });
        strict_1.default.equal(revokedSign.allowed, false);
        strict_1.default.equal(revokedSign.error.code, 'CAREGIVER_NOT_ASSIGNED');
    }
    // 14. Existing sign-off boundaries intact for Patient and Family
    {
        state = createBaselineState();
        const pSelf = await runGuard(signOffOccGuard, { id: 'patient-self', role: 'PATIENT' }, { occurrenceId: 'occ-self-1' });
        strict_1.default.equal(pSelf.allowed, true);
        const pCross = await runGuard(signOffOccGuard, { id: 'patient-self', role: 'PATIENT' }, { occurrenceId: 'occ-a-1' });
        strict_1.default.equal(pCross.allowed, false);
        const famMember = await runGuard(signOffOccGuard, { id: 'family-delegate', role: 'FAMILY' }, { occurrenceId: 'occ-a-1' });
        strict_1.default.equal(famMember.allowed, true);
        const famOutsider = await runGuard(signOffOccGuard, { id: 'family-outsider', role: 'FAMILY' }, { occurrenceId: 'occ-a-1' });
        strict_1.default.equal(famOutsider.allowed, false);
    }
    // 15. Frontend universal module & guard cleanliness checks
    {
        const feRoot = node_path_1.default.resolve(__dirname, '../../SureStep/src');
        const sharedScreen = node_fs_1.default.readFileSync(node_path_1.default.join(feRoot, 'screens/shared/SharedPatientRoutinesScreen.tsx'), 'utf8');
        strict_1.default.ok(!sharedScreen.includes("user?.role === 'PATIENT';\n"), 'SharedPatientRoutinesScreen must use useRoutinePermissions instead of hardcoded role gate');
        strict_1.default.ok(sharedScreen.includes('useRoutinePermissions'), 'SharedPatientRoutinesScreen must consume useRoutinePermissions');
        strict_1.default.ok(sharedScreen.includes('CaregiverRoutineEditorScreen'), 'SharedPatientRoutinesScreen must navigate Caregivers to CaregiverRoutineEditorScreen');
        const compDir = node_path_1.default.join(feRoot, 'components/routines');
        for (const file of node_fs_1.default.readdirSync(compDir)) {
            const src = node_fs_1.default.readFileSync(node_path_1.default.join(compDir, file), 'utf8');
            strict_1.default.ok(!src.includes('createRoutineDefinition') && !src.includes('updateRoutineDefinition') && !src.includes('deleteRoutineDefinition'), `Shared UI component ${file} must remain free of direct routine API mutations`);
        }
    }
    // 16. Strict Caregiver patient scope for Manage Routines (Phase E1)
    {
        state = createBaselineState();
        // Legacy unscoped row (patient_id: null) must NOT authorize a caregiver
        state.circlePermissions.push({
            id: 'perm-legacy-unscoped',
            member_id: 'mem-cg',
            permission_name: 'Manage Routines',
            patient_id: null,
            granted_by: 'family-owner',
        });
        const unscopedGuard = await runGuard(crudGuard, { id: 'caregiver-main', role: 'CAREGIVER' }, { patientId: 'patient-assisted-a' });
        strict_1.default.equal(unscopedGuard.allowed, false, 'Legacy unscoped Manage Routines row must NOT authorize caregiver');
        strict_1.default.equal(await permissionsService.hasPermission('circle-1', 'caregiver-main', 'Manage Routines', 'patient-assisted-a'), false, 'hasPermission must return false for caregiver with legacy unscoped row');
        strict_1.default.equal(await permissionsService.hasPermission('circle-1', 'caregiver-main', 'Manage Routines', null), false, 'hasPermission must return false for caregiver when patientId is omitted');
        await strict_1.default.rejects(() => permissionsService.grantPermission('circle-1', 'family-owner', 'mem-cg', 'Manage Routines', null), (err) => err?.code === 'PATIENT_SCOPE_REQUIRED', 'grantPermission must reject null patientId for caregiver Manage Routines');
        await strict_1.default.rejects(() => permissionsService.setMemberPermissions('circle-1', 'family-owner', 'mem-cg', ['Manage Routines'], []), (err) => err?.code === 'PATIENT_SCOPE_REQUIRED', 'setMemberPermissions must reject empty routinePatientIds for caregiver Manage Routines');
        // Scoped permission via setMemberPermissions grants A only; newly associated Patient C remains unauthorized
        await permissionsService.setMemberPermissions('circle-1', 'family-owner', 'mem-cg', ['Manage Routines'], ['patient-assisted-a']);
        state.patientCircleAssociations.push({ patient_id: 'patient-assisted-c', circle_id: 'circle-1' });
        state.patientAssignments.push({ id: 'pa-cg-c', relationship_id: 'rel-cg-1', patient_id: 'patient-assisted-c', is_active: true });
        strict_1.default.equal((await runGuard(crudGuard, { id: 'caregiver-main', role: 'CAREGIVER' }, { patientId: 'patient-assisted-a' })).allowed, true);
        strict_1.default.equal((await runGuard(crudGuard, { id: 'caregiver-main', role: 'CAREGIVER' }, { patientId: 'patient-assisted-c' })).allowed, false);
    }
    // 17. Backend strict schedule pattern validator (Phase A3/A4/A5)
    {
        const valid = (0, authoritative_routines_service_1.validateAndNormalizeSchedulePattern)({
            frequency: 'WEEKLY',
            times: ['18:30', '9:05'],
            daysOfWeek: [5, 1],
        });
        strict_1.default.deepEqual(valid, {
            frequency: 'WEEKLY',
            time: '09:05',
            times: ['09:05', '18:30'],
            daysOfWeek: [1, 5],
        });
        for (const bad of [
            { frequency: 'DAILY', times: [] },
            { frequency: 'DAILY', times: ['25:99'] },
            { frequency: 'DAILY', times: ['12:75'] },
            { frequency: 'DAILY', times: ['abc'] },
            { frequency: 'DAILY', times: ['09:00', '09:00'] },
            { frequency: 'WEEKLY', times: ['09:00'], daysOfWeek: [] },
            { frequency: 'MONTHLY', times: ['09:00'] },
        ]) {
            strict_1.default.throws(() => (0, authoritative_routines_service_1.validateAndNormalizeSchedulePattern)(bad), (err) => err?.code === 'VALIDATION_ERROR');
        }
    }
    // 18. Backend canonical instructions validator (Phase B1/B3/B4)
    {
        strict_1.default.deepEqual((0, authoritative_routines_service_1.normalizeInstructionsInput)([]), []);
        strict_1.default.equal((0, authoritative_routines_service_1.normalizeInstructionsInput)(null), null);
        const normalized = (0, authoritative_routines_service_1.normalizeInstructionsInput)([
            { id: '', title: '  Drink water  ', description: ' Full glass ' },
        ]);
        strict_1.default.equal(normalized?.length, 1);
        strict_1.default.equal(normalized?.[0].title, 'Drink water');
        strict_1.default.equal(normalized?.[0].description, 'Full glass');
        strict_1.default.throws(() => (0, authoritative_routines_service_1.normalizeInstructionsInput)([{ id: 'empty', title: '   ', description: '' }]), (err) => err?.code === 'VALIDATION_ERROR', 'Explicit instruction step with empty title must fail strict validation');
        for (const uri of ['file:///tmp/a.jpg', 'content://media/1', 'data:image/png;base64,AAA']) {
            strict_1.default.throws(() => (0, authoritative_routines_service_1.normalizeInstructionsInput)([{ id: '1', title: 'Step', photoUrl: uri }]), (err) => err?.code === 'VALIDATION_ERROR');
        }
    }
    // 19 & 20. Definition CRUD + inactive filtering + multi-time/weekly horizon materialization (Phase B/C/G)
    {
        state = createBaselineState();
        const created = await authoritative_routines_service_1.authoritativeRoutinesService.createDefinition('patient-self', 'patient-self', {
            title: 'Physio Stretch',
            category: 'EXERCISE',
            description: 'Shoulder exercises',
            instructions: [{ id: 's1', title: 'Warm up', description: '2 minutes' }],
            notes: 'Stop if sore',
            schedulePattern: { frequency: 'WEEKLY', times: ['08:00', '20:00'], daysOfWeek: [0, 1, 2, 3, 4, 5, 6] },
        });
        strict_1.default.equal(created.notes, 'Stop if sore');
        strict_1.default.equal(created.instructions.length, 1);
        const createdOccs = state.occurrences.filter((o) => o.routine_id === created.id);
        strict_1.default.equal(createdOccs.length, 14 * 2, '14-day horizon * 2 daily times = 28 scheduled occurrences');
        // Pause definition -> onlyActive=true excludes it, onlyActive=false (includeInactive) retains it
        await authoritative_routines_service_1.authoritativeRoutinesService.updateDefinition('patient-self', created.id, { isActive: false });
        const activeOnly = await authoritative_routines_service_1.authoritativeRoutinesService.getDefinitions('patient-self', true);
        const allDefs = await authoritative_routines_service_1.authoritativeRoutinesService.getDefinitions('patient-self', false);
        strict_1.default.equal(activeOnly.length, 0);
        strict_1.default.equal(allDefs.length, 1);
        strict_1.default.equal(allDefs[0].is_active, false);
    }
    // 21. Occurrence sweep lifecycle: SCHEDULED -> ONGOING -> OVERDUE without mutating COMPLETED (Phase G)
    {
        state = createBaselineState();
        state.occurrences = [
            { id: 'occ-past', routine_id: 'rtn-1', patient_id: 'patient-self', scheduled_date: '2020-01-01', scheduled_time: '08:00', status: 'SCHEDULED' },
            { id: 'occ-later', routine_id: 'rtn-1', patient_id: 'patient-self', scheduled_date: '2020-01-02', scheduled_time: '08:00', status: 'SCHEDULED' },
            { id: 'occ-done', routine_id: 'rtn-1', patient_id: 'patient-self', scheduled_date: '2020-01-01', scheduled_time: '06:00', status: 'COMPLETED' },
            { id: 'occ-future', routine_id: 'rtn-1', patient_id: 'patient-self', scheduled_date: '2099-01-01', scheduled_time: '08:00', status: 'SCHEDULED' },
        ];
        await authoritative_routines_service_1.authoritativeRoutinesService.sweepOccurrenceStates('patient-self');
        const byId = Object.fromEntries(state.occurrences.map((o) => [o.id, o.status]));
        strict_1.default.equal(byId['occ-past'], 'OVERDUE', 'Earlier slot superseded by later arrived slot transitions SCHEDULED -> ONGOING -> OVERDUE');
        strict_1.default.equal(byId['occ-later'], 'ONGOING', 'Latest arrived slot transitions SCHEDULED -> ONGOING');
        strict_1.default.equal(byId['occ-done'], 'COMPLETED', 'Completed occurrence must never be altered');
        strict_1.default.equal(byId['occ-future'], 'SCHEDULED', 'Future occurrence remains SCHEDULED');
    }
    console.log('✅ All 21 routine authorization, strict validation, scheduling & lifecycle checks passed!');
}
runTests().catch((err) => {
    console.error('❌ Verification failed:', err);
    process.exit(1);
});
//# sourceMappingURL=test_routine_permissions_and_module.js.map