// routes/inquiryRoutes.js
const express = require('express');
const router = express.Router();
const rateLimit = require('express-rate-limit');

const inquiryController = require('../controllers/inquiryController');
const fbController = require('../controllers/facebookController');
const { authMiddleware, authorize } = require('../middleware/authMiddleware');

// ==========================================
// SECURITY: RATE LIMITERS
// ==========================================

// Prevents botnets from flooding your database and draining your email budget
const leadSubmitLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 5, // Limit each IP to 5 inquiry submissions per 15 mins
    message: { 
        success: false, 
        message: "You have submitted too many inquiries recently. Please wait a moment or call us directly." 
    },
    standardHeaders: true,
    legacyHeaders: false,
});

// ==========================================
// 1. PUBLIC ROUTES (Website Form)
// ==========================================
// SECURITY FIX: Applied strict rate limiting to prevent spam and queue flooding
router.post('/submit', leadSubmitLimiter, inquiryController.processNewLead);

// ==========================================
// 2. THIRD-PARTY WEBHOOKS (Meta/Facebook)
// ==========================================
// Note: Webhooks do not use the standard rate limiter because Meta handles bulk sending,
// and the controller already protects us via HMAC cryptographic signature verification.
router.get('/fb-webhook', fbController.verifyWebhook);
router.post('/fb-webhook', fbController.handleLeadWebhook);

// ==========================================
// 3. PROTECTED ADMIN ROUTES (CRM Actions)
// ==========================================
// SECURITY FIX: Locked down lead tampering to authorized staff only
router.patch(
    '/:id', 
    authMiddleware, 
    authorize('founder', 'admin', 'frontoffice', 'accounts'), 
    inquiryController.updateEnquiry
);

module.exports = router;