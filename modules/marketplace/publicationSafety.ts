import { AppError } from '../../shared/errors/AppError';
import { CANONICAL_SHIFTS, type CanonicalShift } from '../../shared/constants/care.constants';

// ─── Text Moderation / PII & Contact Info Guard ───────────────────────────────

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/i;
const URL_OR_LINK_RE = /\b(?:https?:\/\/|www\.|wa\.me\/|t\.me\/|instagram\.com\/|facebook\.com\/|youtu\.be\/)/i;
const OFF_PLATFORM_CONTACT_RE =
  /\b(?:whatsapp\s*(?:me|at|on|:)?|telegram\s*(?:me|at|on|:)?|call\s+me\s+(?:at|on)|reach\s+me\s+(?:at|on)|dm\s+me)\b/i;
const PINCODE_RE = /\b[1-9]\d{5}\b/;
const ADDRESS_MARKER_RE =
  /\b(?:house\s*(?:no\.?|number|#)|flat\s*(?:no\.?|number|#)|door\s*(?:no\.?|number|#)|apt\.?\s*#?\s*\d|apartment\s*#?\s*\d|building\s*no\.?|plot\s*no\.?)\b/i;
const GOV_OR_CLINICAL_ID_RE =
  /\b(?:aadhaar|aadhar|pan\s*card|uhid|mrn|hospital\s*id|patient\s*id)\b/i;

// Matches common phone numbers (Indian mobile numbers with optional +91/0, spaced/hyphenated 7-13 digits)
const FORMATTED_PHONE_RE = /(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,5}\)?[\s.-]?){1,3}\d{3,5}[\s.-]?\d{3,5}/g;

function looksLikePhoneNumber(candidate: string): boolean {
  const digits = candidate.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 14) return false;
  // Ignore plain range expressions like "350-500" or year ranges "2020-2025" (<= 8 digits without separator noise handled)
  if (/^\d{4}\s*[-/]\s*\d{4}$/.test(candidate.trim())) return false;
  return true;
}

export function scanPublicTextForViolations(
  value: string | null | undefined,
  fieldName: string,
  mode: 'REQUIREMENT' | 'SERVICE' | 'PROFILE',
): { flagged: boolean; reason?: string } {
  if (!value || typeof value !== 'string') return { flagged: false };
  const text = value.trim();
  if (!text) return { flagged: false };

  const errorCode =
    mode === 'REQUIREMENT'
      ? 'REQUIREMENT_CONTAINS_CONTACT_INFO'
      : 'LISTING_CONTAINS_PROHIBITED_CONTENT';

  if (EMAIL_RE.test(text)) {
    throw new AppError(errorCode, `${fieldName} must not contain email addresses.`, 422);
  }

  const phoneMatches = text.match(FORMATTED_PHONE_RE) || [];
  if (phoneMatches.some(looksLikePhoneNumber)) {
    throw new AppError(
      errorCode,
      `${fieldName} must not contain phone numbers or direct contact digits. Contact details are shared only after mutual confirmation and consent.`,
      422,
    );
  }

  if (URL_OR_LINK_RE.test(text) || OFF_PLATFORM_CONTACT_RE.test(text)) {
    throw new AppError(
      errorCode,
      `${fieldName} must not contain external links or off-platform contact invitations.`,
      422,
    );
  }

  if (PINCODE_RE.test(text) || ADDRESS_MARKER_RE.test(text)) {
    throw new AppError(
      mode === 'REQUIREMENT' ? 'REQUIREMENT_CONTAINS_PII' : errorCode,
      `${fieldName} must use only a city or broad area — never an exact street address, flat number, or PIN code.`,
      422,
    );
  }

  if (GOV_OR_CLINICAL_ID_RE.test(text)) {
    throw new AppError(
      mode === 'REQUIREMENT' ? 'REQUIREMENT_CONTAINS_PII' : errorCode,
      `${fieldName} must not contain government IDs or medical record identifiers.`,
      422,
    );
  }

  return { flagged: false };
}

// ─── Date & Timezone Helpers ──────────────────────────────────────────────────

