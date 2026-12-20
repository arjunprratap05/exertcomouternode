// controllers/couponController.js
const Coupon = require('../models/Coupon');
const Student = require('../models/student');

// 1. Create Coupon
exports.createCoupon = async (req, res) => {
    try {
        const couponData = { ...req.body };

        // Map 'FLAT' to 'FIXED' to satisfy Mongoose Enum schema
        if (couponData.discountType === 'FLAT') {
            couponData.discountType = 'FIXED';
        }

        // Ensure code is Uppercase and Trimmed
        if (couponData.code) {
            couponData.code = couponData.code.toUpperCase().trim();
        }

        // Coerce numerical fields
        if (couponData.discountValue) couponData.discountValue = Number(couponData.discountValue);
        if (couponData.maxUsage) couponData.maxUsage = Number(couponData.maxUsage);

        // Manual check for Duplicate (using .lean() since we just need the bool check)
        const existing = await Coupon.findOne({ code: couponData.code }).lean();
        if (existing) {
            return res.status(400).json({ 
                success: false, 
                message: `The coupon code "${couponData.code}" is already in use.` 
            });
        }

        const coupon = await Coupon.create(couponData);

        res.status(201).json({ 
            success: true, 
            message: "Coupon deployed successfully",
            data: coupon 
        });

    } catch (error) {
        console.error("Coupon Creation Error:", error);
        
        if (error.code === 11000) {
            return res.status(400).json({ 
                success: false, 
                message: "Deployment Failed: This code already exists in the registry." 
            });
        }

        if (error.name === 'ValidationError') {
            return res.status(400).json({ 
                success: false, 
                message: "Schema Validation Failed: Please check discount type or mandatory fields." 
            });
        }

        res.status(500).json({ 
            success: false, 
            message: "Internal Server Error during deployment." 
        });
    }
};

// 2. Get All Coupons
exports.getAllCoupons = async (req, res) => {
    try {
        // [OPTIMIZED] .lean() prevents memory bloat
        const coupons = await Coupon.find().sort({ createdAt: -1 }).lean();
        res.status(200).json({ success: true, data: coupons });
    } catch (err) { 
        res.status(500).json({ success: false, message: "Failed to fetch coupons" }); 
    }
};

// 3. Get Usage History (Linked to Registrations)
exports.getCouponHistory = async (req, res) => {
    try {
        // [FIX] Search both the legacy root field AND the new enrollments array
        const history = await Student.find({
            $or: [
                { "appliedCoupon.code": { $exists: true, $ne: null } },
                { "enrollments.appliedCoupon.code": { $exists: true, $ne: null } }
            ]
        })
        .select('name phone email appliedCoupon enrollments.appliedCoupon enrollments.course enrollments.enrolledAt createdAt')
        .sort({ createdAt: -1 })
        .lean(); // [OPTIMIZED] Strip Mongoose doc overhead

        // Flatten the data so the frontend receives a unified list of usages
        const formattedHistory = [];
        
        history.forEach(student => {
            // Push usage from nested enrollments
            if (student.enrollments && student.enrollments.length > 0) {
                student.enrollments.forEach(en => {
                    if (en.appliedCoupon && en.appliedCoupon.code) {
                        formattedHistory.push({
                            name: student.name,
                            phone: student.phone,
                            email: student.email,
                            course: en.course,
                            couponCode: en.appliedCoupon.code,
                            discountValue: en.appliedCoupon.discountValue,
                            usedAt: en.enrolledAt || student.createdAt
                        });
                    }
                });
            } else if (student.appliedCoupon && student.appliedCoupon.code) {
                // Fallback for older root-level legacy students
                formattedHistory.push({
                    name: student.name,
                    phone: student.phone,
                    email: student.email,
                    course: student.course || "N/A",
                    couponCode: student.appliedCoupon.code,
                    discountValue: student.appliedCoupon.discountValue,
                    usedAt: student.createdAt
                });
            }
        });

        // Sort the final flattened array chronologically descending
        formattedHistory.sort((a, b) => new Date(b.usedAt) - new Date(a.usedAt));

        res.status(200).json({ success: true, data: formattedHistory });
    } catch (err) { 
        res.status(500).json({ success: false, message: "Failed to fetch coupon history" }); 
    }
};

// 4. Validate Coupon (For Frontend Forms)
exports.validateCoupon = async (req, res) => {
    try {
        const { code, courseTitle } = req.body;
        
        if (!code) {
            return res.status(400).json({ success: false, message: "Coupon code is required" });
        }

        const currentTime = new Date();
        // [OPTIMIZED] lean() lookup
        const coupon = await Coupon.findOne({ code: code.toUpperCase().trim(), isActive: true }).lean();

        if (!coupon) {
            return res.status(404).json({ success: false, message: "Invalid Code" });
        }
        if (currentTime < new Date(coupon.validFrom)) {
            return res.status(400).json({ success: false, message: "Coupon is not active yet" });
        }
        if (currentTime > new Date(coupon.validTo)) {
            return res.status(400).json({ success: false, message: "Coupon has expired" });
        }
        if (coupon.usedCount >= coupon.maxUsage) {
            return res.status(400).json({ success: false, message: "Coupon usage limit reached" });
        }
        
        // Handle "ALL" or exact course match
        if (coupon.courseCode !== 'ALL' && coupon.courseCode !== courseTitle) {
            return res.status(400).json({ success: false, message: "Not valid for this course" });
        }

        res.status(200).json({ 
            success: true, 
            discountType: coupon.discountType, 
            discountValue: coupon.discountValue,
            code: coupon.code
        });
    } catch (err) { 
        console.error("Coupon Validation Error:", err);
        res.status(500).json({ success: false, message: "Server error validating coupon" }); 
    }
};

// 5. Delete Coupon
exports.deleteCoupon = async (req, res) => {
    try {
        const deleted = await Coupon.findByIdAndDelete(req.params.id);
        if (!deleted) {
            return res.status(404).json({ success: false, message: "Coupon not found" });
        }
        res.status(200).json({ success: true, message: "Coupon deleted successfully" });
    } catch (err) { 
        res.status(500).json({ success: false, message: "Failed to delete coupon" }); 
    }
};

const { publishAuditLog } = require('../services/queueService');

exports.toggleCouponStatus = async (req, res) => {
    try {
        const { isActive } = req.body;
        const coupon = await Coupon.findByIdAndUpdate(
            req.params.id,
            { $set: { isActive: Boolean(isActive) } },
            { new: true }
        );

        if (!coupon) {
            return res.status(404).json({ success: false, message: "Coupon not found" });
        }

        await publishAuditLog({
            performedBy: req.user.name || req.user.role,
            action: coupon.isActive ? 'COUPON_ACTIVATED' : 'COUPON_DEACTIVATED',
            targetName: coupon.code,
            timestamp: new Date()
        });

        res.status(200).json({ success: true, coupon });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to toggle coupon status" });
    }
};