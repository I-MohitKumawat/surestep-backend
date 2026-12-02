import { Router } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { authenticate } from '../../shared/middleware/authenticate';
import { asyncHandler, ok } from '../../shared/utils/response';
import { AppError } from '../../shared/errors/AppError';

const router = Router();
router.use(authenticate);

// Ensure uploads directory exists relative to process working directory
const UPLOADS_DIR = path.join(process.cwd(), 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

// Multer disk storage config (safe whitelisted image extensions only)
const SAFE_IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, UPLOADS_DIR);
  },
  filename: (_req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    const rawExt = path.extname(file.originalname || '').toLowerCase();
    const ext = SAFE_IMAGE_EXTENSIONS.has(rawExt) ? rawExt : '.jpg';
    cb(null, `photo-${uniqueSuffix}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB limit
  fileFilter: (_req, file, cb) => {
    const allowedMime = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
    if (allowedMime.has((file.mimetype || '').toLowerCase())) {
      cb(null, true);
    } else {
      cb(new AppError('VALIDATION_ERROR', 'Only JPEG, PNG, and WebP image files are allowed', 400));
    }
  },
});

router.post('/upload/photo', upload.single('photo'), asyncHandler(async (req, res) => {
  if (!req.file) {
    throw new AppError('VALIDATION_ERROR', 'No photo file provided', 400);
  }

  const rawHost = req.get('host') || '';
  const safeHost = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(rawHost) ? rawHost : '';
  const protocol = req.protocol === 'https' ? 'https' : 'http';
  const photoUrl = safeHost
    ? `${protocol}://${safeHost}/uploads/${req.file.filename}`
    : `/uploads/${req.file.filename}`;

  ok(res, {
    photoUrl,
    url: photoUrl,
    filename: req.file.filename,
  });
}));

export default router;
