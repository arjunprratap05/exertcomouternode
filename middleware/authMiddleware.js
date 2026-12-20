// middleware/authMiddleware.js
const jwt = require('jsonwebtoken');

// Fail fast on boot if JWT_SECRET is missing
if (!process.env.JWT_SECRET) {
    throw new Error("❌ CRITICAL: JWT_SECRET is missing from environment variables.");
}

const authMiddleware = (req, res, next) => {
    const authHeader = req.headers.authorization;

    // 1. Strict Bearer prefix check
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ success: false, message: "Authentication required." });
    }

    const token = authHeader.split(' ')[1];
    if (!token) {
        return res.status(401).json({ success: false, message: "Authentication token missing." });
    }

    try {
        // 2. Pin allowed signing algorithm to prevent algorithm confusion attacks
        const decoded = jwt.verify(token, process.env.JWT_SECRET, {
            algorithms: ['HS256']
        });

        req.user = decoded;

        // 3. Multi-Stream Ownership Check (Students only)
        if (req.user.role === 'student' && req.params.batchId) {
            const rawBatches = Array.isArray(req.user.activeBatches) ? req.user.activeBatches : [];

            // Safely handle both raw ID strings and populated batch objects
            const authorizedBatches = rawBatches.map(b =>
                typeof b === 'object' && b !== null
                    ? String(b._id || b.batchId || '')
                    : String(b)
            );

            const requestedBatchId = String(req.params.batchId);

            if (!authorizedBatches.includes(requestedBatchId)) {
                return res.status(403).json({
                    success: false,
                    message: "Forbidden: Unauthorized stream access."
                });
            }
        }

        next();
    } catch (err) {
        const message = err.name === 'TokenExpiredError'
            ? "Session expired. Please log in again."
            : "Invalid authentication token.";

        return res.status(401).json({ success: false, message });
    }
};

/**
 * Role-Based Access Control (RBAC)
 */
const authorize = (...allowedRoles) => {
    return (req, res, next) => {
        if (!req.user || typeof req.user.role !== 'string' || !allowedRoles.includes(req.user.role)) {
            // Generic message prevents leaking internal role names
            return res.status(403).json({
                success: false,
                message: "Forbidden: Insufficient permissions."
            });
        }
        next();
    };
};

module.exports = { authMiddleware, authorize };