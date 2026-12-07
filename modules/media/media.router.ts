import { NextFunction, Request, Response, Router } from 'express';
import multer from 'multer';
import { authenticate } from '../../shared/middleware/authenticate';
import { asyncHandler, ok } from '../../shared/utils/response';
import { AppError } from '../../shared/errors/AppError';
import { MEMORY_PHOTO_MAX_BYTES } from './patient-media.service';
import { getAuthorizedProfilePhoto, uploadUserProfilePhoto } from './profile-photo.service';

const router = Router();
router.use(authenticate);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MEMORY_PHOTO_MAX_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    const allowedMime = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
    const mime = (file.mimetype || '').toLowerCase().split(';')[0].trim();
    if (!mime || mime === 'application/octet-stream' || allowedMime.has(mime)) {
      cb(null, true);
    } else {
      cb(new AppError('VALIDATION_ERROR', 'Only JPEG, PNG, and WebP image files are allowed', 400));
    }
  },
}).single('photo');

function handleUploadMiddleware(req: Request, res: Response, next: NextFunction) {
  upload(req, res, (err: any) => {
    if (!err) return next();
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return next(new AppError('VALIDATION_ERROR', 'Profile photo exceeds the 10 MB size limit', 400));
    }
    return next(err instanceof AppError ? err : new AppError('VALIDATION_ERROR', err?.message || 'Invalid photo upload', 400));
  });
}

router.post(
  '/upload/photo',
  handleUploadMiddleware,
  asyncHandler(async (req: Request, res: Response) => {
    if (!req.file?.buffer) {
      throw new AppError('VALIDATION_ERROR', 'No photo file provided', 400);
    }

    const stored = await uploadUserProfilePhoto(
      req.user!.id,
      req.file.buffer,
      req.file.mimetype,
    );

    ok(res, {
      photoUrl: stored.photoUrl,
      url: stored.photoUrl,
      photoId: stored.photoId,
      mimeType: stored.mimeType,
      sizeBytes: stored.sizeBytes,
      storageBackend: stored.storageBackend,
    });
  }),
);

router.get(
  '/profile-photos/:photoId',
  asyncHandler(async (req: Request, res: Response) => {
    const retrieved = await getAuthorizedProfilePhoto(
      String(req.params.photoId || ''),
      req.user!.id,
    );

    res.setHeader('Content-Type', retrieved.mimeType);
    res.setHeader('Content-Length', String(retrieved.buffer.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.status(200).send(retrieved.buffer);
  }),
);

export default router;
