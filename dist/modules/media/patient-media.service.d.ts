export declare const ROUTINE_MEDIA_MAX_BYTES: number;
export declare const ALLOWED_ROUTINE_IMAGE_MIMES: readonly ["image/jpeg", "image/png", "image/webp"];
export type AllowedRoutineImageMime = (typeof ALLOWED_ROUTINE_IMAGE_MIMES)[number];
export type MediaStorageBackend = 'POSTGRES' | 'S3';
export interface StoredRoutineMediaRecord {
    mediaId: string;
    patientId: string;
    photoUrl: string;
    mimeType: AllowedRoutineImageMime;
    sizeBytes: number;
    sha256: string;
    storageBackend: MediaStorageBackend;
}
export interface RetrievedRoutineMedia {
    mediaId: string;
    patientId: string;
    mimeType: string;
    sizeBytes: number;
    sha256: string;
    buffer: Buffer;
}
export declare function isS3StorageConfigured(): boolean;
export declare function buildRoutineMediaPath(patientId: string, mediaId: string): string;
export declare function isValidUuid(value: unknown): value is string;
/**
 * Verifies actual magic bytes against image MIME whitelist rather than trusting
 * multipart Content-Type or filename extension alone.
 */
export declare function detectValidatedImageMime(buffer: Buffer, declaredMime?: string | null): AllowedRoutineImageMime;
export declare class PatientMediaService {
    uploadRoutineInstructionImage(patientId: string, uploadedByUserId: string, fileBuffer: Buffer, declaredMime?: string | null): Promise<StoredRoutineMediaRecord>;
    getRoutineInstructionImage(patientId: string, mediaId: string): Promise<RetrievedRoutineMedia>;
    /**
     * Verifies every referenced `mediaId` belongs to `patientId` and is active.
     */
    assertMediaOwnedByPatient(patientId: string, mediaIds: string[], client?: any): Promise<void>;
    /**
     * Marks removed/replaced media IDs deleted (and deletes S3 objects) when they
     * are no longer referenced by any active instruction step of this patient.
     */
    cleanupUnreferencedMedia(patientId: string, candidateMediaIds: string[], client?: any): Promise<void>;
}
export declare const patientMediaService: PatientMediaService;
//# sourceMappingURL=patient-media.service.d.ts.map