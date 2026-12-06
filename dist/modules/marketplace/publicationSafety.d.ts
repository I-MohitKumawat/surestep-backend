import { type CanonicalShift } from '../../shared/constants/care.constants';
export declare function scanPublicTextForViolations(value: string | null | undefined, fieldName: string, mode: 'REQUIREMENT' | 'SERVICE' | 'PROFILE'): {
    flagged: boolean;
    reason?: string;
};
export declare function isValidCalendarDate(dateStr: string): boolean;
export declare function assertValidTimezone(tz: string): string;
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
export declare function normalizeTimeToHHMMSS(raw: string, fieldName: string): {
    hhmmss: string;
    minutes: number;
};
export declare function validateAndNormalizeAvailabilitySlots(rawSlots: RawAvailabilitySlotInput[], rawTimezone: string): {
    timezone: string;
    slots: NormalizedAvailabilitySlot[];
};
//# sourceMappingURL=publicationSafety.d.ts.map