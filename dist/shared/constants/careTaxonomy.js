"use strict";
/**
 * SureStep — shared/constants/careTaxonomy.ts
 * Canonical identifiers and alias normalizers for caregiver roles, specializations,
 * capabilities, shift availability, transportation modes, support needs, and moderation.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.TRANSPORTATION_MODE_ALIASES = exports.CAPABILITY_ALIASES = exports.SHIFT_ALIASES = exports.SPECIALIZATION_ALIASES = exports.ROLE_ALIASES = exports.MARKETPLACE_REPORT_REASONS = exports.SUPPORT_NEEDS = exports.AVAILABILITY_STATUSES = exports.TRANSPORTATION_MODES = exports.CANONICAL_PROFESSIONAL_ROLES = void 0;
exports.normalizeRoleId = normalizeRoleId;
exports.normalizeTransportationMode = normalizeTransportationMode;
exports.normalizeWithAlias = normalizeWithAlias;
exports.expandFilterAliases = expandFilterAliases;
exports.CANONICAL_PROFESSIONAL_ROLES = [
    'DEMENTIA_SPECIALIST',
    'GERIATRIC_CAREGIVER',
    'NURSE_CLINICAL',
    'GENERAL_CAREGIVER',
    'PALLIATIVE_CARE',
    'COMPANION',
    'OTHER',
];
exports.TRANSPORTATION_MODES = [
    'OWN_VEHICLE',
    'PUBLIC_TRANSPORT',
    'NONE',
];
exports.AVAILABILITY_STATUSES = [
    'AVAILABLE',
    'LIMITED',
    'PAUSED',
];
exports.SUPPORT_NEEDS = [
    'memory_prompts',
    'mobility_aid',
    'sundowning_support',
    'wandering_risk',
    'daily_routines',
    'companionship',
    'meal_assistance',
    'overnight_monitoring',
    'post_hospital_recovery',
];
exports.MARKETPLACE_REPORT_REASONS = [
    'CONTAINS_CONTACT_INFO',
    'CONTAINS_PII_PHI',
    'SPAM_SCAM',
    'INAPPROPRIATE_CONTENT',
    'MISLEADING_CLAIMS',
    'OTHER',
];
exports.ROLE_ALIASES = {
    dementia_specialist: 'DEMENTIA_SPECIALIST',
    'dementia care specialist': 'DEMENTIA_SPECIALIST',
    geriatric_caregiver: 'GERIATRIC_CAREGIVER',
    'geriatric caregiver': 'GERIATRIC_CAREGIVER',
    nurse_clinical: 'NURSE_CLINICAL',
    'clinical nurse': 'NURSE_CLINICAL',
    'nursing & clinical assistant': 'NURSE_CLINICAL',
    nurse: 'NURSE_CLINICAL',
    general_caregiver: 'GENERAL_CAREGIVER',
    'general aide': 'GENERAL_CAREGIVER',
    'general home care aide': 'GENERAL_CAREGIVER',
    palliative_care: 'PALLIATIVE_CARE',
    'palliative caregiver': 'PALLIATIVE_CARE',
    'palliative & end-of-life care': 'PALLIATIVE_CARE',
    companion: 'COMPANION',
    'companion caregiver': 'COMPANION',
    other: 'OTHER',
    'other care professional': 'OTHER',
};
exports.SPECIALIZATION_ALIASES = {
    alzheimers: 'alzheimers',
    "alzheimer's": 'alzheimers',
    "alzheimer's disease": 'alzheimers',
    "alzheimer's care": 'alzheimers',
    vascular_dementia: 'vascular_dementia',
    'vascular dementia': 'vascular_dementia',
    lewy_body: 'lewy_body',
    'lewy body dementia': 'lewy_body',
    ftd: 'ftd',
    'frontotemporal dementia': 'ftd',
    'frontotemporal dementia (ftd)': 'ftd',
    mci: 'mci',
    'mild cognitive impairment': 'mci',
    'mild cognitive impairment (mci)': 'mci',
    parkinsons: 'parkinsons',
    "parkinson's": 'parkinsons',
    "parkinson's disease": 'parkinsons',
    post_stroke: 'post_stroke',
    'post-stroke care': 'post_stroke',
    'post-stroke recovery': 'post_stroke',
};
exports.SHIFT_ALIASES = {
    day_shift: 'DAY_SHIFT',
    'day shift': 'DAY_SHIFT',
    'day shifts': 'DAY_SHIFT',
    evening_shift: 'EVENING_SHIFT',
    'evening shift': 'EVENING_SHIFT',
    'evening shifts': 'EVENING_SHIFT',
    overnight: 'OVERNIGHT',
    'overnight care': 'OVERNIGHT',
    'night shift': 'OVERNIGHT',
    live_in: 'LIVE_IN',
    '24-hour / live-in': 'LIVE_IN',
    weekend: 'WEEKEND',
    'weekend only': 'WEEKEND',
    full_time: 'FULL_TIME',
    'full time': 'FULL_TIME',
    'full-time': 'FULL_TIME',
    part_time: 'PART_TIME',
    'part time': 'PART_TIME',
    'part-time': 'PART_TIME',
    respite: 'RESPITE',
    'respite / relief care': 'RESPITE',
    on_call: 'ON_CALL',
    'on-call emergency': 'ON_CALL',
    'emergency calls': 'ON_CALL',
};
exports.CAPABILITY_ALIASES = {
    hygiene_bathing: 'hygiene_bathing',
    'bathing & personal hygiene': 'hygiene_bathing',
    mobility_transfers: 'mobility_transfers',
    'mobility & transfers': 'mobility_transfers',
    'mobility support': 'mobility_transfers',
    'mobility assistance': 'mobility_transfers',
    medication_prompts: 'medication_prompts',
    'medication reminders': 'medication_prompts',
    'medication management': 'medication_prompts',
    'medication administration': 'medication_prompts',
    meal_prep_feeding: 'meal_prep_feeding',
    'meal prep & feeding': 'meal_prep_feeding',
    wandering_prevention: 'wandering_prevention',
    'wandering prevention & safety': 'wandering_prevention',
    behavioral_reassurance: 'behavioral_reassurance',
    'sundowning & agitation support': 'behavioral_reassurance',
    cognitive_stimulation: 'cognitive_stimulation',
    'companionship & memory games': 'cognitive_stimulation',
    bedridden_care: 'bedridden_care',
    'bedridden & pressure sore care': 'bedridden_care',
    'bedridden care': 'bedridden_care',
    incontinence_care: 'incontinence_care',
    'incontinence & toileting': 'incontinence_care',
    vitals_monitoring: 'vitals_monitoring',
    'vitals monitoring (bp/spo2)': 'vitals_monitoring',
};
exports.TRANSPORTATION_MODE_ALIASES = {
    own_vehicle: 'OWN_VEHICLE',
    'own vehicle': 'OWN_VEHICLE',
    public_transport: 'PUBLIC_TRANSPORT',
    'public transport': 'PUBLIC_TRANSPORT',
    none: 'NONE',
};
function normalizeRoleId(raw) {
    if (!raw || typeof raw !== 'string')
        return null;
    const trimmed = raw.trim();
    if (!trimmed)
        return null;
    return exports.ROLE_ALIASES[trimmed.toLowerCase()] ?? trimmed;
}
function normalizeTransportationMode(raw) {
    if (raw === undefined)
        return undefined;
    if (raw === null)
        return null;
    if (typeof raw !== 'string')
        return undefined;
    const trimmed = raw.trim();
    if (!trimmed)
        return null;
    return exports.TRANSPORTATION_MODE_ALIASES[trimmed.toLowerCase()];
}
function normalizeWithAlias(values, aliases) {
    if (!Array.isArray(values))
        return [];
    const out = [];
    const seen = new Set();
    for (const item of values) {
        if (typeof item !== 'string')
            continue;
        const trimmed = item.trim();
        if (!trimmed)
            continue;
        const normalized = aliases[trimmed.toLowerCase()] ?? trimmed;
        if (!seen.has(normalized)) {
            seen.add(normalized);
            out.push(normalized);
        }
    }
    return out;
}
/**
 * Expands filter inputs to include both normalized canonical IDs and raw/alias terms
 * so queries match both canonical rows and historical pre-CG-00 rows.
 */
function expandFilterAliases(values, aliases) {
    const expanded = new Set();
    for (const raw of values) {
        const trimmed = raw.trim();
        if (!trimmed)
            continue;
        expanded.add(trimmed);
        const canonical = aliases[trimmed.toLowerCase()];
        if (canonical) {
            expanded.add(canonical);
            for (const [aliasKey, target] of Object.entries(aliases)) {
                if (target === canonical)
                    expanded.add(aliasKey);
            }
        }
    }
    return Array.from(expanded);
}
//# sourceMappingURL=careTaxonomy.js.map