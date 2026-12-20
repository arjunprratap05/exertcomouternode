// routes/adminRoutes.js
const express = require('express');
const router = express.Router();

const adminController = require('../controllers/adminController');
const couponController = require('../controllers/couponController');
const { authMiddleware, authorize } = require('../middleware/authMiddleware');
const { globalSearch } = require('../controllers/globalSearchController');
const { tracePersonWithRelatives } = require('../controllers/traceController');
const { getDirectWhatsAppChats } = require('../controllers/whatsappController');
const { publishAuditLog } = require('../services/queueService');
const Instructor = require('../models/Instructor');

// ==========================================
// 1. PUBLIC ROUTES (No Auth Required)
// ==========================================
router.post('/login', adminController.adminLogin);

// ==========================================
// 2. PROTECTED CRM & PII ROUTES (Requires Login)
// ==========================================
router.get('/global-search', authMiddleware, globalSearch);
router.get('/trace/:phone', authMiddleware, tracePersonWithRelatives);

router.get('/registrations', authMiddleware, adminController.getAllStudents);
router.patch('/registrations/:id/update-payment', authMiddleware, adminController.updateStudentPayment);
router.patch('/registrations/:id/grant-access', authMiddleware, adminController.grantPortalAccess);
router.patch('/registrations/:id/update-ledger', authMiddleware, adminController.updateLedger);

router.get('/enquiries', authMiddleware, adminController.getEnquiries);
router.patch('/enquiries/:id/status', authMiddleware, adminController.updateEnquiryStatus);

router.get('/audit-logs', authMiddleware, adminController.getAuditLogs);
router.get('/pending-students', authMiddleware, adminController.getPendingStudents);
router.patch('/approve-student/:id', authMiddleware, adminController.approveStudent);

// ==========================================
// 3. WHATSAPP & COMMUNICATIONS
// ==========================================
router.get('/whatsapp/direct-chats', authMiddleware, getDirectWhatsAppChats);
router.get('/whatsapp-leads', authMiddleware, adminController.getWhatsAppLeads);
router.get('/whatsapp-chat/:phone', authMiddleware, adminController.getWhatsAppChat);
router.patch('/student/:id/ai-toggle', authMiddleware, adminController.toggleAiControl);
router.post('/send-whatsapp', authMiddleware, adminController.sendManualWhatsAppMessage);

// ==========================================
// 4. BATCHES & INSTRUCTORS
// ==========================================
router.post('/batches/create', authMiddleware, authorize('founder', 'admin', 'accounts', 'frontoffice'), adminController.createBatch);
router.get('/batches/active', authMiddleware, authorize('founder', 'admin', 'accounts', 'frontoffice', 'student'), adminController.getActiveBatches);
router.delete('/batches/:id', authMiddleware, authorize('founder', 'admin'), adminController.deleteBatch);
router.patch('/registrations/:id/authorize-batch', authMiddleware, authorize('founder', 'admin', 'accounts', 'frontoffice'), adminController.authorizeStudentBatch);

// Faculty CRUD & ID Revocation
router.get('/instructors', authMiddleware, async (req, res) => {
    try {
        const instructors = await Instructor.find().sort({ createdAt: -1 }).lean();
        res.status(200).json(instructors);
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to fetch instructors" });
    }
});

router.post('/instructors', authMiddleware, authorize('founder', 'admin', 'frontoffice'), async (req, res) => {
    try {
        const { name, subject, phone, totalHours, activeBatches, status } = req.body;
        if (!name || !subject || !phone) {
            return res.status(400).json({ success: false, message: "Name, subject, and phone are required." });
        }

        const newInstructor = new Instructor({
            name: String(name).trim(),
            subject: String(subject).trim(),
            phone: String(phone).trim(),
            totalHours: Number(totalHours) || 0,
            activeBatches: Number(activeBatches) || 0,
            status: status === 'On Leave' ? 'On Leave' : 'Active',
            isActive: true
        });

        await newInstructor.save();

        await publishAuditLog({
            performedBy: req.user.name || req.user.role,
            action: 'FACULTY_ONBOARDED',
            targetName: `${newInstructor.name} (${newInstructor.phone})`,
            timestamp: new Date()
        });

        res.status(201).json({ success: true, instructor: newInstructor });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to add instructor" });
    }
});

router.patch('/instructors/:id', authMiddleware, authorize('founder', 'admin', 'frontoffice'), async (req, res) => {
    try {
        const { status } = req.body;
        if (!['Active', 'On Leave'].includes(status)) {
            return res.status(400).json({ success: false, message: "Invalid status. Use /revoke to terminate an ID." });
        }

        const updatedInstructor = await Instructor.findOneAndUpdate(
            { _id: req.params.id, status: { $ne: 'Revoked' } },
            { $set: { status } },
            { new: true }
        );

        if (!updatedInstructor) {
            return res.status(404).json({ success: false, message: "Active instructor not found" });
        }

        res.status(200).json({ success: true, instructor: updatedInstructor });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to update status" });
    }
});

// Revoke Faculty / Employee ID when they leave
router.patch('/instructors/:id/revoke', authMiddleware, authorize('founder', 'admin'), async (req, res) => {
    try {
        const revokedInstructor = await Instructor.findByIdAndUpdate(
            req.params.id,
            {
                $set: {
                    status: 'Revoked',
                    isActive: false,
                    revokedAt: new Date(),
                    revokedBy: req.user.name || req.user.role
                }
            },
            { new: true }
        );

        if (!revokedInstructor) {
            return res.status(404).json({ success: false, message: "Instructor not found" });
        }

        await publishAuditLog({
            performedBy: req.user.name || req.user.role,
            action: 'FACULTY_ID_REVOKED',
            targetName: `${revokedInstructor.name} (${revokedInstructor.phone})`,
            timestamp: new Date()
        });

        res.status(200).json({ success: true, message: "Faculty ID revoked", instructor: revokedInstructor });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to revoke faculty ID" });
    }
});

// ==========================================
// 5. COUPONS & DISCOUNTS
// ==========================================
router.post('/coupons', authMiddleware, authorize('founder', 'admin', 'accounts'), couponController.createCoupon);
router.get('/coupons', authMiddleware, authorize('founder', 'admin', 'accounts'), couponController.getAllCoupons);
router.patch('/coupons/:id', authMiddleware, authorize('founder', 'admin', 'accounts'), couponController.toggleCouponStatus);
router.delete('/coupons/:id', authMiddleware, authorize('founder', 'admin'), couponController.deleteCoupon);
router.get('/coupons/history', authMiddleware, authorize('founder', 'admin', 'accounts'), couponController.getCouponHistory);
router.post('/coupons/validate', couponController.validateCoupon); // Public for checkout

router.patch('/registrations/:id/request-discount', authMiddleware, adminController.requestDiscount);
router.patch('/registrations/:id/approve-discount', authMiddleware, authorize('founder', 'admin'), adminController.approveDiscount);

// ==========================================
// 6. EXECUTIVE AI & REPORTING
// ==========================================
router.post('/reports/dispatch-founder-report', authMiddleware, authorize('founder', 'admin', 'accounts'), adminController.dispatchFounderReport);
router.post('/chat', authMiddleware, adminController.handleAdminChat);
router.post('/ai-feedback', authMiddleware, adminController.submitAiFeedback);
router.get('/ai-dataset-export', authMiddleware, authorize('founder'), adminController.exportFineTuningDataset);

module.exports = router;