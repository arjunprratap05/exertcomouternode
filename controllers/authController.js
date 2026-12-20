// controllers/authController.js
const crypto = require('crypto');
const bcrypt = require('bcryptjs'); 
const jwt = require('jsonwebtoken'); 
const Student = require('../models/student'); 
const Otp = require('../models/Otp'); 

const { 
    redisConnection, 
    publishAuditLog, 
    publishOtpEmailJob 
} = require('../services/queueService');

// ============================================================================
// SECURITY ALGORITHMS 
// ============================================================================

function hashOTP(otp) {
    return crypto.createHash('sha256').update(String(otp)).digest('hex');
}

function verifyConstantTime(inputOtp, storedHash) {
    if (!inputOtp || !storedHash) return false;
    const inputHash = hashOTP(inputOtp);
    const bufA = Buffer.from(inputHash, 'hex');
    const bufB = Buffer.from(storedHash, 'hex');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

async function checkBruteForceLock(identifier) {
    try {
        const attempts = await redisConnection.get(`auth:lock:${identifier}`);
        return attempts && Number(attempts) >= 5;
    } catch {
        return false;
    }
}

async function recordFailedAttempt(identifier) {
    try {
        const key = `auth:lock:${identifier}`;
        const count = await redisConnection.incr(key);
        if (count === 1) {
            await redisConnection.expire(key, 15 * 60); 
        }
        return count;
    } catch {
        return 0;
    }
}

async function clearFailedAttempts(identifier) {
    try {
        await redisConnection.del(`auth:lock:${identifier}`);
    } catch {}
}

// ============================================================================
// AUTHENTICATION CONTROLLERS
// ============================================================================

exports.studentLogin = async (req, res) => {
    try {
        const { registrationId, password } = req.body;
        if (!registrationId || !password) {
            return res.status(400).json({ success: false, msg: "Registration ID and Password are required" });
        }

        const normalizedRegId = registrationId.trim().toUpperCase();

        if (await checkBruteForceLock(normalizedRegId)) {
            return res.status(429).json({ 
                success: false, 
                msg: "Account temporarily locked due to multiple failed login attempts. Try again in 15 minutes." 
            });
        }
        
        // FIX: Replaced dangerous Regex with exact, indexed string matching
        const student = await Student.findOne({ 
            registrationId: normalizedRegId 
        });

        if (!student) {
            await recordFailedAttempt(normalizedRegId);
            return res.status(401).json({ success: false, msg: "Student Identity not found" });
        }

        if (!student.isPortalActive) {
            return res.status(403).json({ 
                success: false, 
                msg: "Portal Access Pending. Please contact the front office for activation." 
            });
        }
        
        const isMatch = await bcrypt.compare(password, student.password);
        if (!isMatch) {
            const fails = await recordFailedAttempt(normalizedRegId);
            return res.status(401).json({ 
                success: false, 
                msg: `Security Credentials Invalid (${Math.max(0, 5 - fails)} attempts remaining)` 
            });
        }

        await clearFailedAttempts(normalizedRegId);

        const token = jwt.sign(
            { 
                id: student._id, 
                role: 'student', 
                activeBatches: student.activeBatches || [], 
                registrationId: student.registrationId 
            }, 
            process.env.JWT_SECRET, 
            { expiresIn: '24h' }
        );

        const studentData = student.toObject();
        delete studentData.password;

        redisConnection.set(`student:profile:${student._id}`, JSON.stringify(studentData), 'EX', 1800).catch(() => {});

        publishAuditLog({
            action: 'STUDENT_LOGIN',
            performedBy: 'STUDENT',
            targetName: student.name,
            details: `Logged into ERP Portal (${student.registrationId})`
        });

        res.json({ success: true, token, student: studentData });

    } catch (error) {
        console.error("Login_System_Failure:", error);
        res.status(500).json({ success: false, msg: "Server Security Failure" });
    }
};

exports.sendOTP = async (req, res) => {
    try {
        const { email } = req.body;
        if (!email) return res.status(400).json({ success: false, msg: "Email required" });

        const cleanEmail = email.toLowerCase().trim();

        const otp = crypto.randomInt(100000, 999999).toString();
        const hashedOtp = hashOTP(otp);

        try {
            await redisConnection.set(`otp:verify:${cleanEmail}`, hashedOtp, 'EX', 300);
            await clearFailedAttempts(`otp:${cleanEmail}`);
        } catch (redisErr) {
            const expiresAt = new Date(Date.now() + 5 * 60 * 1000);
            await Otp.findOneAndUpdate(
                { email: cleanEmail },
                { otp, expiresAt },
                { upsert: true, new: true }
            );
        }

        await publishOtpEmailJob({
            email: cleanEmail,
            otp,
            type: 'REGISTRATION_VERIFY'
        });

        return res.status(200).json({ success: true, msg: "OTP Sent" });
    } catch (error) {
        console.error("OTP Dispatch Error:", error);
        return res.status(500).json({ success: false, msg: "Email dispatch failed" });
    }
};

exports.verifyOTP = async (req, res) => {
    try {
        const { email, otp } = req.body;
        if (!email || !otp) return res.status(400).json({ success: false, msg: "Email and OTP required" });

        const cleanEmail = email.toLowerCase().trim();

        if (await checkBruteForceLock(`otp:${cleanEmail}`)) {
            return res.status(429).json({ success: false, msg: "Too many invalid OTP attempts. Please request a new OTP after 15 minutes." });
        }

        const storedRedisHash = await redisConnection.get(`otp:verify:${cleanEmail}`);
        
        if (storedRedisHash) {
            if (verifyConstantTime(otp, storedRedisHash)) {
                await redisConnection.del(`otp:verify:${cleanEmail}`);
                await clearFailedAttempts(`otp:${cleanEmail}`);
                return res.status(200).json({ success: true, msg: "Verified" });
            } else {
                await recordFailedAttempt(`otp:${cleanEmail}`);
                return res.status(400).json({ success: false, msg: "Invalid or expired OTP" });
            }
        }

        const record = await Otp.findOne({ email: cleanEmail });
        if (record && record.otp === String(otp).trim()) {
            await Otp.deleteOne({ _id: record._id });
            await clearFailedAttempts(`otp:${cleanEmail}`);
            return res.status(200).json({ success: true, msg: "Verified" });
        }

        await recordFailedAttempt(`otp:${cleanEmail}`);
        res.status(400).json({ success: false, msg: "Invalid or expired OTP" });
    } catch (error) {
        res.status(500).json({ success: false });
    }
};

exports.forgotPasswordRequest = async (req, res) => {
    try {
        const { registrationId } = req.body;
        if (!registrationId) return res.status(400).json({ success: false, msg: "Registration ID required" });
        
        const normalizedRegId = registrationId.trim().toUpperCase();

        // FIX: Exact string match, no regex injection
        const student = await Student.findOne({ 
            registrationId: normalizedRegId 
        });

        if (!student || !student.email) {
            return res.status(404).json({ success: false, msg: "Registration ID or registered email not found" });
        }

        const cleanEmail = student.email.toLowerCase().trim();
        const otp = crypto.randomInt(100000, 999999).toString();
        const hashedOtp = hashOTP(otp);

        try {
            await redisConnection.set(`otp:reset:${cleanEmail}`, hashedOtp, 'EX', 300);
            await clearFailedAttempts(`otp:reset:${cleanEmail}`);
        } catch {
            await Otp.findOneAndUpdate(
                { email: cleanEmail },
                { otp, expiresAt: new Date(Date.now() + 5 * 60 * 1000) },
                { upsert: true }
            );
        }

        await publishOtpEmailJob({
            email: cleanEmail,
            otp,
            type: 'PASSWORD_RESET'
        });

        res.json({ success: true, msg: "OTP sent to your registered email" });
    } catch (error) {
        res.status(500).json({ success: false, msg: "Failed to dispatch reset email" });
    }
};

exports.resetPasswordWithOTP = async (req, res) => {
    try {
        const { registrationId, otp, newPassword } = req.body;
        if (!registrationId || !otp || !newPassword) {
            return res.status(400).json({ success: false, msg: "All fields are required" });
        }

        const normalizedRegId = registrationId.trim().toUpperCase();

        // FIX: Exact string match, no regex injection
        const student = await Student.findOne({ 
            registrationId: normalizedRegId 
        });

        if (!student) return res.status(404).json({ success: false, msg: "Student not found" });

        const cleanEmail = student.email.toLowerCase().trim();

        if (await checkBruteForceLock(`otp:reset:${cleanEmail}`)) {
            return res.status(429).json({ success: false, msg: "Too many failed reset attempts. Try again later." });
        }

        let isOtpValid = false;
        const storedRedisHash = await redisConnection.get(`otp:reset:${cleanEmail}`);

        if (storedRedisHash) {
            isOtpValid = verifyConstantTime(otp, storedRedisHash);
            if (isOtpValid) await redisConnection.del(`otp:reset:${cleanEmail}`);
        } else {
            const record = await Otp.findOne({ email: cleanEmail });
            if (record && record.otp === String(otp).trim()) {
                isOtpValid = true;
                await Otp.deleteOne({ _id: record._id });
            }
        }

        if (!isOtpValid) {
            await recordFailedAttempt(`otp:reset:${cleanEmail}`);
            return res.status(400).json({ success: false, msg: "Invalid or expired OTP" });
        }

        student.password = await bcrypt.hash(newPassword, 10);
        await student.save();
        
        await clearFailedAttempts(`otp:reset:${cleanEmail}`);
        await clearFailedAttempts(normalizedRegId);
        redisConnection.del(`student:profile:${student._id}`).catch(() => {});

        publishAuditLog({
            action: 'PASSWORD_RESET',
            performedBy: 'STUDENT',
            targetName: student.name,
            details: `Password reset via OTP (${student.registrationId})`
        });

        res.json({ success: true, msg: "Password updated successfully" });
    } catch (error) {
        res.status(500).json({ success: false, msg: "Reset failed" });
    }
};

exports.studentLogout = async (req, res) => {
    try {
        const { studentId } = req.body;
        
        publishAuditLog({
            action: 'LOGOUT',
            performedBy: 'STUDENT',
            targetName: studentId || 'Student',
            details: 'Student logged out of the ERP portal'
        });

        if (studentId) {
            redisConnection.del(`student:profile:${studentId}`).catch(() => {});
        }

        res.json({ success: true, msg: "Logged out successfully" });
    } catch (error) {
        res.status(500).json({ success: false });
    }
};

exports.getStudentProfile = async (req, res) => {
    try {
        const studentId = req.user.id;
        const CACHE_KEY = `student:profile:${studentId}`;

        try {
            const cachedProfile = await redisConnection.get(CACHE_KEY);
            if (cachedProfile) {
                return res.json({ success: true, student: JSON.parse(cachedProfile), cached: true });
            }
        } catch {}

        // Use .lean() since we are only serving data to the frontend, not mutating it
        const student = await Student.findById(studentId).select('-password').lean();
        if (!student) return res.status(404).json({ success: false, msg: "Student not found" });

        redisConnection.set(CACHE_KEY, JSON.stringify(student), 'EX', 1800).catch(() => {});

        res.json({ success: true, student, cached: false });
    } catch (err) {
        res.status(500).json({ success: false });
    }
};