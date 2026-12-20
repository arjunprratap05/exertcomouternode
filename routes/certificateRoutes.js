// routes/certificateRoutes.js
const express = require('express');
const router = express.Router();
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const certificateController = require('../controllers/certificateController');
const { authMiddleware, authorize } = require('../middleware/authMiddleware');

// ==========================================
// SECURITY: RATE LIMITERS FOR HEAVY ROUTES
// ==========================================

// Protects RAM from being overwhelmed by simultaneous heavy PDF buffer operations
const pdfActionLimiter = rateLimit({
    windowMs: 5 * 60 * 1000, // 5 minutes
    max: 30, // Limit each IP to 30 PDF uploads/downloads per 5 mins
    message: { success: false, message: "PDF processing limit reached. Please wait a moment." },
    standardHeaders: true,
    legacyHeaders: false,
});

// ==========================================
// SECURITY: MULTER STRICT FILE FILTERING
// ==========================================

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { 
        fileSize: 10 * 1024 * 1024, // 10MB limit
        files: 1 // Maximum 1 file per request
    }, 
    fileFilter: (req, file, cb) => {
        // STRICT MIME-TYPE & EXTENSION CHECK (Prevents malware/script uploads)
        if (file.mimetype === 'application/pdf' && file.originalname.toLowerCase().endsWith('.pdf')) {
            cb(null, true);
        } else {
            cb(new Error('Invalid file type. Only PDF documents are permitted.'), false);
        }
    }
});

// Wrapper to catch Multer errors (like wrong file type or size exceeded) cleanly
const multerErrorHandler = (err, req, res, next) => {
    if (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
    next();
};

const staffAccess = authorize('founder', 'admin', 'accounts', 'frontoffice');

// ==========================================
// ROUTES
// ==========================================

// --- Student Actions ---
router.post(
    '/student/request-certificate', 
    authMiddleware, 
    authorize('student'), 
    certificateController.requestCertificate
);

router.get(
    '/student/certificate/download', 
    authMiddleware, 
    authorize('student'), 
    pdfActionLimiter, 
    certificateController.downloadCertificatePdf
);

// --- Admin Verification & Upload ---
router.get(
    '/admin/certificate-requests', 
    authMiddleware, 
    staffAccess, 
    certificateController.getCertificateRequests
);

router.post(
    '/admin/certificates/upload/:studentId', 
    authMiddleware, 
    staffAccess, 
    pdfActionLimiter, 
    (req, res, next) => {
        upload.single('certificatePdf')(req, res, (err) => multerErrorHandler(err, req, res, next));
    },
    certificateController.uploadCertificatePdf
);

module.exports = router;