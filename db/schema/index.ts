import { sql } from 'drizzle-orm';
import {
  pgTable,
  uuid,
  varchar,
  text,
  boolean,
  integer,
  smallint,
  numeric,
  date,
  time,
  timestamp,
  jsonb,
  doublePrecision,
  primaryKey,
  customType,
} from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea';
  },
});

// ─── Users ───────────────────────────────────────────────────────────────────
export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  firebaseUid: varchar('firebase_uid', { length: 200 }).notNull().unique(),
  email: varchar('email', { length: 255 }).unique(),
  phone: varchar('phone', { length: 20 }).unique(),
  name: varchar('name', { length: 100 }).notNull(),
  role: varchar('role', { length: 20 }).notNull(),
  dateOfBirth: date('date_of_birth'),
  gender: varchar('gender', { length: 20 }),
  preferredLanguage: varchar('preferred_language', { length: 10 }).notNull().default('en'),
  appLocale: varchar('app_locale', { length: 10 }).notNull().default('en'),
  city: varchar('city', { length: 100 }),
  photoUrl: text('photo_url'),
  isActive: boolean('is_active').notNull().default(true),
  onboardingComplete: boolean('onboarding_complete').notNull().default(false),
  suppressEarlyRoutineConfirmation: boolean('suppress_early_routine_confirmation').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

