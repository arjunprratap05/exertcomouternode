// routes/authRoutes.js
const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const authController = require('../controllers/authController');
const { authMiddleware } = require('../middleware/authMiddleware');

// ==========================================
// SECURITY: ROUTE-LEVEL RATE LIMITERS
// ==========================================

// 1. General Login Limiter (Stops automated credential stuffing scripts)
const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 20, // Limit each IP to 20 login requests per window
    message: { success: false, msg: "Too many login attempts from this network. Please try again in 15 minutes." },
    standardHeaders: true,
    legacyHeaders: false,
});

// 2. Strict OTP Limiter (Prevents SMTP/Email budget draining & OTP Bombing)
const otpLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 5, // Strictly limit each IP to 5 OTP emails per window
    message: { success: false, msg: "Too many OTP requests from this network. Please wait before requesting another." },
    standardHeaders: true,
    legacyHeaders: false,
});

// ==========================================
// ROUTES
// ==========================================

// Student Routes
router.post('/login', loginLimiter, authController.studentLogin);

// SECURITY FIX: Added authMiddleware to logout so unauthenticated bots cannot spam your Audit Logs
router.post('/logout', authMiddleware, authController.studentLogout);
router.get('/my-profile', authMiddleware, authController.getStudentProfile);

// OTP & Password Routes
router.post('/send-otp', otpLimiter, authController.sendOTP);
router.post('/verify-otp', authController.verifyOTP); // Verification is handled by Redis logic in the controller
router.post('/forgot-password-request', otpLimiter, authController.forgotPasswordRequest);
router.post('/reset-password', authController.resetPasswordWithOTP);

module.exports = router;