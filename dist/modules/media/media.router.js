"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const multer_1 = __importDefault(require("multer"));
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const authenticate_1 = require("../../shared/middleware/authenticate");
const response_1 = require("../../shared/utils/response");
const AppError_1 = require("../../shared/errors/AppError");
const router = (0, express_1.Router)();
router.use(authenticate_1.authenticate);
// Ensure uploads directory exists relative to process working directory
const UPLOADS_DIR = path_1.default.join(process.cwd(), 'uploads');
if (!fs_1.default.existsSync(UPLOADS_DIR)) {
    fs_1.default.mkdirSync(UPLOADS_DIR, { recursive: true });
}
// Multer disk storage config (safe whitelisted image extensions only)
const SAFE_IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const storage = multer_1.default.diskStorage({
    destination: (_req, _file, cb) => {
        cb(null, UPLOADS_DIR);
    },
    filename: (_req, file, cb) => {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
        const rawExt = path_1.default.extname(file.originalname || '').toLowerCase();
        const ext = SAFE_IMAGE_EXTENSIONS.has(rawExt) ? rawExt : '.jpg';
        cb(null, `photo-${uniqueSuffix}${ext}`);
    },
});
const upload = (0, multer_1.default)({
    storage,
    limits: { fileSize: 10 * 1024 * 1024 }, // 10MB limit
    fileFilter: (_req, file, cb) => {
        const allowedMime = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
        if (allowedMime.has((file.mimetype || '').toLowerCase())) {
            cb(null, true);
        }
        else {
            cb(new AppError_1.AppError('VALIDATION_ERROR', 'Only JPEG, PNG, and WebP image files are allowed', 400));
        }
    },
});
router.post('/upload/photo', upload.single('photo'), (0, response_1.asyncHandler)(async (req, res) => {
    if (!req.file) {
        throw new AppError_1.AppError('VALIDATION_ERROR', 'No photo file provided', 400);
    }
    const rawHost = req.get('host') || '';
    const safeHost = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(rawHost) ? rawHost : '';
    const protocol = req.protocol === 'https' ? 'https' : 'http';
    const photoUrl = safeHost
        ? `${protocol}://${safeHost}/uploads/${req.file.filename}`
        : `/uploads/${req.file.filename}`;
    (0, response_1.ok)(res, {
        photoUrl,
        url: photoUrl,
        filename: req.file.filename,
    });
}));
exports.default = router;
//# sourceMappingURL=media.router.js.map