// controllers/registrationController.js
const mongoose = require('mongoose');
const Student = require('../models/student');
const Coupon = require('../models/Coupon');
const Counter = require('../models/Counter');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { getFinancialYearSequence } = require('../utils/fyHelper');

// Import Queue Publishers
const { 
    publishAuditLog, 
    publishRegistrationEmailJob 
} = require('../services/queueService');

exports.handleRegistration = async (req, res) => {
    // 1. START A MONGOOSE TRANSACTION SESSION
    const session = await mongoose.startSession();
    session.startTransaction();

    try {
        const { 
            name, email, aadhaarNo, course, totalFee, 
            amountPaid, appliedCoupon, paymentOption, transactionId, emiInterval
        } = req.body;

        let netPayableFee = Number(totalFee) || 0; 
        let cashOrDigitalPaid = Number(amountPaid) || 0;
        let finalTransactionId = transactionId;
        const normalizedEmail = email.toLowerCase().trim();

        // 2. CHECK EXISTING STUDENT FIRST (To prevent wasting coupons/counters if they are already enrolled)
        let student = await Student.findOne({ aadhaarNo }).session(session);

        if (student) {
            const alreadyEnrolled = student.enrollments.some(e => e.course === course);
            if (alreadyEnrolled) {
                await session.abortTransaction();
                session.endSession();
                return res.status(400).json({ success: false, message: "You are already registered for this course." });
            }
        }

        // 3. HANDLE OFFLINE CASH COUNTER (Inside the transaction)
        if (paymentOption === 'CASH') {
            const fy = getFinancialYearSequence();
            const counter = await Counter.findOneAndUpdate(
                { id: fy.dbKey },
                { $inc: { seq: 1 } },
                { new: true, upsert: true, session } // Bind to session
            );
            finalTransactionId = `ECA/CASH/${fy.label}/${counter.seq.toString().padStart(3, '0')}`;
        } else {
            // Check for duplicate digital UTR across existing enrollments
            const existingUTR = await Student.findOne({ "enrollments.transactionId": finalTransactionId }).session(session);
            if (existingUTR) {
                await session.abortTransaction();
                session.endSession();
                return res.status(400).json({ 
                    success: false, 
                    message: "This Transaction ID has already been used for another course." 
                });
            }
        }

        let determinedStatus = "PENDING";
        if (cashOrDigitalPaid > 0) {
            determinedStatus = cashOrDigitalPaid >= netPayableFee ? "PAID" : "PARTIALLY_PAID";
        }

        // 4. PROCESS PROMOTIONAL COUPON (Inside the transaction)
        let couponData = null;
        if (appliedCoupon) {
            const parsedCoupon = typeof appliedCoupon === 'string' ? JSON.parse(appliedCoupon) : appliedCoupon;
            const updatedCoupon = await Coupon.findOneAndUpdate(
                { 
                    code: parsedCoupon.code.toUpperCase(), 
                    isActive: true,
                    $expr: { $lt: ["$usedCount", "$maxUsage"] } 
                },
                { $inc: { usedCount: 1 } },
                { new: true, session } // Bind to session
            );

            if (updatedCoupon) {
                couponData = { code: updatedCoupon.code, discountValue: updatedCoupon.discountValue };
            } else {
                // If coupon is invalid or maxed out, fail the transaction securely
                await session.abortTransaction();
                session.endSession();
                return res.status(400).json({ success: false, message: "The applied coupon is invalid or has reached its usage limit." });
            }
        }

        const enrollmentCard = {
            course,
            courseFee: netPayableFee,      
            amountPaid: cashOrDigitalPaid, 
            paymentOption,
            transactionId: finalTransactionId,
            emiMonths: emiInterval || 1,
            appliedCoupon: couponData,
            paymentStatus: determinedStatus,
            status: 'Applied',
            enrolledAt: new Date()
        };

        // 5. SAVE OR UPDATE STUDENT (Inside the transaction)
        let rawPassword = null;
        let isReturning = false;

        if (student) {
            // Dual Sync: Push into array list AND override root trackers
            student.enrollments.push(enrollmentCard);
            student.course = course;
            student.totalFee = netPayableFee;
            student.amountPaid = cashOrDigitalPaid;
            student.paymentOption = paymentOption;
            student.transactionId = finalTransactionId;
            student.leadStatus = 'Applicant';

            await student.save({ session });
            isReturning = true;

        } else {
            // NEW STUDENT PROFILE CREATION
            rawPassword = crypto.randomBytes(4).toString('hex').toUpperCase();
            const hashedPassword = await bcrypt.hash(rawPassword, 12);

            student = new Student({
                ...req.body,
                email: normalizedEmail,
                password: hashedPassword,
                registrationId: normalizedEmail, 
                
                // Legacy Root System Sync
                course,
                totalFee: netPayableFee,
                amountPaid: cashOrDigitalPaid,
                paymentOption,
                transactionId: finalTransactionId,
                leadStatus: 'Applicant',
                
                // New Array System Sync
                enrollments: [enrollmentCard]
            });

            await student.save({ session });
        }

        // 6. COMMIT TRANSACTION
        // If we reach this line, EVERYTHING succeeded. Save changes to DB permanently.
        await session.commitTransaction();
        session.endSession();

        // 7. FIRE-AND-FORGET BACKGROUND QUEUES (Outside the transaction)
        publishRegistrationEmailJob({
            email: student.email,
            name: student.name,
            selectedCourse: course,
            registrationId: student.registrationId,
            rawPassword: rawPassword, // Will be null for returning students, which is correct
            isReturning: isReturning,
            transactionId: finalTransactionId
        });

        publishAuditLog({
            action: isReturning ? "Additional Course Enrollment" : "New Student Registration",
            performedBy: "SYSTEM-REGISTRATION",
            targetName: student.name,
            details: isReturning ? `Enrolled in ${course} (Returning Student)` : `Registered for ${course}`
        });

        // 8. SEND SUCCESS RESPONSE
        return res.status(201).json({ 
            success: true, 
            isReturning, 
            rawPassword, 
            registrationId: student.registrationId 
        });

    } catch (error) {
        // IF ANYTHING FAILS (Duplicate email, validation error, etc), ROLL BACK EVERYTHING
        await session.abortTransaction();
        session.endSession();
        console.error("REGISTRATION_FLOW_ERROR:", error);
        
        // Handle Mongoose Unique Duplicate Error gracefully
        if (error.code === 11000) {
            return res.status(400).json({ success: false, message: "This Email or Phone Number is already associated with an account. Please use the Returning Student portal." });
        }
        
        res.status(500).json({ success: false, message: "Critical Server Error during Registration." });
    }
};