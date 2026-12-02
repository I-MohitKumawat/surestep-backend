"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const authenticate_1 = require("../../shared/middleware/authenticate");
const requireRelationship_1 = require("../../shared/middleware/requireRelationship");
const response_1 = require("../../shared/utils/response");
const AppError_1 = require("../../shared/errors/AppError");
const config_1 = __importDefault(require("../../db/config"));
const router = (0, express_1.Router)();
router.use(authenticate_1.authenticate);
// ─── Family Digest ────────────────────────────────────────────────────────────
router.get('/family-digest/patient/:patientId', (0, authenticate_1.requireRoles)('FAMILY'), (0, requireRelationship_1.requireRelationship)('patientId'), (0, response_1.asyncHandler)(async (req, res) => {
    const { patientId } = req.params;
    const [state, occurrences, lastAlert, recentSession] = await Promise.all([
        config_1.default.query('SELECT * FROM patient_states WHERE patient_id = $1', [patientId]),
        config_1.default.query(`SELECT status, COUNT(*) as count FROM routine_occurrences
         WHERE patient_id = $1 AND scheduled_date = CURRENT_DATE GROUP BY status`, [patientId]),
        config_1.default.query(`SELECT sa.*, sz.name AS zone_name
         FROM safety_alerts sa
         LEFT JOIN safe_zones sz ON sz.id = sa.safe_zone_id
         WHERE sa.patient_id = $1
         ORDER BY sa.triggered_at DESC LIMIT 1`, [patientId]),
        config_1.default.query(`SELECT ca.* FROM cognitive_assessments ca WHERE patient_id = $1 ORDER BY period_start DESC LIMIT 1`, [patientId]),
    ]);
    const taskSummary = Object.fromEntries(occurrences.rows.map((r) => [r.status.toLowerCase(), parseInt(r.count)]));
    const rawLastAlert = lastAlert.rows[0] ?? null;
    let safeLastAlert = rawLastAlert;
    if (rawLastAlert) {
        const { authoritativeSafetyService } = await Promise.resolve().then(() => __importStar(require('../alerts/authoritative-safety.service')));
        const [sanitized] = await authoritativeSafetyService.sanitizeAlertsForActor([rawLastAlert], {
            id: req.user.id,
            role: req.user.role,
        });
        safeLastAlert = sanitized ?? null;
    }
    (0, response_1.ok)(res, {
        digest: {
            patient_state: state.rows[0] ?? null,
            today_tasks: taskSummary,
            last_alert: safeLastAlert,
            latest_assessment: recentSession.rows[0] ?? null,
        },
    });
}));
// ─── Caregiver Weekly Summary (Deprecated legacy clinical telemetry route) ─────
router.get('/caregiver-summary/patient/:patientId', (0, authenticate_1.requireRoles)('CAREGIVER'), (0, requireRelationship_1.requireRelationship)('patientId', ['CAREGIVER']), (0, response_1.asyncHandler)(async (_req, _res) => {
    throw new AppError_1.AppError('ENDPOINT_DEPRECATED', 'Legacy cognitive/clinical caregiver summary endpoint is disabled. Historical data remains preserved.', 410);
}));
// ─── Clinical Export (Disabled — exposed raw PII and retired clinical scores) ─
router.get('/clinical-export/patient/:patientId', (0, authenticate_1.requireRoles)('FAMILY'), (0, requireRelationship_1.requireRelationship)('patientId', ['GUARDIAN']), (0, response_1.asyncHandler)(async (_req, _res) => {
    throw new AppError_1.AppError('ENDPOINT_DEPRECATED', 'Legacy clinical export endpoint is disabled. Historical data remains preserved.', 410);
}));
exports.default = router;
//# sourceMappingURL=reports.router.js.map