export function isValidCalendarDate(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function assertValidTimezone(tz: string): string {
  const trimmed = tz.trim();
  if (!trimmed) {
    throw new AppError('VALIDATION_ERROR', 'scheduleTimezone cannot be empty', 422);
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return trimmed;
  } catch {
    throw new AppError('VALIDATION_ERROR', `Invalid IANA timezone "${trimmed}"`, 422);
  }
}

// ─── Structured Availability Validation (Timezone & Overnight Aware) ──────────

export interface RawAvailabilitySlotInput {
  dayOfWeek: number;
  shiftCode: string;
  startTimeLocal?: string | null;
  endTimeLocal?: string | null;
  spansMidnight?: boolean;
  isActive?: boolean;
}

export interface NormalizedAvailabilitySlot {
  dayOfWeek: number;
  shiftCode: CanonicalShift;
  startTimeLocal: string | null;
  endTimeLocal: string | null;
  spansMidnight: boolean;
  timezone: string;
  isActive: boolean;
}

const TIME_HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

export function normalizeTimeToHHMMSS(raw: string, fieldName: string): { hhmmss: string; minutes: number } {
  const match = TIME_HHMM_RE.exec(raw.trim());
  if (!match) {
    throw new AppError('VALIDATION_ERROR', `${fieldName} must be in HH:MM or HH:MM:SS 24-hour format`, 422);
  }
  const h = Number(match[1]);
  const m = Number(match[2]);
  const s = match[3] ? Number(match[3]) : 0;
  return {
    hhmmss: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`,
    minutes: h * 60 + m + (s > 0 ? s / 60 : 0),
  };
}

const WEEK_MINUTES = 7 * 24 * 60; // 10,080 minutes across Sunday (0) .. Saturday (6)
const OVERNIGHT_CAPABLE_SHIFTS = new Set<string>(['OVERNIGHT', 'EVENING_SHIFT', 'LIVE_IN', 'ON_CALL', 'RESPITE']);

export function validateAndNormalizeAvailabilitySlots(
  rawSlots: RawAvailabilitySlotInput[],
  rawTimezone: string,
): { timezone: string; slots: NormalizedAvailabilitySlot[] } {
  const timezone = assertValidTimezone(rawTimezone);

  if (rawSlots.length > 63) {
    throw new AppError('VALIDATION_ERROR', 'Availability cannot exceed 63 slots (7 days x 9 canonical shifts)', 422);
  }

  const seenDayShift = new Set<string>();
  const timedIntervals: Array<{ start: number; end: number; label: string }> = [];
  const normalizedSlots: NormalizedAvailabilitySlot[] = [];

  for (const slot of rawSlots) {
    if (!Number.isInteger(slot.dayOfWeek) || slot.dayOfWeek < 0 || slot.dayOfWeek > 6) {
      throw new AppError('VALIDATION_ERROR', 'dayOfWeek must be an integer between 0 (Sun) and 6 (Sat)', 422);
    }

    if (!(CANONICAL_SHIFTS as readonly string[]).includes(slot.shiftCode)) {
      throw new AppError('VALIDATION_ERROR', `Invalid shiftCode "${slot.shiftCode}"`, 422);
    }

    const pairKey = `${slot.dayOfWeek}:${slot.shiftCode}`;
    if (seenDayShift.has(pairKey)) {
      throw new AppError(
        'AVAILABILITY_OVERLAP',
        `Duplicate availability entry for dayOfWeek=${slot.dayOfWeek} and shiftCode=${slot.shiftCode}`,
        422,
      );
    }
    seenDayShift.add(pairKey);

    const hasStart = slot.startTimeLocal !== undefined && slot.startTimeLocal !== null && slot.startTimeLocal !== '';
    const hasEnd = slot.endTimeLocal !== undefined && slot.endTimeLocal !== null && slot.endTimeLocal !== '';
    if (hasStart !== hasEnd) {
      throw new AppError(
        'INVALID_TIME_RANGE',
        'Both startTimeLocal and endTimeLocal must be provided together, or both omitted',
        422,
      );
    }

    let startTimeLocal: string | null = null;
    let endTimeLocal: string | null = null;
    let spansMidnight = false;
    const isActive = slot.isActive !== false;

    if (hasStart && hasEnd) {
      const s = normalizeTimeToHHMMSS(String(slot.startTimeLocal), 'startTimeLocal');
      const e = normalizeTimeToHHMMSS(String(slot.endTimeLocal), 'endTimeLocal');
      startTimeLocal = s.hhmmss;
      endTimeLocal = e.hhmmss;

      if (s.minutes === e.minutes) {
        throw new AppError(
          'INVALID_TIME_RANGE',
          'startTimeLocal and endTimeLocal cannot be identical for a timed availability slot',
          422,
        );
      }

      if (e.minutes < s.minutes) {
        if (!OVERNIGHT_CAPABLE_SHIFTS.has(slot.shiftCode) && slot.spansMidnight !== true) {
          throw new AppError(
            'INVALID_TIME_RANGE',
            `endTimeLocal (${endTimeLocal}) cannot be earlier than startTimeLocal (${startTimeLocal}) for ${slot.shiftCode}`,
            422,
          );
        }
        spansMidnight = true;
      } else {
        if (slot.spansMidnight === true) {
          throw new AppError(
            'INVALID_TIME_RANGE',
            'spansMidnight cannot be true when endTimeLocal is after startTimeLocal',
            422,
          );
        }
        spansMidnight = false;
      }

      if (isActive) {
        const dayOffset = slot.dayOfWeek * 1440;
        const absStart = dayOffset + s.minutes;
        const absEnd = spansMidnight ? dayOffset + 1440 + e.minutes : dayOffset + e.minutes;

        if (absEnd <= WEEK_MINUTES) {
          timedIntervals.push({ start: absStart, end: absEnd, label: `${slot.dayOfWeek}/${slot.shiftCode}` });
        } else {
          // Wrap Saturday night spillover into Sunday [0, end)
          timedIntervals.push({ start: absStart, end: WEEK_MINUTES, label: `${slot.dayOfWeek}/${slot.shiftCode}` });
          timedIntervals.push({ start: 0, end: absEnd - WEEK_MINUTES, label: `${slot.dayOfWeek}/${slot.shiftCode}` });
        }
      }
    } else if (slot.spansMidnight === true) {
      spansMidnight = OVERNIGHT_CAPABLE_SHIFTS.has(slot.shiftCode);
    }

    normalizedSlots.push({
      dayOfWeek: slot.dayOfWeek,
      shiftCode: slot.shiftCode as CanonicalShift,
      startTimeLocal,
      endTimeLocal,
      spansMidnight,
      timezone,
      isActive,
    });
  }

  // Pairwise interval overlap detection across the 7-day cycle
  timedIntervals.sort((a, b) => a.start - b.start);
  for (let i = 1; i < timedIntervals.length; i++) {
    const prev = timedIntervals[i - 1];
    const curr = timedIntervals[i];
    if (curr.start < prev.end) {
      throw new AppError(
        'AVAILABILITY_OVERLAP',
        `Overlapping timed availability windows detected between ${prev.label} and ${curr.label}`,
        422,
      );
    }
  }

  return { timezone, slots: normalizedSlots };
}
