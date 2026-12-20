// routes/assistantRoutes.js
const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const { handleAssistantRequest } = require('../controllers/assistantController');

// ==========================================
// SECURITY: AI BUDGET PROTECTION (Rate Limiter)
// ==========================================
// Limits each IP address to 20 chat requests per 5 minutes.
// Prevents malicious bots from draining your OpenRouter/LLM credits.
const aiRateLimiter = rateLimit({
    windowMs: 5 * 60 * 1000, // 5 minutes
    max: 20, // Max 20 messages per IP per window
    message: {
        success: false,
        reply: "You're sending messages a bit too fast! Please wait a moment before asking another question."
    },
    standardHeaders: true, 
    legacyHeaders: false,
});

// ==========================================
// ROUTES
// ==========================================

// The frontend will hit this at: /api/assistant/chat
// We apply the AI-specific rate limiter before it reaches the controller
router.post('/chat', aiRateLimiter, handleAssistantRequest);

module.exports = router;