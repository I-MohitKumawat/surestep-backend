"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.patientMediaAssets = exports.activityAttempts = exports.memoryViewMarkers = exports.memories = exports.safetyAlertResponses = exports.safetyAlerts = exports.locationObservations = exports.safeZoneMonitors = exports.safeZones = exports.routineCompletions = exports.routineOccurrences = exports.routineDefinitions = exports.patientAssignments = exports.caregiverRelationships = exports.patientCapabilityAuditLogs = exports.circleJoinRequests = exports.circleInvitations = exports.patientCircleAssociations = exports.circlePermissions = exports.careCircleMembers = exports.careCircles = exports.notificationLogs = exports.careRequests = exports.familyProfiles = exports.caregiverProfiles = exports.patientProfiles = exports.deviceRegistry = exports.users = void 0;
const drizzle_orm_1 = require("drizzle-orm");
const pg_core_1 = require("drizzle-orm/pg-core");
const bytea = (0, pg_core_1.customType)({
    dataType() {
        return 'bytea';
    },
});
// ─── Users ───────────────────────────────────────────────────────────────────
exports.users = (0, pg_core_1.pgTable)('users', {
    id: (0, pg_core_1.uuid)('id').defaultRandom().primaryKey(),
    firebaseUid: (0, pg_core_1.varchar)('firebase_uid', { length: 200 }).notNull().unique(),
    email: (0, pg_core_1.varchar)('email', { length: 255 }).unique(),
    phone: (0, pg_core_1.varchar)('phone', { length: 20 }).unique(),
    name: (0, pg_core_1.varchar)('name', { length: 100 }).notNull(),
    role: (0, pg_core_1.varchar)('role', { length: 20 }).notNull(),
    dateOfBirth: (0, pg_core_1.date)('date_of_birth'),
    gender: (0, pg_core_1.varchar)('gender', { length: 20 }),
    preferredLanguage: (0, pg_core_1.varchar)('preferred_language', { length: 10 }).notNull().default('en'),
    city: (0, pg_core_1.varchar)('city', { length: 100 }),
    photoUrl: (0, pg_core_1.text)('photo_url'),
    isActive: (0, pg_core_1.boolean)('is_active').notNull().default(true),
    onboardingComplete: (0, pg_core_1.boolean)('onboarding_complete').notNull().default(false),
    createdAt: (0, pg_core_1.timestamp)('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: (0, pg_core_1.timestamp)('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: (0, pg_core_1.timestamp)('deleted_at', { withTimezone: true }),
});
// ─── Device Registry ─────────────────────────────────────────────────────────
exports.deviceRegistry = (0, pg_core_1.pgTable)('device_registry', {
    id: (0, pg_core_1.uuid)('id').defaultRandom().primaryKey(),
    userId: (0, pg_core_1.uuid)('user_id').notNull().references(() => exports.users.id, { onDelete: 'cascade' }),
    deviceType: (0, pg_core_1.varchar)('device_type', { length: 30 }).notNull(),
    deviceToken: (0, pg_core_1.text)('device_token').notNull(),
    deviceId: (0, pg_core_1.varchar)('device_id', { length: 200 }),
    deviceName: (0, pg_core_1.varchar)('device_name', { length: 100 }),
    osVersion: (0, pg_core_1.varchar)('os_version', { length: 20 }),
    appVersion: (0, pg_core_1.varchar)('app_version', { length: 20 }),
    isPrimary: (0, pg_core_1.boolean)('is_primary').notNull().default(false),
    lastSeenAt: (0, pg_core_1.timestamp)('last_seen_at', { withTimezone: true }),
    createdAt: (0, pg_core_1.timestamp)('created_at', { withTimezone: true }).notNull().defaultNow(),
});
// ─── Patient Profiles ────────────────────────────────────────────────────────
exports.patientProfiles = (0, pg_core_1.pgTable)('patient_profiles', {
    userId: (0, pg_core_1.uuid)('user_id').primaryKey().references(() => exports.users.id, { onDelete: 'cascade' }),
    emergencyContactName: (0, pg_core_1.varchar)('emergency_contact_name', { length: 100 }),
    emergencyContactPhone: (0, pg_core_1.varchar)('emergency_contact_phone', { length: 20 }),
    diagnosis: (0, pg_core_1.varchar)('diagnosis', { length: 100 }),
    diagnosisDate: (0, pg_core_1.date)('diagnosis_date'),
    takesMedication: (0, pg_core_1.boolean)('takes_medication'),
    medications: (0, pg_core_1.jsonb)('medications').notNull().default([]),
    knownTriggers: (0, pg_core_1.text)('known_triggers').array().notNull().default([]),
    comfortItems: (0, pg_core_1.text)('comfort_items').array().notNull().default([]),
    favouriteSongs: (0, pg_core_1.jsonb)('favourite_songs').notNull().default([]),
    cognitiveBaselineDate: (0, pg_core_1.date)('cognitive_baseline_date'),
    nimhansPatientId: (0, pg_core_1.varchar)('nimhans_patient_id', { length: 50 }),
    severityLevel: (0, pg_core_1.varchar)('severity_level', { length: 30 }),
    emergencyContactRelation: (0, pg_core_1.varchar)('emergency_contact_relation', { length: 50 }),
    livingArrangement: (0, pg_core_1.varchar)('living_arrangement', { length: 50 }),
    careNeeds: (0, pg_core_1.text)('care_needs').array().notNull().default([]),
    safetyConcerns: (0, pg_core_1.text)('safety_concerns').array().notNull().default([]),
    communicationPreferences: (0, pg_core_1.text)('communication_preferences').array().notNull().default([]),
    otherConditions: (0, pg_core_1.text)('other_conditions').array().notNull().default([]),
    onboardingSource: (0, pg_core_1.varchar)('onboarding_source', { length: 30 }).notNull().default('SELF'),
    careMode: (0, pg_core_1.varchar)('care_mode', { length: 20 }).notNull().default('SELF'),
    canManageOwnRoutines: (0, pg_core_1.boolean)('can_manage_own_routines').notNull().default(true),
    canFindCaregivers: (0, pg_core_1.boolean)('can_find_caregivers').notNull().default(true),
    locationSharingEnabled: (0, pg_core_1.boolean)('location_sharing_enabled').notNull().default(true),
    emergencyContactUserId: (0, pg_core_1.uuid)('emergency_contact_user_id').references(() => exports.users.id, { onDelete: 'set null' }),
    emergencyContactStatus: (0, pg_core_1.varchar)('emergency_contact_status', { length: 30 }).notNull().default('UNLINKED'),
    updatedAt: (0, pg_core_1.timestamp)('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
// ─── Caregiver Profiles ──────────────────────────────────────────────────────
exports.caregiverProfiles = (0, pg_core_1.pgTable)('caregiver_profiles', {
    userId: (0, pg_core_1.uuid)('user_id').primaryKey().references(() => exports.users.id, { onDelete: 'cascade' }),
    yearsOfExperience: (0, pg_core_1.integer)('years_of_experience').notNull().default(0),
    specializations: (0, pg_core_1.text)('specializations').array().notNull().default([]),
    languagesSpoken: (0, pg_core_1.text)('languages_spoken').array().notNull().default([]),
    availabilityTypes: (0, pg_core_1.text)('availability_types').array().notNull().default([]),
    serviceRadiusKm: (0, pg_core_1.integer)('service_radius_km').notNull().default(10),
    maxPatients: (0, pg_core_1.integer)('max_patients').notNull().default(3),
    hourlyRate: (0, pg_core_1.numeric)('hourly_rate', { precision: 10, scale: 2 }),
    dailyRate: (0, pg_core_1.numeric)('daily_rate', { precision: 10, scale: 2 }),
    bio: (0, pg_core_1.text)('bio'),
    isVerified: (0, pg_core_1.boolean)('is_verified').notNull().default(false),
    verificationMethod: (0, pg_core_1.varchar)('verification_method', { length: 50 }),
    verificationDate: (0, pg_core_1.date)('verification_date'),
    rating: (0, pg_core_1.numeric)('rating', { precision: 3, scale: 2 }),
    ratingCount: (0, pg_core_1.integer)('rating_count').notNull().default(0),
    isDiscoverable: (0, pg_core_1.boolean)('is_discoverable').notNull().default(true),
    professionalRole: (0, pg_core_1.varchar)('professional_role', { length: 50 }),
    dementiaExperienceYears: (0, pg_core_1.integer)('dementia_experience_years').notNull().default(0),
    careCapabilities: (0, pg_core_1.text)('care_capabilities').array().notNull().default([]),
    qualifications: (0, pg_core_1.jsonb)('qualifications').notNull().default([]),
    hasDementiaTraining: (0, pg_core_1.boolean)('has_dementia_training').notNull().default(false),
    serviceCity: (0, pg_core_1.varchar)('service_city', { length: 100 }),
    verificationStatus: (0, pg_core_1.varchar)('verification_status', { length: 30 }).notNull().default('UNVERIFIED'),
    verificationNotes: (0, pg_core_1.text)('verification_notes'),
    updatedAt: (0, pg_core_1.timestamp)('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
// ─── Family Profiles ─────────────────────────────────────────────────────────
exports.familyProfiles = (0, pg_core_1.pgTable)('family_profiles', {
    userId: (0, pg_core_1.uuid)('user_id').primaryKey().references(() => exports.users.id, { onDelete: 'cascade' }),
    notificationDigestEnabled: (0, pg_core_1.boolean)('notification_digest_enabled').notNull().default(true),
    digestFrequency: (0, pg_core_1.varchar)('digest_frequency', { length: 20 }).notNull().default('DAILY'),
    whatsappNumber: (0, pg_core_1.varchar)('whatsapp_number', { length: 20 }),
    relationLabel: (0, pg_core_1.varchar)('relation_label', { length: 50 }),
    avatarUrl: (0, pg_core_1.text)('avatar_url'),
    notifyOnBreach: (0, pg_core_1.boolean)('notify_on_breach').notNull().default(true),
    notifyOnMissedCritical: (0, pg_core_1.boolean)('notify_on_missed_critical').notNull().default(true),
    notifyOnSos: (0, pg_core_1.boolean)('notify_on_sos').notNull().default(true),
    notifyOnDailyDigest: (0, pg_core_1.boolean)('notify_on_daily_digest').notNull().default(true),
    proximity: (0, pg_core_1.varchar)('proximity', { length: 50 }),
    involvementInterests: (0, pg_core_1.text)('involvement_interests').array().notNull().default([]),
    updatedAt: (0, pg_core_1.timestamp)('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
// ─── Care Requests ───────────────────────────────────────────────────────────
exports.careRequests = (0, pg_core_1.pgTable)('care_requests', {
    id: (0, pg_core_1.uuid)('id').defaultRandom().primaryKey(),
    patientId: (0, pg_core_1.uuid)('patient_id').notNull().references(() => exports.users.id),
    requesterId: (0, pg_core_1.uuid)('requester_id').notNull().references(() => exports.users.id),
    caregiverId: (0, pg_core_1.uuid)('caregiver_id').notNull().references(() => exports.users.id),
    status: (0, pg_core_1.varchar)('status', { length: 20 }).notNull().default('PENDING'),
    scheduleType: (0, pg_core_1.varchar)('schedule_type', { length: 20 }).notNull(),
    requestedShifts: (0, pg_core_1.text)('requested_shifts').array(),
    daysOfWeek: (0, pg_core_1.integer)('days_of_week').array(),
    startDate: (0, pg_core_1.date)('start_date').notNull(),
    endDate: (0, pg_core_1.date)('end_date'),
    requestedCapabilities: (0, pg_core_1.text)('requested_capabilities').array().notNull().default([]),
    proposedRateType: (0, pg_core_1.varchar)('proposed_rate_type', { length: 10 }).notNull(),
    proposedRateInr: (0, pg_core_1.numeric)('proposed_rate_inr', { precision: 10, scale: 2 }).notNull(),
    careContextNotes: (0, pg_core_1.varchar)('care_context_notes', { length: 1000 }),
    declineReason: (0, pg_core_1.varchar)('decline_reason', { length: 50 }),
    withdrawReason: (0, pg_core_1.varchar)('withdraw_reason', { length: 50 }),
    responseNotes: (0, pg_core_1.varchar)('response_notes', { length: 500 }),
    createdAt: (0, pg_core_1.timestamp)('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: (0, pg_core_1.timestamp)('updated_at', { withTimezone: true }).notNull().defaultNow(),
    respondedAt: (0, pg_core_1.timestamp)('responded_at', { withTimezone: true }),
    expiresAt: (0, pg_core_1.timestamp)('expires_at', { withTimezone: true }).notNull().default((0, drizzle_orm_1.sql) `NOW() + INTERVAL '72 hours'`),
});
// ─── Notification Logs ───────────────────────────────────────────────────────
exports.notificationLogs = (0, pg_core_1.pgTable)('notification_logs', {
    id: (0, pg_core_1.uuid)('id').defaultRandom().primaryKey(),
    userId: (0, pg_core_1.uuid)('user_id').notNull().references(() => exports.users.id, { onDelete: 'cascade' }),
    alertId: (0, pg_core_1.uuid)('alert_id'),
    channel: (0, pg_core_1.varchar)('channel', { length: 20 }).notNull(),
    recipientRole: (0, pg_core_1.varchar)('recipient_role', { length: 20 }),
    patientId: (0, pg_core_1.uuid)('patient_id').references(() => exports.users.id, { onDelete: 'set null' }),
    notificationType: (0, pg_core_1.varchar)('notification_type', { length: 50 }),
    priority: (0, pg_core_1.varchar)('priority', { length: 20 }).default('MEDIUM'),
    actionLink: (0, pg_core_1.text)('action_link'),
    title: (0, pg_core_1.varchar)('title', { length: 200 }),
    body: (0, pg_core_1.text)('body'),
    delivered: (0, pg_core_1.boolean)('delivered').notNull().default(false),
    opened: (0, pg_core_1.boolean)('opened').notNull().default(false),
    deliveredAt: (0, pg_core_1.timestamp)('delivered_at', { withTimezone: true }),
    openedAt: (0, pg_core_1.timestamp)('opened_at', { withTimezone: true }),
    errorMessage: (0, pg_core_1.text)('error_message'),
    isRead: (0, pg_core_1.boolean)('is_read').notNull().default(false),
    readAt: (0, pg_core_1.timestamp)('read_at', { withTimezone: true }),
    payload: (0, pg_core_1.jsonb)('payload').notNull().default({}),
    isTest: (0, pg_core_1.boolean)('is_test').notNull().default(false),
    createdAt: (0, pg_core_1.timestamp)('created_at', { withTimezone: true }).notNull().defaultNow(),
});
// ─── Care Circles (Phase 1 Domain Foundation) ─────────────────────────────────
exports.careCircles = (0, pg_core_1.pgTable)('care_circles', {
    id: (0, pg_core_1.uuid)('id').defaultRandom().primaryKey(),
    name: (0, pg_core_1.varchar)('name', { length: 100 }).notNull(),
    ownerId: (0, pg_core_1.uuid)('owner_id').notNull().references(() => exports.users.id, { onDelete: 'restrict' }),
    createdAt: (0, pg_core_1.timestamp)('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: (0, pg_core_1.timestamp)('updated_at', { withTimezone: true }).notNull().defaultNow(),
    terminatedAt: (0, pg_core_1.timestamp)('terminated_at', { withTimezone: true }),
});
exports.careCircleMembers = (0, pg_core_1.pgTable)('care_circle_members', {
    id: (0, pg_core_1.uuid)('id').defaultRandom().primaryKey(),
    circleId: (0, pg_core_1.uuid)('circle_id').notNull().references(() => exports.careCircles.id, { onDelete: 'cascade' }),
    userId: (0, pg_core_1.uuid)('user_id').notNull().references(() => exports.users.id, { onDelete: 'restrict' }),
    roleInCircle: (0, pg_core_1.varchar)('role_in_circle', { length: 20 }).notNull(),
    joinedAt: (0, pg_core_1.timestamp)('joined_at', { withTimezone: true }).notNull().defaultNow(),
});
exports.circlePermissions = (0, pg_core_1.pgTable)('circle_permissions', {
    id: (0, pg_core_1.uuid)('id').defaultRandom().primaryKey(),
    memberId: (0, pg_core_1.uuid)('member_id').notNull().references(() => exports.careCircleMembers.id, { onDelete: 'cascade' }),
    permissionName: (0, pg_core_1.varchar)('permission_name', { length: 64 }).notNull(),
    patientId: (0, pg_core_1.uuid)('patient_id').references(() => exports.users.id, { onDelete: 'cascade' }),
    grantedBy: (0, pg_core_1.uuid)('granted_by').notNull().references(() => exports.users.id, { onDelete: 'restrict' }),
    grantedAt: (0, pg_core_1.timestamp)('granted_at', { withTimezone: true }).notNull().defaultNow(),
});
exports.patientCircleAssociations = (0, pg_core_1.pgTable)('patient_circle_associations', {
    id: (0, pg_core_1.uuid)('id').defaultRandom().primaryKey(),
    circleId: (0, pg_core_1.uuid)('circle_id').notNull().references(() => exports.careCircles.id, { onDelete: 'cascade' }),
    patientId: (0, pg_core_1.uuid)('patient_id').notNull().references(() => exports.users.id, { onDelete: 'restrict' }),
    associatedAt: (0, pg_core_1.timestamp)('associated_at', { withTimezone: true }).notNull().defaultNow(),
    associatedBy: (0, pg_core_1.uuid)('associated_by').notNull().references(() => exports.users.id, { onDelete: 'restrict' }),
});
exports.circleInvitations = (0, pg_core_1.pgTable)('circle_invitations', {
    id: (0, pg_core_1.uuid)('id').defaultRandom().primaryKey(),
    circleId: (0, pg_core_1.uuid)('circle_id').notNull().references(() => exports.careCircles.id, { onDelete: 'cascade' }),
    code: (0, pg_core_1.varchar)('code', { length: 6 }).notNull().unique(),
    createdBy: (0, pg_core_1.uuid)('created_by').notNull().references(() => exports.users.id, { onDelete: 'restrict' }),
    status: (0, pg_core_1.varchar)('status', { length: 20 }).notNull().default('ACTIVE'),
    expiresAt: (0, pg_core_1.timestamp)('expires_at', { withTimezone: true }).notNull(),
    usedAt: (0, pg_core_1.timestamp)('used_at', { withTimezone: true }),
    createdAt: (0, pg_core_1.timestamp)('created_at', { withTimezone: true }).notNull().defaultNow(),
});
exports.circleJoinRequests = (0, pg_core_1.pgTable)('circle_join_requests', {
    id: (0, pg_core_1.uuid)('id').defaultRandom().primaryKey(),
    circleId: (0, pg_core_1.uuid)('circle_id').notNull().references(() => exports.careCircles.id, { onDelete: 'cascade' }),
    userId: (0, pg_core_1.uuid)('user_id').notNull().references(() => exports.users.id, { onDelete: 'restrict' }),
    invitationId: (0, pg_core_1.uuid)('invitation_id').notNull().references(() => exports.circleInvitations.id, { onDelete: 'restrict' }),
    status: (0, pg_core_1.varchar)('status', { length: 20 }).notNull().default('PENDING'),
    requestedManageOwnRoutines: (0, pg_core_1.boolean)('requested_manage_own_routines'),
    requestedFindCaregivers: (0, pg_core_1.boolean)('requested_find_caregivers'),
    reviewedBy: (0, pg_core_1.uuid)('reviewed_by').references(() => exports.users.id, { onDelete: 'restrict' }),
    reviewedAt: (0, pg_core_1.timestamp)('reviewed_at', { withTimezone: true }),
    createdAt: (0, pg_core_1.timestamp)('created_at', { withTimezone: true }).notNull().defaultNow(),
});
exports.patientCapabilityAuditLogs = (0, pg_core_1.pgTable)('patient_capability_audit_logs', {
    id: (0, pg_core_1.uuid)('id').defaultRandom().primaryKey(),
    patientId: (0, pg_core_1.uuid)('patient_id').notNull().references(() => exports.users.id, { onDelete: 'cascade' }),
    changedBy: (0, pg_core_1.uuid)('changed_by').references(() => exports.users.id, { onDelete: 'set null' }),
    source: (0, pg_core_1.varchar)('source', { length: 50 }).notNull(),
    circleId: (0, pg_core_1.uuid)('circle_id').references(() => exports.careCircles.id, { onDelete: 'set null' }),
    careMode: (0, pg_core_1.varchar)('care_mode', { length: 20 }).notNull(),
    canManageOwnRoutines: (0, pg_core_1.boolean)('can_manage_own_routines').notNull(),
    canFindCaregivers: (0, pg_core_1.boolean)('can_find_caregivers').notNull(),
    locationSharingEnabled: (0, pg_core_1.boolean)('location_sharing_enabled').notNull(),
    createdAt: (0, pg_core_1.timestamp)('created_at', { withTimezone: true }).notNull().defaultNow(),
});
exports.caregiverRelationships = (0, pg_core_1.pgTable)('caregiver_relationships', {
    id: (0, pg_core_1.uuid)('id').defaultRandom().primaryKey(),
    circleId: (0, pg_core_1.uuid)('circle_id').notNull().references(() => exports.careCircles.id, { onDelete: 'restrict' }),
    caregiverId: (0, pg_core_1.uuid)('caregiver_id').notNull().references(() => exports.users.id, { onDelete: 'restrict' }),
    status: (0, pg_core_1.varchar)('status', { length: 30 }).notNull().default('RELATIONSHIP_ESTABLISHED'),
    noticeStartedAt: (0, pg_core_1.timestamp)('notice_started_at', { withTimezone: true }),
    noticeExpiresAt: (0, pg_core_1.timestamp)('notice_expires_at', { withTimezone: true }),
    terminationReason: (0, pg_core_1.varchar)('termination_reason', { length: 64 }),
    terminationNotes: (0, pg_core_1.text)('termination_notes'),
    endedAt: (0, pg_core_1.timestamp)('ended_at', { withTimezone: true }),
    createdAt: (0, pg_core_1.timestamp)('created_at', { withTimezone: true }).notNull().defaultNow(),
});
exports.patientAssignments = (0, pg_core_1.pgTable)('patient_assignments', {
    id: (0, pg_core_1.uuid)('id').defaultRandom().primaryKey(),
    relationshipId: (0, pg_core_1.uuid)('relationship_id').notNull().references(() => exports.caregiverRelationships.id, { onDelete: 'cascade' }),
    patientId: (0, pg_core_1.uuid)('patient_id').notNull().references(() => exports.users.id, { onDelete: 'restrict' }),
    assignedBy: (0, pg_core_1.uuid)('assigned_by').notNull().references(() => exports.users.id, { onDelete: 'restrict' }),
    assignedAt: (0, pg_core_1.timestamp)('assigned_at', { withTimezone: true }).notNull().defaultNow(),
    isActive: (0, pg_core_1.boolean)('is_active').notNull().default(true),
});
// ─── Routine Subsystem (Migration 019 / TARGET_ARCHITECTURE §3.4) ────────────
exports.routineDefinitions = (0, pg_core_1.pgTable)('routine_definitions', {
    id: (0, pg_core_1.uuid)('id').defaultRandom().primaryKey(),
    patientId: (0, pg_core_1.uuid)('patient_id').notNull().references(() => exports.users.id, { onDelete: 'restrict' }),
    title: (0, pg_core_1.varchar)('title', { length: 150 }).notNull(),
    category: (0, pg_core_1.varchar)('category', { length: 30 }).notNull(),
    description: (0, pg_core_1.text)('description'),
    instructions: (0, pg_core_1.jsonb)('instructions'),
    notes: (0, pg_core_1.text)('notes'),
    schedulePattern: (0, pg_core_1.jsonb)('schedule_pattern').notNull().default({}),
    isActive: (0, pg_core_1.boolean)('is_active').notNull().default(true),
    createdBy: (0, pg_core_1.uuid)('created_by').notNull().references(() => exports.users.id, { onDelete: 'restrict' }),
    createdAt: (0, pg_core_1.timestamp)('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: (0, pg_core_1.timestamp)('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
exports.routineOccurrences = (0, pg_core_1.pgTable)('routine_occurrences', {
    id: (0, pg_core_1.uuid)('id').defaultRandom().primaryKey(),
    routineId: (0, pg_core_1.uuid)('routine_id').notNull().references(() => exports.routineDefinitions.id, { onDelete: 'cascade' }),
    patientId: (0, pg_core_1.uuid)('patient_id').notNull().references(() => exports.users.id, { onDelete: 'restrict' }),
    scheduledDate: (0, pg_core_1.date)('scheduled_date').notNull(),
    scheduledTime: (0, pg_core_1.time)('scheduled_time').notNull(),
    status: (0, pg_core_1.varchar)('status', { length: 20 }).notNull().default('SCHEDULED'),
    startedAt: (0, pg_core_1.timestamp)('started_at', { withTimezone: true }),
    completedAt: (0, pg_core_1.timestamp)('completed_at', { withTimezone: true }),
    createdAt: (0, pg_core_1.timestamp)('created_at', { withTimezone: true }).notNull().defaultNow(),
});
exports.routineCompletions = (0, pg_core_1.pgTable)('routine_completions', {
    id: (0, pg_core_1.uuid)('id').defaultRandom().primaryKey(),
    occurrenceId: (0, pg_core_1.uuid)('occurrence_id').notNull().references(() => exports.routineOccurrences.id, { onDelete: 'cascade' }),
    completedBy: (0, pg_core_1.uuid)('completed_by').notNull().references(() => exports.users.id, { onDelete: 'restrict' }),
    completionSource: (0, pg_core_1.varchar)('completion_source', { length: 30 }).notNull(),
    notes: (0, pg_core_1.text)('notes'),
    completedAt: (0, pg_core_1.timestamp)('completed_at', { withTimezone: true }).notNull().defaultNow(),
});
// ─── Location & Safe Zone Subsystem (TARGET_ARCHITECTURE §3.5) ────────────────
exports.safeZones = (0, pg_core_1.pgTable)('safe_zones', {
    id: (0, pg_core_1.uuid)('id').defaultRandom().primaryKey(),
    circleId: (0, pg_core_1.uuid)('circle_id').notNull().references(() => exports.careCircles.id, { onDelete: 'cascade' }),
    name: (0, pg_core_1.varchar)('name', { length: 100 }).notNull(),
    centerLat: (0, pg_core_1.doublePrecision)('center_lat').notNull(),
    centerLng: (0, pg_core_1.doublePrecision)('center_lng').notNull(),
    radiusMeters: (0, pg_core_1.integer)('radius_meters').notNull(),
    isActive: (0, pg_core_1.boolean)('is_active').notNull().default(true),
    createdBy: (0, pg_core_1.uuid)('created_by').notNull().references(() => exports.users.id, { onDelete: 'restrict' }),
    createdAt: (0, pg_core_1.timestamp)('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: (0, pg_core_1.timestamp)('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
exports.safeZoneMonitors = (0, pg_core_1.pgTable)('safe_zone_monitors', {
    id: (0, pg_core_1.uuid)('id').defaultRandom().primaryKey(),
    safeZoneId: (0, pg_core_1.uuid)('safe_zone_id').notNull().references(() => exports.safeZones.id, { onDelete: 'cascade' }),
    patientId: (0, pg_core_1.uuid)('patient_id').notNull().references(() => exports.users.id, { onDelete: 'restrict' }),
    attachedAt: (0, pg_core_1.timestamp)('attached_at', { withTimezone: true }).notNull().defaultNow(),
});
exports.locationObservations = (0, pg_core_1.pgTable)('location_observations', {
    id: (0, pg_core_1.uuid)('id').defaultRandom().primaryKey(),
    patientId: (0, pg_core_1.uuid)('patient_id').notNull().references(() => exports.users.id, { onDelete: 'restrict' }),
    lat: (0, pg_core_1.doublePrecision)('lat').notNull(),
    lng: (0, pg_core_1.doublePrecision)('lng').notNull(),
    accuracyMeters: (0, pg_core_1.doublePrecision)('accuracy_meters').notNull(),
    altitudeMeters: (0, pg_core_1.doublePrecision)('altitude_meters'),
    batteryPct: (0, pg_core_1.integer)('battery_pct'),
    isCharging: (0, pg_core_1.boolean)('is_charging').notNull().default(false),
    recordedAt: (0, pg_core_1.timestamp)('recorded_at', { withTimezone: true }).notNull(),
    receivedAt: (0, pg_core_1.timestamp)('received_at', { withTimezone: true }).notNull().defaultNow(),
});
// ─── Safety & Alert Subsystem (TARGET_ARCHITECTURE §3.6) ──────────────────────
exports.safetyAlerts = (0, pg_core_1.pgTable)('safety_alerts', {
    id: (0, pg_core_1.uuid)('id').defaultRandom().primaryKey(),
    circleId: (0, pg_core_1.uuid)('circle_id').notNull().references(() => exports.careCircles.id, { onDelete: 'cascade' }),
    patientId: (0, pg_core_1.uuid)('patient_id').notNull().references(() => exports.users.id, { onDelete: 'restrict' }),
    alertType: (0, pg_core_1.varchar)('alert_type', { length: 30 }).notNull(),
    status: (0, pg_core_1.varchar)('status', { length: 20 }).notNull().default('TRIGGERED'),
    triggerLat: (0, pg_core_1.doublePrecision)('trigger_lat'),
    triggerLng: (0, pg_core_1.doublePrecision)('trigger_lng'),
    safeZoneId: (0, pg_core_1.uuid)('safe_zone_id').references(() => exports.safeZones.id, { onDelete: 'set null' }),
    dedupKey: (0, pg_core_1.varchar)('dedup_key', { length: 128 }).notNull().unique(),
    triggeredAt: (0, pg_core_1.timestamp)('triggered_at', { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: (0, pg_core_1.timestamp)('resolved_at', { withTimezone: true }),
    resolvedBy: (0, pg_core_1.uuid)('resolved_by').references(() => exports.users.id, { onDelete: 'restrict' }),
});
exports.safetyAlertResponses = (0, pg_core_1.pgTable)('safety_alert_responses', {
    id: (0, pg_core_1.uuid)('id').defaultRandom().primaryKey(),
    alertId: (0, pg_core_1.uuid)('alert_id').notNull().references(() => exports.safetyAlerts.id, { onDelete: 'cascade' }),
    responderId: (0, pg_core_1.uuid)('responder_id').notNull().references(() => exports.users.id, { onDelete: 'restrict' }),
    action: (0, pg_core_1.varchar)('action', { length: 20 }).notNull(),
    notes: (0, pg_core_1.text)('notes'),
    createdAt: (0, pg_core_1.timestamp)('created_at', { withTimezone: true }).notNull().defaultNow(),
});
// ─── Memories & Activity Subsystem (TARGET_ARCHITECTURE §3.7) ─────────────────
exports.memories = (0, pg_core_1.pgTable)('memories', {
    id: (0, pg_core_1.uuid)('id').defaultRandom().primaryKey(),
    patientId: (0, pg_core_1.uuid)('patient_id').notNull().references(() => exports.users.id, { onDelete: 'restrict' }),
    creatorId: (0, pg_core_1.uuid)('creator_id').notNull().references(() => exports.users.id, { onDelete: 'restrict' }),
    title: (0, pg_core_1.varchar)('title', { length: 150 }).notNull(),
    mediaType: (0, pg_core_1.varchar)('media_type', { length: 20 }).notNull(),
    mediaKey: (0, pg_core_1.text)('media_key'),
    mediaAssetId: (0, pg_core_1.uuid)('media_asset_id').references(() => exports.patientMediaAssets.id, { onDelete: 'set null' }),
    caption: (0, pg_core_1.text)('caption'),
    associatedPersonId: (0, pg_core_1.uuid)('associated_person_id').references(() => exports.users.id, { onDelete: 'set null' }),
    createdAt: (0, pg_core_1.timestamp)('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: (0, pg_core_1.timestamp)('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
exports.memoryViewMarkers = (0, pg_core_1.pgTable)('memory_view_markers', {
    userId: (0, pg_core_1.uuid)('user_id').notNull().references(() => exports.users.id, { onDelete: 'cascade' }),
    patientId: (0, pg_core_1.uuid)('patient_id').notNull().references(() => exports.users.id, { onDelete: 'cascade' }),
    lastViewedAt: (0, pg_core_1.timestamp)('last_viewed_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: (0, pg_core_1.timestamp)('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
exports.activityAttempts = (0, pg_core_1.pgTable)('activity_attempts', {
    id: (0, pg_core_1.uuid)('id').defaultRandom().primaryKey(),
    patientId: (0, pg_core_1.uuid)('patient_id').notNull().references(() => exports.users.id, { onDelete: 'restrict' }),
    activityType: (0, pg_core_1.varchar)('activity_type', { length: 48 }).notNull(),
    activityId: (0, pg_core_1.varchar)('activity_id', { length: 64 }),
    variant: (0, pg_core_1.varchar)('variant', { length: 64 }),
    clientSessionId: (0, pg_core_1.varchar)('client_session_id', { length: 128 }),
    durationSeconds: (0, pg_core_1.integer)('duration_seconds').notNull().default(0),
    completed: (0, pg_core_1.boolean)('completed').notNull().default(false),
    completedAt: (0, pg_core_1.timestamp)('completed_at', { withTimezone: true }),
    recordedBy: (0, pg_core_1.uuid)('recorded_by').references(() => exports.users.id, { onDelete: 'set null' }),
    metrics: (0, pg_core_1.jsonb)('metrics').notNull().default({}),
    createdAt: (0, pg_core_1.timestamp)('created_at', { withTimezone: true }).notNull().defaultNow(),
});
// ─── Private Patient Media Assets (Migration 028) ─────────────────────────────
exports.patientMediaAssets = (0, pg_core_1.pgTable)('patient_media_assets', {
    id: (0, pg_core_1.uuid)('id').defaultRandom().primaryKey(),
    patientId: (0, pg_core_1.uuid)('patient_id').notNull().references(() => exports.users.id, { onDelete: 'cascade' }),
    uploadedBy: (0, pg_core_1.uuid)('uploaded_by').notNull().references(() => exports.users.id),
    scope: (0, pg_core_1.varchar)('scope', { length: 48 }).notNull().default('ROUTINE_INSTRUCTION'),
    storageBackend: (0, pg_core_1.varchar)('storage_backend', { length: 16 }).notNull(),
    storageKey: (0, pg_core_1.text)('storage_key').notNull(),
    mimeType: (0, pg_core_1.varchar)('mime_type', { length: 64 }).notNull(),
    sizeBytes: (0, pg_core_1.integer)('size_bytes').notNull(),
    sha256: (0, pg_core_1.varchar)('sha256', { length: 64 }).notNull(),
    contentBytes: bytea('content_bytes'),
    createdAt: (0, pg_core_1.timestamp)('created_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: (0, pg_core_1.timestamp)('deleted_at', { withTimezone: true }),
});
//# sourceMappingURL=index.js.map