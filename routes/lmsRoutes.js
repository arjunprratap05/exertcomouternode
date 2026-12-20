// routes/lmsRoutes.js
const express = require('express');
const router = express.Router();
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const lmsController = require('../controllers/lmsController');
const { authMiddleware, authorize } = require('../middleware/authMiddleware');

// ==========================================
// SECURITY: RATE LIMITERS
// ==========================================

const aiRateLimiter = rateLimit({
    windowMs: 5 * 60 * 1000, // 5 minutes
    max: 20, // Max 20 AI queries per student per window
    message: { success: false, error: "AI is processing too many requests. Please pause for a moment." },
    standardHeaders: true,
    legacyHeaders: false,
});

const materialActionLimiter = rateLimit({
    windowMs: 5 * 60 * 1000, 
    max: 50, // Prevent bots from scraping the entire curriculum rapidly
    message: { success: false, message: "Download limit reached. Please wait a moment." },
    standardHeaders: true,
    legacyHeaders: false,
});

// ==========================================
// SECURITY: STRICT MULTER FILTERING
// ==========================================

const upload = multer({ 
    storage: multer.memoryStorage(),
    limits: { 
        fileSize: 16 * 1024 * 1024, // 16MB limit
        files: 1
    },
    fileFilter: (req, file, cb) => {
        // STRICT PDF ENFORCEMENT: Controller uses pdf-lib, so non-PDFs will crash it
        if (file.mimetype === 'application/pdf' && file.originalname.toLowerCase().endsWith('.pdf')) {
            cb(null, true);
        } else {
            cb(new Error('Invalid file type. Only PDF documents are allowed in the LMS vault.'), false);
        }
    }
});

const multerErrorHandler = (err, req, res, next) => {
    if (err) return res.status(400).json({ success: false, message: err.message });
    next();
};

const staffAccess = authorize('founder', 'accounts', 'frontoffice');

// ==========================================
// 1. ADMIN ROUTES
// ==========================================

router.post('/add-lecture', authMiddleware, staffAccess, lmsController.addLecture);
router.get('/lectures', authMiddleware, staffAccess, lmsController.getAllLectures);
router.delete('/delete-lecture/:id', authMiddleware, staffAccess, lmsController.deleteLecture);
router.get('/lectures', authMiddleware, lmsController.getAllLectures);
router.post(
    '/add-material', 
    authMiddleware, 
    staffAccess, 
    materialActionLimiter,
    (req, res, next) => {
        upload.single('file')(req, res, (err) => multerErrorHandler(err, req, res, next));
    }, 
    lmsController.addMaterial
);
router.get('/materials', authMiddleware, staffAccess, lmsController.getAllMaterials);
router.delete('/delete-material/:id', authMiddleware, staffAccess, lmsController.deleteMaterial);

// ==========================================
// 2. STUDENT ROUTES
// ==========================================

// SECURITY FIX: Applied Auth & Rate Limit to protect LLM Budget
router.post('/chat', authMiddleware, aiRateLimiter, lmsController.handleStudentChat);

// Syncs only the specific curriculum the student is authorized to view
router.post('/sync-multi', authMiddleware, lmsController.syncMultiBatchLMS);

// Download specific material (Rate limited to prevent aggressive scraping)
router.get('/download/:id', authMiddleware, materialActionLimiter, lmsController.downloadMaterial);

module.exports = router;