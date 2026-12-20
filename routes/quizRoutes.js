// routes/quizRoutes.js
const express = require('express');
const router = express.Router();
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const quizController = require('../controllers/quizController');

// Import your custom RBAC middleware
const { authMiddleware, authorize } = require('../middleware/authMiddleware');

// ==========================================
// SECURITY: AI GENERATION RATE LIMITER
// ==========================================
const aiQuizLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 10, // Limit each admin to 10 AI quiz generations per 15 minutes
    message: { success: false, message: "AI generation limit reached. Please wait a moment." },
    standardHeaders: true,
    legacyHeaders: false,
});

// ==========================================
// SECURITY: STRICT MULTER FILTERING
// ==========================================
const upload = multer({ 
    storage: multer.memoryStorage(),
    limits: { 
        fileSize: 5 * 1024 * 1024, // 5MB limit (Sufficient for text-heavy PDFs)
        files: 1 
    },
    fileFilter: (req, file, cb) => {
        // STRICT PDF ENFORCEMENT: pdf-parse will crash on non-PDFs
        if (file.mimetype === 'application/pdf' && file.originalname.toLowerCase().endsWith('.pdf')) {
            cb(null, true);
        } else {
            cb(new Error('Invalid file type. Only PDF documents are allowed for AI generation.'), false);
        }
    }
});

// Wrapper to catch Multer errors cleanly without crashing Express
const multerErrorHandler = (err, req, res, next) => {
    if (err) return res.status(400).json({ success: false, message: err.message });
    next();
};

// ==========================================
// ADMIN ROUTES
// ==========================================
const adminAccess = authorize('founder', 'accounts', 'frontoffice');

router.post('/admin/quizzes', authMiddleware, adminAccess, quizController.createQuiz);
router.get('/admin/quizzes', authMiddleware, adminAccess, quizController.getAdminQuizzes);
router.delete('/admin/quizzes/:id', authMiddleware, adminAccess, quizController.deleteQuiz);
router.patch('/admin/quizzes/:id/status', authMiddleware, adminAccess, quizController.toggleQuizStatus);

// SECURITY FIX: Locked down the AI generator to authenticated staff and applied file/rate limits
router.post(
    '/quizzes/generate-from-pdf', 
    authMiddleware, 
    adminAccess, 
    aiQuizLimiter,
    (req, res, next) => {
        upload.single('document')(req, res, (err) => multerErrorHandler(err, req, res, next));
    }, 
    quizController.generateQuizFromPdf
);

// ==========================================
// STUDENT ROUTES
// ==========================================
const studentAccess = authorize('student');

router.get('/student/quizzes/:quizId', authMiddleware, studentAccess, quizController.getQuizForStudent);
router.post('/student/quizzes/:quizId/submit', authMiddleware, studentAccess, quizController.submitQuiz);
router.get('/student/quizzes', authMiddleware, studentAccess, quizController.getStudentQuizzes);

module.exports = router;