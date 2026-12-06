import { z } from 'zod';
import {
  AVAILABILITY_STATUSES,
  TRANSPORTATION_MODES,
  type AvailabilityStatus,
  type TransportationMode,
} from '../../shared/constants/careTaxonomy';
import type { AvailabilitySlotDTO, CaregiverServicePublicDTO } from '../marketplace/marketplace.types';

// ─── Query Validation Schema ──────────────────────────────────────────────────

export const DiscoveryQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  query: z.string().trim().max(100).optional(),
  role: z.string().trim().max(50).optional(),
  professionalRole: z.string().trim().max(50).optional(),
  dementiaExperience: z
    .enum(['true', 'false', '1', '0'])
    .transform((val) => val === 'true' || val === '1')
    .optional(),
  minExperienceYears: z.coerce.number().int().min(0).max(60).optional(),
  capabilities: z
    .union([z.string(), z.array(z.string())])
    .transform((val) => (Array.isArray(val) ? val : val.split(',').map((s) => s.trim()).filter(Boolean)))
    .optional(),
  specializations: z
    .union([z.string(), z.array(z.string())])
    .transform((val) => (Array.isArray(val) ? val : val.split(',').map((s) => s.trim()).filter(Boolean)))
    .optional(),
  languages: z
    .union([z.string(), z.array(z.string())])
    .transform((val) => (Array.isArray(val) ? val : val.split(',').map((s) => s.trim()).filter(Boolean)))
    .optional(),
  availability: z
    .union([z.string(), z.array(z.string())])
    .transform((val) => (Array.isArray(val) ? val : val.split(',').map((s) => s.trim()).filter(Boolean)))
    .optional(),
  dayOfWeek: z
    .union([z.string(), z.array(z.union([z.string(), z.number()]))])
    .transform((val) => {
      const arr = Array.isArray(val) ? val : val.split(',');
      return arr.map((x) => Number(String(x).trim())).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
    })
    .optional(),
  transportationMode: z.enum(TRANSPORTATION_MODES).optional(),
  availabilityStatus: z.enum(['AVAILABLE', 'LIMITED']).optional(),
  rateType: z.enum(['HOURLY', 'DAILY']).optional(),
  city: z.string().trim().max(100).optional(),
  maxHourlyRate: z.coerce.number().finite().positive().max(100000).optional(),
  maxDailyRate: z.coerce.number().finite().positive().max(100000).optional(),
  targetPatientId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  sortBy: z.enum(['newest', 'experience', 'price_asc', 'price_desc']).default('newest'),
  sortOrder: z.enum(['asc', 'desc']).optional(),
});

export type DiscoveryQueryParams = z.infer<typeof DiscoveryQuerySchema>;

// ─── Response DTOs (Strictly Allowlisted Public Fields) ────────────────────────

export interface CaregiverSearchResult {
  caregiverId: string;
  name: string;
  photoUrl: string | null;
  headline: string | null;
  professionalRole: string | null;
  yearsOfExperience: number;
  dementiaExperienceYears: number;
  hasDementiaTraining: boolean;
  specializations: string[];
  careCapabilities: string[];
  languagesSpoken: string[];
  availabilityTypes: string[];
  transportationMode: TransportationMode | null;
  availabilityStatus: AvailabilityStatus | null;
  scheduleTimezone: string;
  isBookingSchedule: false;
  serviceCity: string | null;
  serviceRadiusKm: number;
  hourlyRateInr: number | null;
  dailyRateInr: number | null;
  bioSummary: string | null;
  directoryVisibleConsent: boolean;
  qualificationSource: 'SELF_REPORTED';
  services: CaregiverServicePublicDTO[];
  availabilitySlots: AvailabilitySlotDTO[];
}

export interface ServiceDiscoveryResult {
  service: CaregiverServicePublicDTO;
  caregiver: {
    caregiverId: string;
    name: string;
    photoUrl: string | null;
    headline: string | null;
    yearsOfExperience: number;
    dementiaExperienceYears: number;
    hasDementiaTraining: boolean;
    languagesSpoken: string[];
    transportationMode: TransportationMode | null;
    availabilityStatus: AvailabilityStatus | null;
    scheduleTimezone: string;
    isBookingSchedule: false;
    qualificationSource: 'SELF_REPORTED';
  };
  availabilitySlots: AvailabilitySlotDTO[];
}

export interface CaregiverDetailedProfile extends CaregiverSearchResult {
  fullBio: string | null;
  qualifications: any[];
  updatedAt: string;
}

export interface DiscoveryPagination {
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  hasMore: boolean;
}

export interface DiscoverySearchResponse {
  caregivers: CaregiverSearchResult[];
  pagination: DiscoveryPagination;
}

export interface ServiceDiscoveryResponse {
  services: ServiceDiscoveryResult[];
  pagination: DiscoveryPagination;
}
