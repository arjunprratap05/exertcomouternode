// routes/registrationRoutes.js
const express = require('express');
const router = express.Router();
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const { handleRegistration } = require('../controllers/registrationController');

// ==========================================
// SECURITY: REGISTRATION RATE LIMITER
// ==========================================
// Prevents bots from spamming fake registrations and draining your email/queue budget.
const registrationLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 5, // Limit each IP to 5 registration attempts per window
    message: { success: false, message: "Too many registration attempts. Please try again later." },
    standardHeaders: true,
    legacyHeaders: false,
});

// ==========================================
// SECURITY: STRICT MULTER FILTERING
// ==========================================
const upload = multer({ 
    storage: multer.memoryStorage(),
    limits: { 
        fileSize: 5 * 1024 * 1024, // 5MB limit
        files: 1 
    },
    fileFilter: (req, file, cb) => {
        // STRICT IMAGE ENFORCEMENT: Reject executables, scripts, and non-image payloads
        const allowedMimeTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/jpg'];
        if (allowedMimeTypes.includes(file.mimetype)) {
            cb(null, true);
        } else {
            cb(new Error('Invalid file type. Only JPG, PNG, and WEBP images are allowed.'), false);
        }
    }
});

// Wrapper to catch Multer errors (like size limits or invalid file types) cleanly
const multerErrorHandler = (err, req, res, next) => {
    if (err) return res.status(400).json({ success: false, message: err.message });
    next();
};

// ==========================================
// ROUTES
// ==========================================

router.post(
    '/submit', 
    registrationLimiter,
    (req, res, next) => {
        upload.single('studentImage')(req, res, (err) => multerErrorHandler(err, req, res, next));
    },
    handleRegistration
);

module.exports = router;