// ─── Device Registry ─────────────────────────────────────────────────────────
export const deviceRegistry = pgTable('device_registry', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  deviceType: varchar('device_type', { length: 30 }).notNull(),
  deviceToken: text('device_token').notNull(),
  deviceId: varchar('device_id', { length: 200 }),
  installationId: varchar('installation_id', { length: 128 }),
  transport: varchar('transport', { length: 20 }).notNull().default('FCM'),
  deviceName: varchar('device_name', { length: 100 }),
  osVersion: varchar('os_version', { length: 20 }),
  appVersion: varchar('app_version', { length: 20 }),
  isPrimary: boolean('is_primary').notNull().default(false),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// ─── Patient Profiles ────────────────────────────────────────────────────────
export const patientProfiles = pgTable('patient_profiles', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  emergencyContactName: varchar('emergency_contact_name', { length: 100 }),
  emergencyContactPhone: varchar('emergency_contact_phone', { length: 20 }),
  diagnosis: varchar('diagnosis', { length: 100 }),
  diagnosisDate: date('diagnosis_date'),
  takesMedication: boolean('takes_medication'),
  medications: jsonb('medications').notNull().default([]),
  knownTriggers: text('known_triggers').array().notNull().default([]),
  comfortItems: text('comfort_items').array().notNull().default([]),
  favouriteSongs: jsonb('favourite_songs').notNull().default([]),
  cognitiveBaselineDate: date('cognitive_baseline_date'),
  nimhansPatientId: varchar('nimhans_patient_id', { length: 50 }),
  severityLevel: varchar('severity_level', { length: 30 }),
  emergencyContactRelation: varchar('emergency_contact_relation', { length: 50 }),
  livingArrangement: varchar('living_arrangement', { length: 50 }),
  careNeeds: text('care_needs').array().notNull().default([]),
  safetyConcerns: text('safety_concerns').array().notNull().default([]),
  communicationPreferences: text('communication_preferences').array().notNull().default([]),
  additionalLanguages: text('additional_languages').array().notNull().default([]),
  otherConditions: text('other_conditions').array().notNull().default([]),
  onboardingSource: varchar('onboarding_source', { length: 30 }).notNull().default('SELF'),
  careMode: varchar('care_mode', { length: 20 }).notNull().default('SELF'),
  canManageOwnRoutines: boolean('can_manage_own_routines').notNull().default(true),
  canFindCaregivers: boolean('can_find_caregivers').notNull().default(true),
  locationSharingEnabled: boolean('location_sharing_enabled').notNull().default(true),
  emergencyContactUserId: uuid('emergency_contact_user_id').references(() => users.id, { onDelete: 'set null' }),
  emergencyContactStatus: varchar('emergency_contact_status', { length: 30 }).notNull().default('UNLINKED'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ─── Caregiver Profiles ──────────────────────────────────────────────────────
export const caregiverProfiles = pgTable('caregiver_profiles', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  yearsOfExperience: integer('years_of_experience').notNull().default(0),
  specializations: text('specializations').array().notNull().default([]),
  languagesSpoken: text('languages_spoken').array().notNull().default([]),
  availabilityTypes: text('availability_types').array().notNull().default([]),
  serviceRadiusKm: integer('service_radius_km').notNull().default(10),
  maxPatients: integer('max_patients').notNull().default(3),
  hourlyRate: numeric('hourly_rate', { precision: 10, scale: 2 }),
  dailyRate: numeric('daily_rate', { precision: 10, scale: 2 }),
  bio: text('bio'),
  isVerified: boolean('is_verified').notNull().default(false),
  verificationMethod: varchar('verification_method', { length: 50 }),
  verificationDate: date('verification_date'),
  rating: numeric('rating', { precision: 3, scale: 2 }),
  ratingCount: integer('rating_count').notNull().default(0),
  isDiscoverable: boolean('is_discoverable').notNull().default(true),
  professionalRole: varchar('professional_role', { length: 50 }),
  dementiaExperienceYears: integer('dementia_experience_years').notNull().default(0),
  careCapabilities: text('care_capabilities').array().notNull().default([]),
  qualifications: jsonb('qualifications').notNull().default([]),
  hasDementiaTraining: boolean('has_dementia_training').notNull().default(false),
  serviceCity: varchar('service_city', { length: 100 }),
  verificationStatus: varchar('verification_status', { length: 30 }).notNull().default('UNVERIFIED'),
  verificationNotes: text('verification_notes'),
  headline: varchar('headline', { length: 140 }),
  transportationMode: varchar('transportation_mode', { length: 30 }),
  directoryVisibleConsent: boolean('directory_visible_consent').notNull().default(false),
  directoryConsentAt: timestamp('directory_consent_at', { withTimezone: true }),
  availabilityStatus: varchar('availability_status', { length: 20 }),
  scheduleTimezone: varchar('schedule_timezone', { length: 64 }).notNull().default('Asia/Kolkata'),
  publicationReviewStatus: varchar('publication_review_status', { length: 30 }).notNull().default('ACTIVE'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ─── Family Profiles ─────────────────────────────────────────────────────────
export const familyProfiles = pgTable('family_profiles', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  notificationDigestEnabled: boolean('notification_digest_enabled').notNull().default(true),
  digestFrequency: varchar('digest_frequency', { length: 20 }).notNull().default('DAILY'),
  whatsappNumber: varchar('whatsapp_number', { length: 20 }),
  relationLabel: varchar('relation_label', { length: 50 }),
  avatarUrl: text('avatar_url'),
  notifyOnBreach: boolean('notify_on_breach').notNull().default(true),
  notifyOnMissedCritical: boolean('notify_on_missed_critical').notNull().default(true),
  notifyOnSos: boolean('notify_on_sos').notNull().default(true),
  notifyOnDailyDigest: boolean('notify_on_daily_digest').notNull().default(true),
  proximity: varchar('proximity', { length: 50 }),
  involvementInterests: text('involvement_interests').array().notNull().default([]),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ─── Care Requests ───────────────────────────────────────────────────────────
export const careRequests = pgTable('care_requests', {
  id: uuid('id').defaultRandom().primaryKey(),
  patientId: uuid('patient_id').notNull().references(() => users.id),
  requesterId: uuid('requester_id').notNull().references(() => users.id),
  caregiverId: uuid('caregiver_id').notNull().references(() => users.id),
  status: varchar('status', { length: 20 }).notNull().default('PENDING'),
  scheduleType: varchar('schedule_type', { length: 20 }).notNull(),
  requestedShifts: text('requested_shifts').array(),
  daysOfWeek: integer('days_of_week').array(),
  startDate: date('start_date').notNull(),
  endDate: date('end_date'),
  requestedCapabilities: text('requested_capabilities').array().notNull().default([]),
  proposedRateType: varchar('proposed_rate_type', { length: 10 }).notNull(),
  proposedRateInr: numeric('proposed_rate_inr', { precision: 10, scale: 2 }).notNull(),
  careContextNotes: varchar('care_context_notes', { length: 1000 }),
  declineReason: varchar('decline_reason', { length: 50 }),
  withdrawReason: varchar('withdraw_reason', { length: 50 }),
  responseNotes: varchar('response_notes', { length: 500 }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  respondedAt: timestamp('responded_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull().default(sql`NOW() + INTERVAL '72 hours'`),
});

// ─── Notification Logs ───────────────────────────────────────────────────────
export const notificationLogs = pgTable('notification_logs', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  alertId: uuid('alert_id'),
  channel: varchar('channel', { length: 20 }).notNull(),
  recipientRole: varchar('recipient_role', { length: 20 }),
  patientId: uuid('patient_id').references(() => users.id, { onDelete: 'set null' }),
  notificationType: varchar('notification_type', { length: 50 }),
  priority: varchar('priority', { length: 20 }).default('MEDIUM'),
  actionLink: text('action_link'),
  title: varchar('title', { length: 200 }),
  body: text('body'),
  titleKey: text('title_key'),
  bodyKey: text('body_key'),
  templateParams: jsonb('template_params').notNull().default({}),
  delivered: boolean('delivered').notNull().default(false),
  opened: boolean('opened').notNull().default(false),
  deliveredAt: timestamp('delivered_at', { withTimezone: true }),
  openedAt: timestamp('opened_at', { withTimezone: true }),
  pushDispatchedAt: timestamp('push_dispatched_at', { withTimezone: true }),
  pushAcceptedCount: integer('push_accepted_count').notNull().default(0),
  receivedAt: timestamp('received_at', { withTimezone: true }),
  errorMessage: text('error_message'),
  isRead: boolean('is_read').notNull().default(false),
  readAt: timestamp('read_at', { withTimezone: true }),
  payload: jsonb('payload').notNull().default({}),
  isTest: boolean('is_test').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// ─── Care Circles (Phase 1 Domain Foundation) ─────────────────────────────────
export const careCircles = pgTable('care_circles', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: varchar('name', { length: 100 }).notNull(),
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  terminatedAt: timestamp('terminated_at', { withTimezone: true }),
});

export const careCircleMembers = pgTable('care_circle_members', {
  id: uuid('id').defaultRandom().primaryKey(),
  circleId: uuid('circle_id').notNull().references(() => careCircles.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  roleInCircle: varchar('role_in_circle', { length: 20 }).notNull(),
  joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
});

export const circlePermissions = pgTable('circle_permissions', {
  id: uuid('id').defaultRandom().primaryKey(),
  memberId: uuid('member_id').notNull().references(() => careCircleMembers.id, { onDelete: 'cascade' }),
  permissionName: varchar('permission_name', { length: 64 }).notNull(),
  patientId: uuid('patient_id').references(() => users.id, { onDelete: 'cascade' }),
  grantedBy: uuid('granted_by').notNull().references(() => users.id, { onDelete: 'restrict' }),
  grantedAt: timestamp('granted_at', { withTimezone: true }).notNull().defaultNow(),
});

export const patientCircleAssociations = pgTable('patient_circle_associations', {
  id: uuid('id').defaultRandom().primaryKey(),
  circleId: uuid('circle_id').notNull().references(() => careCircles.id, { onDelete: 'cascade' }),
  patientId: uuid('patient_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  associatedAt: timestamp('associated_at', { withTimezone: true }).notNull().defaultNow(),
  associatedBy: uuid('associated_by').notNull().references(() => users.id, { onDelete: 'restrict' }),
});

export const circleInvitations = pgTable('circle_invitations', {
  id: uuid('id').defaultRandom().primaryKey(),
  circleId: uuid('circle_id').notNull().references(() => careCircles.id, { onDelete: 'cascade' }),
  code: varchar('code', { length: 6 }).notNull().unique(),
  createdBy: uuid('created_by').notNull().references(() => users.id, { onDelete: 'restrict' }),
  status: varchar('status', { length: 20 }).notNull().default('ACTIVE'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const circleJoinRequests = pgTable('circle_join_requests', {
  id: uuid('id').defaultRandom().primaryKey(),
  circleId: uuid('circle_id').notNull().references(() => careCircles.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  invitationId: uuid('invitation_id').notNull().references(() => circleInvitations.id, { onDelete: 'restrict' }),
  status: varchar('status', { length: 20 }).notNull().default('PENDING'),
  requestedManageOwnRoutines: boolean('requested_manage_own_routines'),
  requestedFindCaregivers: boolean('requested_find_caregivers'),
  reviewedBy: uuid('reviewed_by').references(() => users.id, { onDelete: 'restrict' }),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const patientCapabilityAuditLogs = pgTable('patient_capability_audit_logs', {
  id: uuid('id').defaultRandom().primaryKey(),
  patientId: uuid('patient_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  changedBy: uuid('changed_by').references(() => users.id, { onDelete: 'set null' }),
  source: varchar('source', { length: 50 }).notNull(),
  circleId: uuid('circle_id').references(() => careCircles.id, { onDelete: 'set null' }),
  careMode: varchar('care_mode', { length: 20 }).notNull(),
  canManageOwnRoutines: boolean('can_manage_own_routines').notNull(),
  canFindCaregivers: boolean('can_find_caregivers').notNull(),
  locationSharingEnabled: boolean('location_sharing_enabled').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const circlePermissionAuditLogs = pgTable('circle_permission_audit_logs', {
  id: uuid('id').defaultRandom().primaryKey(),
  circleId: uuid('circle_id').references(() => careCircles.id, { onDelete: 'set null' }),
  memberId: uuid('member_id'),
  targetUserId: uuid('target_user_id').references(() => users.id, { onDelete: 'set null' }),
  actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
  action: varchar('action', { length: 50 }).notNull(),
  permissionName: varchar('permission_name', { length: 64 }),
  patientId: uuid('patient_id').references(() => users.id, { onDelete: 'set null' }),
  previousState: jsonb('previous_state'),
  newState: jsonb('new_state'),
  reason: text('reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const patientCapabilityChangeRequests = pgTable('patient_capability_change_requests', {
  id: uuid('id').defaultRandom().primaryKey(),
  circleId: uuid('circle_id').notNull().references(() => careCircles.id, { onDelete: 'cascade' }),
  patientId: uuid('patient_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  requestedBy: uuid('requested_by').notNull().references(() => users.id, { onDelete: 'restrict' }),
  initiatorRole: varchar('initiator_role', { length: 20 }).notNull(),
  proposedManageOwnRoutines: boolean('proposed_manage_own_routines'),
  proposedFindCaregivers: boolean('proposed_find_caregivers'),
  reason: text('reason'),
  status: varchar('status', { length: 20 }).notNull().default('PENDING'),
  reviewedBy: uuid('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const caregiverRelationships = pgTable('caregiver_relationships', {
  id: uuid('id').defaultRandom().primaryKey(),
  circleId: uuid('circle_id').notNull().references(() => careCircles.id, { onDelete: 'restrict' }),
  caregiverId: uuid('caregiver_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  status: varchar('status', { length: 30 }).notNull().default('RELATIONSHIP_ESTABLISHED'),
  noticeStartedAt: timestamp('notice_started_at', { withTimezone: true }),
  noticeExpiresAt: timestamp('notice_expires_at', { withTimezone: true }),
  terminationReason: varchar('termination_reason', { length: 64 }),
  terminationNotes: text('termination_notes'),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const patientAssignments = pgTable('patient_assignments', {
  id: uuid('id').defaultRandom().primaryKey(),
  relationshipId: uuid('relationship_id').notNull().references(() => caregiverRelationships.id, { onDelete: 'cascade' }),
  patientId: uuid('patient_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  assignedBy: uuid('assigned_by').notNull().references(() => users.id, { onDelete: 'restrict' }),
  assignedAt: timestamp('assigned_at', { withTimezone: true }).notNull().defaultNow(),
  isActive: boolean('is_active').notNull().default(true),
});

// ─── Phase 1 Inferred TypeScript Types ─────────────────────────────────────────
export type CareCircle = typeof careCircles.$inferSelect;
export type NewCareCircle = typeof careCircles.$inferInsert;

export type CareCircleMember = typeof careCircleMembers.$inferSelect;
export type NewCareCircleMember = typeof careCircleMembers.$inferInsert;

export type CirclePermission = typeof circlePermissions.$inferSelect;
export type NewCirclePermission = typeof circlePermissions.$inferInsert;

export type PatientCircleAssociation = typeof patientCircleAssociations.$inferSelect;
export type NewPatientCircleAssociation = typeof patientCircleAssociations.$inferInsert;

export type CircleInvitation = typeof circleInvitations.$inferSelect;
export type NewCircleInvitation = typeof circleInvitations.$inferInsert;

export type CircleJoinRequest = typeof circleJoinRequests.$inferSelect;
export type NewCircleJoinRequest = typeof circleJoinRequests.$inferInsert;

export type CaregiverRelationship = typeof caregiverRelationships.$inferSelect;
export type NewCaregiverRelationship = typeof caregiverRelationships.$inferInsert;

export type PatientAssignment = typeof patientAssignments.$inferSelect;
export type NewPatientAssignment = typeof patientAssignments.$inferInsert;

// ─── Routine Subsystem (Migration 019 / TARGET_ARCHITECTURE §3.4) ────────────
export const routineDefinitions = pgTable('routine_definitions', {
  id: uuid('id').defaultRandom().primaryKey(),
  patientId: uuid('patient_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  title: varchar('title', { length: 150 }).notNull(),
  category: varchar('category', { length: 30 }).notNull(),
  categoryLabel: varchar('category_label', { length: 60 }),
  linkedActivityId: varchar('linked_activity_id', { length: 64 }),
  isOptional: boolean('is_optional').notNull().default(false),
  scheduleTimezone: varchar('schedule_timezone', { length: 64 }).notNull().default('Asia/Kolkata'),
  description: text('description'),
  instructions: jsonb('instructions'),
  notes: text('notes'),
  schedulePattern: jsonb('schedule_pattern').notNull().default({}),
  isActive: boolean('is_active').notNull().default(true),
  createdBy: uuid('created_by').notNull().references(() => users.id, { onDelete: 'restrict' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const routineOccurrences = pgTable('routine_occurrences', {
  id: uuid('id').defaultRandom().primaryKey(),
  routineId: uuid('routine_id').notNull().references(() => routineDefinitions.id, { onDelete: 'cascade' }),
  patientId: uuid('patient_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  scheduledDate: date('scheduled_date').notNull(),
  scheduledTime: time('scheduled_time').notNull(),
  status: varchar('status', { length: 20 }).notNull().default('SCHEDULED'),
  startedAt: timestamp('started_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const routineCompletions = pgTable('routine_completions', {
  id: uuid('id').defaultRandom().primaryKey(),
  occurrenceId: uuid('occurrence_id').notNull().references(() => routineOccurrences.id, { onDelete: 'cascade' }),
  completedBy: uuid('completed_by').notNull().references(() => users.id, { onDelete: 'restrict' }),
  completionSource: varchar('completion_source', { length: 30 }).notNull(),
  notes: text('notes'),
  completedAt: timestamp('completed_at', { withTimezone: true }).notNull().defaultNow(),
  serverReceivedAt: timestamp('server_received_at', { withTimezone: true }),
  isLateCompletion: boolean('is_late_completion').notNull().default(false),
});

export const routineCompletionEvents = pgTable('routine_completion_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  occurrenceId: uuid('occurrence_id').notNull().references(() => routineOccurrences.id, { onDelete: 'cascade' }),
  routineId: uuid('routine_id').notNull().references(() => routineDefinitions.id, { onDelete: 'cascade' }),
  patientId: uuid('patient_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  eventType: varchar('event_type', { length: 20 }).notNull(),
  actorId: uuid('actor_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  actorRole: varchar('actor_role', { length: 30 }).notNull(),
  completionSource: varchar('completion_source', { length: 30 }),
  reason: text('reason'),
  clientOpId: varchar('client_op_id', { length: 128 }),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  serverReceivedAt: timestamp('server_received_at', { withTimezone: true }),
  isLateCompletion: boolean('is_late_completion').notNull().default(false),
});

// ─── Location & Safe Zone Subsystem (TARGET_ARCHITECTURE §3.5) ────────────────
export const safeZones = pgTable('safe_zones', {
  id: uuid('id').defaultRandom().primaryKey(),
  circleId: uuid('circle_id').notNull().references(() => careCircles.id, { onDelete: 'cascade' }),
  name: varchar('name', { length: 100 }).notNull(),
  centerLat: doublePrecision('center_lat').notNull(),
  centerLng: doublePrecision('center_lng').notNull(),
  radiusMeters: integer('radius_meters').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  createdBy: uuid('created_by').notNull().references(() => users.id, { onDelete: 'restrict' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const safeZoneMonitors = pgTable('safe_zone_monitors', {
  id: uuid('id').defaultRandom().primaryKey(),
  safeZoneId: uuid('safe_zone_id').notNull().references(() => safeZones.id, { onDelete: 'cascade' }),
  patientId: uuid('patient_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  attachedAt: timestamp('attached_at', { withTimezone: true }).notNull().defaultNow(),
});

export const locationObservations = pgTable('location_observations', {
  id: uuid('id').defaultRandom().primaryKey(),
  patientId: uuid('patient_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  lat: doublePrecision('lat').notNull(),
  lng: doublePrecision('lng').notNull(),
  accuracyMeters: doublePrecision('accuracy_meters').notNull(),
  altitudeMeters: doublePrecision('altitude_meters'),
  batteryPct: integer('battery_pct'),
  isCharging: boolean('is_charging').notNull().default(false),
  recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull(),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
});

// ─── Safety & Alert Subsystem (TARGET_ARCHITECTURE §3.6) ──────────────────────
export const safetyAlerts = pgTable('safety_alerts', {
  id: uuid('id').defaultRandom().primaryKey(),
  circleId: uuid('circle_id').notNull().references(() => careCircles.id, { onDelete: 'cascade' }),
  patientId: uuid('patient_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  alertType: varchar('alert_type', { length: 30 }).notNull(),
  status: varchar('status', { length: 20 }).notNull().default('TRIGGERED'),
  triggerLat: doublePrecision('trigger_lat'),
  triggerLng: doublePrecision('trigger_lng'),
  safeZoneId: uuid('safe_zone_id').references(() => safeZones.id, { onDelete: 'set null' }),
  dedupKey: varchar('dedup_key', { length: 128 }).notNull().unique(),
  triggeredAt: timestamp('triggered_at', { withTimezone: true }).notNull().defaultNow(),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  resolvedBy: uuid('resolved_by').references(() => users.id, { onDelete: 'restrict' }),
});

export const safetyAlertResponses = pgTable('safety_alert_responses', {
  id: uuid('id').defaultRandom().primaryKey(),
  alertId: uuid('alert_id').notNull().references(() => safetyAlerts.id, { onDelete: 'cascade' }),
  responderId: uuid('responder_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  action: varchar('action', { length: 20 }).notNull(),
  notes: text('notes'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// ─── Memories & Activity Subsystem (TARGET_ARCHITECTURE §3.7) ─────────────────
export const memories = pgTable('memories', {
  id: uuid('id').defaultRandom().primaryKey(),
  patientId: uuid('patient_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  creatorId: uuid('creator_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  title: varchar('title', { length: 150 }).notNull(),
  mediaType: varchar('media_type', { length: 20 }).notNull(),
  mediaKey: text('media_key'),
  mediaAssetId: uuid('media_asset_id').references(() => patientMediaAssets.id, { onDelete: 'set null' }),
  caption: text('caption'),
  associatedPersonId: uuid('associated_person_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const memoryViewMarkers = pgTable('memory_view_markers', {
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  patientId: uuid('patient_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  lastViewedAt: timestamp('last_viewed_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const activityAttempts = pgTable('activity_attempts', {
  id: uuid('id').defaultRandom().primaryKey(),
  patientId: uuid('patient_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  activityType: varchar('activity_type', { length: 48 }).notNull(),
  activityId: varchar('activity_id', { length: 64 }),
  variant: varchar('variant', { length: 64 }),
  clientSessionId: varchar('client_session_id', { length: 128 }),
  durationSeconds: integer('duration_seconds').notNull().default(0),
  completed: boolean('completed').notNull().default(false),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  recordedBy: uuid('recorded_by').references(() => users.id, { onDelete: 'set null' }),
  metrics: jsonb('metrics').notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// ─── Private Patient Media Assets (Migration 028) ─────────────────────────────
export const patientMediaAssets = pgTable('patient_media_assets', {
  id: uuid('id').defaultRandom().primaryKey(),
  patientId: uuid('patient_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  uploadedBy: uuid('uploaded_by').notNull().references(() => users.id),
  scope: varchar('scope', { length: 48 }).notNull().default('ROUTINE_INSTRUCTION'),
  storageBackend: varchar('storage_backend', { length: 16 }).notNull(),
  storageKey: text('storage_key').notNull(),
  mimeType: varchar('mime_type', { length: 64 }).notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  sha256: varchar('sha256', { length: 64 }).notNull(),
  contentBytes: bytea('content_bytes'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

// ─── Subsystem Inferred Types ─────────────────────────────────────────────────
export type RoutineDefinition = typeof routineDefinitions.$inferSelect;
export type NewRoutineDefinition = typeof routineDefinitions.$inferInsert;

export type RoutineOccurrence = typeof routineOccurrences.$inferSelect;
export type NewRoutineOccurrence = typeof routineOccurrences.$inferInsert;

export type RoutineCompletion = typeof routineCompletions.$inferSelect;
export type NewRoutineCompletion = typeof routineCompletions.$inferInsert;

export type RoutineCompletionEvent = typeof routineCompletionEvents.$inferSelect;
export type NewRoutineCompletionEvent = typeof routineCompletionEvents.$inferInsert;

export type SafeZone = typeof safeZones.$inferSelect;
export type NewSafeZone = typeof safeZones.$inferInsert;

export type SafeZoneMonitor = typeof safeZoneMonitors.$inferSelect;
export type NewSafeZoneMonitor = typeof safeZoneMonitors.$inferInsert;

export type LocationObservation = typeof locationObservations.$inferSelect;
export type NewLocationObservation = typeof locationObservations.$inferInsert;

export type SafetyAlert = typeof safetyAlerts.$inferSelect;
export type NewSafetyAlert = typeof safetyAlerts.$inferInsert;

export type SafetyAlertResponse = typeof safetyAlertResponses.$inferSelect;
export type NewSafetyAlertResponse = typeof safetyAlertResponses.$inferInsert;

export type Memory = typeof memories.$inferSelect;
export type NewMemory = typeof memories.$inferInsert;

export type ActivityAttempt = typeof activityAttempts.$inferSelect;
export type NewActivityAttempt = typeof activityAttempts.$inferInsert;

export type PatientMediaAsset = typeof patientMediaAssets.$inferSelect;
export type NewPatientMediaAsset = typeof patientMediaAssets.$inferInsert;

// ─── Marketplace CG-01 Tables (Migration 032) ─────────────────────────────────
export const caregiverServices = pgTable('caregiver_services', {
  id: uuid('id').defaultRandom().primaryKey(),
  caregiverId: uuid('caregiver_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  title: varchar('title', { length: 120 }),
  serviceRole: varchar('service_role', { length: 50 }),
  summary: varchar('summary', { length: 600 }),
  capabilities: text('capabilities').array().notNull().default([]),
  specializations: text('specializations').array().notNull().default([]),
  scheduleTypes: text('schedule_types').array().notNull().default([]),
  supportedShifts: text('supported_shifts').array().notNull().default([]),
  rateType: varchar('rate_type', { length: 10 }),
  rateAmountInr: numeric('rate_amount_inr', { precision: 10, scale: 2 }),
  secondaryRateType: varchar('secondary_rate_type', { length: 10 }),
  secondaryRateAmountInr: numeric('secondary_rate_amount_inr', { precision: 10, scale: 2 }),
  serviceCity: varchar('service_city', { length: 100 }),
  serviceRadiusKm: integer('service_radius_km'),
  isPublished: boolean('is_published').notNull().default(false),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  publicationReviewStatus: varchar('publication_review_status', { length: 30 }).notNull().default('PENDING_AUTO_CHECK'),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const caregiverAvailabilitySlots = pgTable('caregiver_availability_slots', {
  id: uuid('id').defaultRandom().primaryKey(),
  caregiverId: uuid('caregiver_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  dayOfWeek: smallint('day_of_week').notNull(),
  shiftCode: varchar('shift_code', { length: 30 }).notNull(),
  startTimeLocal: time('start_time_local'),
  endTimeLocal: time('end_time_local'),
  spansMidnight: boolean('spans_midnight').notNull().default(false),
  timezone: varchar('timezone', { length: 64 }).notNull().default('Asia/Kolkata'),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const careRequirements = pgTable('care_requirements', {
  id: uuid('id').defaultRandom().primaryKey(),
  patientId: uuid('patient_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  circleId: uuid('circle_id').references(() => careCircles.id, { onDelete: 'set null' }),
  postedBy: uuid('posted_by').notNull().references(() => users.id, { onDelete: 'cascade' }),
  title: varchar('title', { length: 140 }),
  careSummary: varchar('care_summary', { length: 1000 }),
  city: varchar('city', { length: 100 }),
  generalArea: varchar('general_area', { length: 100 }),
  preferredRole: varchar('preferred_role', { length: 50 }),
  dementiaExperienceRequired: boolean('dementia_experience_required').notNull().default(false),
  supportNeeds: text('support_needs').array().notNull().default([]),
  scheduleType: varchar('schedule_type', { length: 20 }),
  requestedShifts: text('requested_shifts').array(),
  daysOfWeek: integer('days_of_week').array(),
  startDate: date('start_date'),
  endDate: date('end_date'),
  scheduleTimezone: varchar('schedule_timezone', { length: 64 }).notNull().default('Asia/Kolkata'),
  requiredCapabilities: text('required_capabilities').array().notNull().default([]),
  preferredLanguages: text('preferred_languages').array().notNull().default([]),
  budgetType: varchar('budget_type', { length: 10 }),
  budgetMinInr: numeric('budget_min_inr', { precision: 10, scale: 2 }),
  budgetMaxInr: numeric('budget_max_inr', { precision: 10, scale: 2 }),
  status: varchar('status', { length: 20 }).notNull().default('DRAFT'),
  publicVisibilityConsent: boolean('public_visibility_consent').notNull().default(false),
  consentGrantedAt: timestamp('consent_granted_at', { withTimezone: true }),
  publicationReviewStatus: varchar('publication_review_status', { length: 30 }).notNull().default('PENDING_AUTO_CHECK'),
  closedReason: varchar('closed_reason', { length: 64 }),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const savedOpportunities = pgTable('saved_opportunities', {
  caregiverId: uuid('caregiver_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  requirementId: uuid('requirement_id').notNull().references(() => careRequirements.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  pk: primaryKey({ columns: [t.caregiverId, t.requirementId] }),
}));

export const marketplaceReports = pgTable('marketplace_reports', {
  id: uuid('id').defaultRandom().primaryKey(),
  reporterId: uuid('reporter_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  targetType: varchar('target_type', { length: 30 }).notNull(),
  targetId: uuid('target_id').notNull(),
  reasonCode: varchar('reason_code', { length: 40 }).notNull(),
  details: varchar('details', { length: 500 }),
  status: varchar('status', { length: 20 }).notNull().default('OPEN'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export type CaregiverService = typeof caregiverServices.$inferSelect;
export type NewCaregiverService = typeof caregiverServices.$inferInsert;

export type CaregiverAvailabilitySlot = typeof caregiverAvailabilitySlots.$inferSelect;
export type NewCaregiverAvailabilitySlot = typeof caregiverAvailabilitySlots.$inferInsert;

export type CareRequirement = typeof careRequirements.$inferSelect;
export type NewCareRequirement = typeof careRequirements.$inferInsert;

export type SavedOpportunity = typeof savedOpportunities.$inferSelect;
export type NewSavedOpportunity = typeof savedOpportunities.$inferInsert;

export type MarketplaceReport = typeof marketplaceReports.$inferSelect;
export type NewMarketplaceReport = typeof marketplaceReports.$inferInsert;

// ─── Member Location Sharing Consent (Migration 037) ─────────────────────────
export const memberLocationConsents = pgTable('member_location_consents', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  sharingEnabled: boolean('sharing_enabled').notNull().default(false),
  grantedAt: timestamp('granted_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export type MemberLocationConsent = typeof memberLocationConsents.$inferSelect;
export type NewMemberLocationConsent = typeof memberLocationConsents.$inferInsert;

// ─── Push Outbox, Attempts & Receipt Acks (Migration 038) ───────────────────
export const notificationDispatchJobs = pgTable('notification_dispatch_jobs', {
  id: uuid('id').defaultRandom().primaryKey(),
  dedupKey: varchar('dedup_key', { length: 200 }).notNull().unique(),
  jobKind: varchar('job_kind', { length: 50 }).notNull(),
  occurrenceId: uuid('occurrence_id').references(() => routineOccurrences.id, { onDelete: 'cascade' }),
  patientId: uuid('patient_id').references(() => users.id, { onDelete: 'cascade' }),
  recipientId: uuid('recipient_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  notificationType: varchar('notification_type', { length: 50 }).notNull(),
  status: varchar('status', { length: 20 }).notNull().default('PENDING'),
  scheduledFor: timestamp('scheduled_for', { withTimezone: true }).notNull(),
  attemptCount: integer('attempt_count').notNull().default(0),
  maxAttempts: integer('max_attempts').notNull().default(3),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
  lastError: text('last_error'),
  notificationId: uuid('notification_id').references(() => notificationLogs.id, { onDelete: 'set null' }),
  dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const notificationDeliveryAttempts = pgTable('notification_delivery_attempts', {
  id: uuid('id').defaultRandom().primaryKey(),
  notificationId: uuid('notification_id').references(() => notificationLogs.id, { onDelete: 'cascade' }),
  dispatchJobId: uuid('dispatch_job_id').references(() => notificationDispatchJobs.id, { onDelete: 'set null' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  deviceId: uuid('device_id').references(() => deviceRegistry.id, { onDelete: 'set null' }),
  transport: varchar('transport', { length: 20 }).notNull(),
  channelId: varchar('channel_id', { length: 40 }),
  status: varchar('status', { length: 20 }).notNull(),
  providerMessageId: text('provider_message_id'),
  errorCode: varchar('error_code', { length: 100 }),
  errorMessage: text('error_message'),
  attemptedAt: timestamp('attempted_at', { withTimezone: true }).notNull().defaultNow(),
});

export const notificationReceiptAcks = pgTable('notification_receipt_acks', {
  id: uuid('id').defaultRandom().primaryKey(),
  notificationId: uuid('notification_id').notNull().references(() => notificationLogs.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  installationId: varchar('installation_id', { length: 128 }).notNull().default('unknown'),
  ackType: varchar('ack_type', { length: 20 }).notNull(),
  acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }).notNull().defaultNow(),
});





