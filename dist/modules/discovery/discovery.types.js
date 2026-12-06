"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DiscoveryQuerySchema = void 0;
const zod_1 = require("zod");
const careTaxonomy_1 = require("../../shared/constants/careTaxonomy");
// ─── Query Validation Schema ──────────────────────────────────────────────────
exports.DiscoveryQuerySchema = zod_1.z.object({
    search: zod_1.z.string().trim().max(100).optional(),
    query: zod_1.z.string().trim().max(100).optional(),
    role: zod_1.z.string().trim().max(50).optional(),
    professionalRole: zod_1.z.string().trim().max(50).optional(),
    dementiaExperience: zod_1.z
        .enum(['true', 'false', '1', '0'])
        .transform((val) => val === 'true' || val === '1')
        .optional(),
    minExperienceYears: zod_1.z.coerce.number().int().min(0).max(60).optional(),
    capabilities: zod_1.z
        .union([zod_1.z.string(), zod_1.z.array(zod_1.z.string())])
        .transform((val) => (Array.isArray(val) ? val : val.split(',').map((s) => s.trim()).filter(Boolean)))
        .optional(),
    specializations: zod_1.z
        .union([zod_1.z.string(), zod_1.z.array(zod_1.z.string())])
        .transform((val) => (Array.isArray(val) ? val : val.split(',').map((s) => s.trim()).filter(Boolean)))
        .optional(),
    languages: zod_1.z
        .union([zod_1.z.string(), zod_1.z.array(zod_1.z.string())])
        .transform((val) => (Array.isArray(val) ? val : val.split(',').map((s) => s.trim()).filter(Boolean)))
        .optional(),
    availability: zod_1.z
        .union([zod_1.z.string(), zod_1.z.array(zod_1.z.string())])
        .transform((val) => (Array.isArray(val) ? val : val.split(',').map((s) => s.trim()).filter(Boolean)))
        .optional(),
    dayOfWeek: zod_1.z
        .union([zod_1.z.string(), zod_1.z.array(zod_1.z.union([zod_1.z.string(), zod_1.z.number()]))])
        .transform((val) => {
        const arr = Array.isArray(val) ? val : val.split(',');
        return arr.map((x) => Number(String(x).trim())).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
    })
        .optional(),
    transportationMode: zod_1.z.enum(careTaxonomy_1.TRANSPORTATION_MODES).optional(),
    availabilityStatus: zod_1.z.enum(['AVAILABLE', 'LIMITED']).optional(),
    rateType: zod_1.z.enum(['HOURLY', 'DAILY']).optional(),
    city: zod_1.z.string().trim().max(100).optional(),
    maxHourlyRate: zod_1.z.coerce.number().finite().positive().max(100000).optional(),
    maxDailyRate: zod_1.z.coerce.number().finite().positive().max(100000).optional(),
    targetPatientId: zod_1.z.string().uuid().optional(),
    page: zod_1.z.coerce.number().int().min(1).default(1),
    limit: zod_1.z.coerce.number().int().min(1).max(50).default(20),
    sortBy: zod_1.z.enum(['newest', 'experience', 'price_asc', 'price_desc']).default('newest'),
    sortOrder: zod_1.z.enum(['asc', 'desc']).optional(),
});
//# sourceMappingURL=discovery.types.js.map