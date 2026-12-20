// MUST BE ON LINE 1: Load environment variables before anything else
    if (process.env.NODE_ENV !== 'production' && !process.env.VERCEL) {
        require('dotenv').config();
    }
    
    const express = require('express');
    const cors = require('cors');
    const mongoose = require('mongoose');
    const rateLimit = require('express-rate-limit');
    const helmet = require('helmet');
    const dns = require('node:dns');
    
    // Keep public DNS override only outside Vercel (helps local Windows querySrv lookups)
    if (!process.env.VERCEL) {
        dns.setServers(['1.1.1.1', '8.8.8.8']);
    }
    
    const omniWebhooks = require('./routes/omniWebhooks');
    
    const app = express();
    
    // --- CRITICAL VERCEL PROXY FIX ---
    app.set('trust proxy', 1);
    
    // --- 1. CORS CONFIGURATION ---
    const allowedOrigins = (process.env.FRONTEND_URL || '')
        .split(',')
        .map((origin) => origin.trim().replace(/\/$/, ''))
        .filter(Boolean);
    
    const corsOptions = {
        origin: (origin, callback) => {
            // Allow non-browser requests (webhooks, curl, health checks)
            if (!origin) return callback(null, true);
            const normalizedOrigin = origin.replace(/\/$/, '');
            if (allowedOrigins.includes(normalizedOrigin)) {
                return callback(null, true);
            }
            return callback(new Error(`CORS blocked for origin: ${origin}`));
        },
        methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
        credentials: true,
    };
    app.use(cors(corsOptions));
    
    // --- 2. SECURITY & BODY PARSING ---
    app.use(helmet());
    
    // Capture rawBody for Meta/WhatsApp HMAC verification & cap JSON size to 1MB
    app.use(express.json({
        limit: '1mb',
        verify: (req, res, buf) => {
            req.rawBody = buf;
        }
    }));
    app.use(express.urlencoded({ extended: true, limit: '1mb' }));
    
    // --- LIGHTWEIGHT ROUTES (NO DB / NO RATE LIMIT) ---
    app.get('/favicon.ico', (req, res) => res.status(204).end());
    
    app.get('/', (req, res) => {
        res.json({ message: "Expert Academy API is live", status: 200 });
    });
    
    // --- 3. GLOBAL BASELINE RATE LIMITER ---
    const globalApiLimiter = rateLimit({
        windowMs: 15 * 60 * 1000, // 15 minutes
        max: 300, // 300 requests per IP per 15 mins
        standardHeaders: true,
        legacyHeaders: false,
        message: {
            success: false,
            msg: "Too many requests from this IP. Please try again later."
        }
    });
    app.use('/api', globalApiLimiter);
    
    // --- 4. ROBUST DATABASE CONNECTION (Promise-Cached for Serverless) ---
    let dbPromise = null;
    
    const connectDB = async () => {
        if (mongoose.connection.readyState === 1) return;
        if (!process.env.MONGO_URI) {
            throw new Error("MONGO_URI environment variable is missing.");
        }
    
        if (!dbPromise) {
            dbPromise = mongoose.connect(process.env.MONGO_URI, {
                serverSelectionTimeoutMS: 5000,
                maxPoolSize: 10,
            }).then((conn) => {
                console.log("✅ Expert Academy Database Connected");
                return conn;
            }).catch((err) => {
                dbPromise = null; // Reset promise so next request can retry
                console.error("❌ MongoDB Connection Error:", err.message);
                throw err;
            });
        }
    
        await dbPromise;
    };
    
    app.use(async (req, res, next) => {
        try {
            await connectDB();
            next();
        } catch (error) {
            return res.status(503).json({
                success: false,
                msg: "Service temporarily unavailable. Database connection failed."
            });
        }
    });
    
    // --- 5. ROUTES ---
    app.use('/api/auth', require('./routes/authRoutes'));
    app.use('/api/registration', require('./routes/registrationRoutes'));
    app.use('/api/inquiry', require('./routes/inquiryRoutes'));
    app.use('/api/admin', require('./routes/adminRoutes'));
    app.use('/api/assistant', require('./routes/assistantRoutes'));
    app.use('/api/lms', require('./routes/lmsRoutes'));
    app.use('/api', require('./routes/quizRoutes'));
    app.use('/api/whatsapp', require('./routes/whatsappRoutes'));
    app.use('/webhooks', omniWebhooks);
    app.use('/api', require('./routes/certificateRoutes'));
    
    // Lazy-load cronJobs only when this endpoint is invoked
    app.get('/api/cron/monthly-report', (req, res, next) => {
        try {
            const cronController = require('./controllers/cronJobs');
            return Promise.resolve(cronController.triggerMonthlyReport(req, res, next)).catch(next);
        } catch (err) {
            return next(err);
        }
    });
    
    // --- 6. 404 CATCH-ALL ---
    app.use((req, res) => {
        res.status(404).json({ success: false, msg: "API endpoint not found." });
    });
    
    // --- 7. GLOBAL ERROR HANDLER ---
    app.use((err, req, res, next) => {
        const statusCode = err.status || (err.message?.startsWith('CORS blocked') ? 403 : 500);
        console.error(`[Error ${statusCode}]: ${err.message}`);
    
        const safeMessage =
            statusCode < 500 || process.env.NODE_ENV !== 'production'
                ? err.message
                : "Internal Server Error";
    
        res.status(statusCode).json({
            success: false,
            msg: safeMessage
        });
    });
    
    // --- 8. STARTUP LOGIC (Local / Dedicated Worker VM vs Serverless) ---
    if (!process.env.VERCEL && (process.env.NODE_ENV !== 'production' || process.env.RUN_WORKERS === 'true')) {
        const PORT = process.env.PORT || 5000;
        app.listen(PORT, async () => {
            console.log(`🚀 Expert Academy API running on port ${PORT}`);
    
            try {
                await connectDB();
                const { startAuditWorker } = require('./workers/auditWorker');
                const { startOmniWorker } = require('./workers/omniWorker');
    
                startAuditWorker();
                startOmniWorker();
            } catch (err) {
                console.error("❌ Startup / Worker Error:", err.message);
            }
        });
    }
    
    // Export the Express app for Vercel serverless deployment
    module.exports = app;