import { z } from 'zod';

export type SupportedLanguageCode =
  | 'en'
  | 'hi'
  | 'kn'
  | 'ta'
  | 'te'
  | 'ml'
  | 'mr'
  | 'bn';

export interface LanguageDefinition {
  code: SupportedLanguageCode;
  name: string;
  nativeName: string;
}

export const DEFAULT_LANGUAGE_CODE: SupportedLanguageCode = 'en';

export const SUPPORTED_LANGUAGES: readonly LanguageDefinition[] = [
  { code: 'en', name: 'English', nativeName: 'English' },
  { code: 'hi', name: 'Hindi', nativeName: 'हिंदी' },
  { code: 'kn', name: 'Kannada', nativeName: 'ಕನ್ನಡ' },
  { code: 'ta', name: 'Tamil', nativeName: 'தமிழ்' },
  { code: 'te', name: 'Telugu', nativeName: 'తెలుగు' },
  { code: 'ml', name: 'Malayalam', nativeName: 'മലയാളം' },
  { code: 'mr', name: 'Marathi', nativeName: 'मराठी' },
  { code: 'bn', name: 'Bengali', nativeName: 'বাংলা' },
] as const;

export const SUPPORTED_LANGUAGE_CODES = SUPPORTED_LANGUAGES.map(
  (lang) => lang.code,
) as SupportedLanguageCode[];

export const RELEASED_APP_LOCALES = ['en', 'kn', 'hi'] as const;
export type ReleasedAppLocale = (typeof RELEASED_APP_LOCALES)[number];
export const PLANNED_APP_LOCALES = ['te', 'ta', 'ml', 'mr', 'bn'] as const;

const RELEASED_LOCALE_SET = new Set<string>(RELEASED_APP_LOCALES);

const LOOKUP_BY_KEY = new Map<string, SupportedLanguageCode>();
const ALIASES_BY_CODE = new Map<SupportedLanguageCode, string[]>();
for (const lang of SUPPORTED_LANGUAGES) {
  const code = lang.code.toLowerCase();
  const name = lang.name.toLowerCase();
  const native = lang.nativeName.toLowerCase();
  LOOKUP_BY_KEY.set(code, lang.code);
  LOOKUP_BY_KEY.set(name, lang.code);
  LOOKUP_BY_KEY.set(native, lang.code);
  ALIASES_BY_CODE.set(lang.code, [lang.code, lang.name, lang.nativeName]);
}
// Common Hindi spelling variants ('हिन्दी' vs 'हिंदी')
LOOKUP_BY_KEY.set('हिन्दी', 'hi');
ALIASES_BY_CODE.set('hi', ['hi', 'Hindi', 'हिंदी', 'हिन्दी']);

/**
 * Normalizes an ISO language code or legacy display name to a canonical code.
 * Returns null for empty or unsupported values.
 */
export function normalizePreferredLanguage(
  value: unknown,
): SupportedLanguageCode | null {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase();
  if (!key) return null;
  const shortTag = key.split(/[-_]/)[0];
  return LOOKUP_BY_KEY.get(key) ?? LOOKUP_BY_KEY.get(shortTag) ?? null;
}

/**
 * Resolves a persisted app UI/notification locale, falling back to 'en' for any
 * unknown or unreleased locale unless allowPlanned is explicitly enabled.
 */
export function resolveAppLocale(
  value: unknown,
  options?: { allowPlanned?: boolean },
): SupportedLanguageCode {
  const normalized = normalizePreferredLanguage(value);
  if (!normalized) return DEFAULT_LANGUAGE_CODE;
  if (RELEASED_LOCALE_SET.has(normalized)) return normalized;
  if (options?.allowPlanned || process.env.ALLOW_UNFINISHED_APP_LOCALES === 'true') {
    return normalized;
  }
  return DEFAULT_LANGUAGE_CODE;
}

/**
 * Expands spoken/care language filter terms to match both canonical codes and
 * legacy English/native names in discovery queries without altering stored data.
 */
export function expandSpokenLanguageAliases(values: string[]): string[] {
  const expanded = new Set<string>();
  for (const raw of values) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    expanded.add(trimmed);
    const code = normalizePreferredLanguage(trimmed);
    if (code) {
      for (const alias of ALIASES_BY_CODE.get(code) ?? []) {
        expanded.add(alias);
      }
    }
  }
  return Array.from(expanded);
}

/**
 * Normalizes a persisted language value for API responses, falling back to 'en'
 * only when no valid language preference exists.
 */
export function resolvePreferredLanguage(
  value: unknown,
): SupportedLanguageCode {
  return normalizePreferredLanguage(value) ?? DEFAULT_LANGUAGE_CODE;
}

/**
 * Strict validator for user preferred_language inputs.
 * Accepts canonical codes ('en', 'hi', 'kn', 'ta', 'te', 'ml', 'mr', 'bn')
 * as well as legacy English/native names mapped to canonical codes, and rejects
 * unsupported languages.
 */
export const PreferredLanguageSchema = z
  .string()
  .trim()
  .min(1, 'Preferred language cannot be empty')
  .max(30, 'Preferred language is too long')
  .transform((val, ctx) => {
    const code = normalizePreferredLanguage(val);
    if (!code) {
      ctx.addIssue({
        code: 'custom',
        message: `Unsupported preferred_language "${val}". Supported codes: ${SUPPORTED_LANGUAGE_CODES.join(', ')}`,
      });
      return z.NEVER;
    }
    return code;
  });
