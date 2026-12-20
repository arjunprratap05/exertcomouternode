// routes/whatsappRoutes.js
const express = require('express');
const router = express.Router();
const rateLimit = require('express-rate-limit');
const Student = require('../models/student');
const { 
    verifyWebhook, 
    handleIncomingMessage, 
    getMessages, 
    sendManualMessage, 
    toggleAi 
} = require('../controllers/whatsappController');

const { authMiddleware, authorize } = require('../middleware/authMiddleware');

// ==========================================
// SECURITY: STAFF RATE LIMITERS
// ==========================================
// Protects your Meta API budget and prevents your WhatsApp number from being banned
// if a staff account is compromised or a frontend bug causes a loop.
const manualMessageLimiter = rateLimit({
    windowMs: 1 * 60 * 1000, // 1 minute
    max: 30, // Limit each admin to 30 manual messages per minute
    message: { success: false, message: "Message sending limit reached. Please slow down." },
    standardHeaders: true,
    legacyHeaders: false,
});

// ==========================================
// 1. WEBHOOK ROUTES (For Meta)
// ==========================================
// (Protected cryptographically inside the controller via X-Hub-Signature)
router.get('/webhook', verifyWebhook);
router.post('/webhook', handleIncomingMessage);

// ==========================================
// 2. DASHBOARD API ROUTES (For React Admin)
// ==========================================
const staffAccess = authorize('founder', 'admin', 'frontoffice');

// SECURITY FIX: Prevent RAM Exhaustion with .lean(), .select(), and .limit()
router.get('/leads', authMiddleware, staffAccess, async (req, res) => {
    try {
        const leads = await Student.find({ 
            $or: [{ leadSource: 'WhatsApp' }, { isAiControlled: { $exists: true } }] 
        })
        .select('name phone leadStatus isAiControlled createdAt updatedAt') // Exclude heavy enrollment/password arrays
        .sort({ updatedAt: -1 })
        .limit(500) // Cap to prevent crashing on large datasets
        .lean();    // Strip Mongoose overhead
        
        res.json({ success: true, leads });
    } catch (err) {
        console.error("Error fetching WhatsApp leads:", err);
        res.status(500).json({ success: false, message: "Failed to fetch leads" });
    }
});

router.get('/messages/:phone', authMiddleware, staffAccess, getMessages);

// SECURITY FIX: Applied rate limiter to manual sends
router.post('/send', authMiddleware, staffAccess, manualMessageLimiter, sendManualMessage);

router.patch('/toggle-ai/:id', authMiddleware, staffAccess, toggleAi);

module.exports = router;