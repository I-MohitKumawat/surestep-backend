export declare const ROUTINE_MEDIA_MAX_BYTES: number;
export declare const MEMORY_PHOTO_MAX_BYTES: number;
/**
 * Short-video policy for durable private storage (S3 or PostgreSQL BYTEA):
 * up to 15 MB MP4/MOV/WebM short clips (~15-30s mobile compressed video).
 */
export declare const MEMORY_VIDEO_MAX_BYTES: number;
export declare const ALLOWED_ROUTINE_IMAGE_MIMES: readonly ["image/jpeg", "image/png", "image/webp"];
export declare const ALLOWED_MEMORY_VIDEO_MIMES: readonly ["video/mp4", "video/quicktime", "video/webm"];
export type AllowedRoutineImageMime = (typeof ALLOWED_ROUTINE_IMAGE_MIMES)[number];
export type AllowedMemoryVideoMime = (typeof ALLOWED_MEMORY_VIDEO_MIMES)[number];
export type AllowedMemoryMediaMime = AllowedRoutineImageMime | AllowedMemoryVideoMime;
export type MediaStorageBackend = 'POSTGRES' | 'S3';
export type PatientMediaScope = 'ROUTINE_INSTRUCTION' | 'MEMORY_PHOTO' | 'MEMORY_VIDEO';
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
export declare function buildMemoryMediaPath(patientId: string, mediaId: string): string;
export declare function extractMemoryMediaId(rawUrl: string): string | null;
/**
 * Validates memory photo (JPEG/PNG/WebP <= 10 MB) or short video (MP4/MOV/WebM <= 15 MB)
 * by inspecting binary file signatures rather than trusting headers or filenames.
 */
export declare function detectValidatedMemoryMediaMime(buffer: Buffer, expectedType: 'PHOTO' | 'VIDEO', declaredMime?: string | null): AllowedMemoryMediaMime;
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
    uploadMemoryMedia(patientId: string, uploadedByUserId: string, mediaType: 'PHOTO' | 'VIDEO', fileBuffer: Buffer, declaredMime?: string | null): Promise<{
        mediaId: string;
        patientId: string;
        mediaType: 'PHOTO' | 'VIDEO';
        mediaKey: string;
        mimeType: AllowedMemoryMediaMime;
        sizeBytes: number;
        sha256: string;
        storageBackend: MediaStorageBackend;
    }>;
    getMemoryMediaInfo(patientId: string, mediaId: string): Promise<{
        mediaId: string;
        patientId: string;
        scope: string;
        storageBackend: string;
        storageKey: string;
        mimeType: string;
        sizeBytes: number;
        sha256: string;
        contentBytes: Buffer | null;
    }>;
    readMemoryMediaBytes(info: Awaited<ReturnType<PatientMediaService['getMemoryMediaInfo']>>, range?: {
        start: number;
        end: number;
    }): Promise<Buffer>;
    getMemoryMedia(patientId: string, mediaId: string, range?: {
        start: number;
        end: number;
    }): Promise<RetrievedRoutineMedia & {
        scope: string;
        totalSize: number;
    }>;
    assertMemoryMediaOwnedByPatient(patientId: string, mediaId: string, expectedMediaType: 'PHOTO' | 'VIDEO', client?: any): Promise<void>;
    /**
     * Deletes candidate memory media assets only if no memory record in `memories`
     * still references them (either via `media_asset_id` or `media_key`).
     */
    cleanupUnreferencedMemoryMedia(patientId: string, candidateMediaIds: string[], client?: any): Promise<{
        deletedCount: number;
    }>;
}
export declare const patientMediaService: PatientMediaService;
//# sourceMappingURL=patient-media.service.d.ts.map