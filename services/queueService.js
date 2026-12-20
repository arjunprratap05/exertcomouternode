// services/queueService.js
const { Queue } = require('bullmq');
const Redis = require('ioredis');

if (!process.env.REDIS_URL) {
    console.error("❌ CRITICAL ERROR: REDIS_URL is missing from .env file!");
    process.exit(1);
}

const isTransientRedisError = (err) =>
    err?.code === 'ECONNRESET' ||
    err?.code === 'ENOTFOUND' ||
    err?.code === 'ETIMEDOUT' ||
    err?.message?.includes('ECONNRESET') ||
    err?.message?.includes('ENOTFOUND');

// Shared BullMQ connection options (inherited by duplicated Queue/Worker sockets)
const bullmqConnection = {
    url: process.env.REDIS_URL,
    family: 4, // Forces IPv4 lookup on Windows (prevents Reliance IPv6 ENOTFOUND)
    tls: process.env.REDIS_URL.startsWith('rediss://')
        ? { rejectUnauthorized: false }
        : undefined,
    connectTimeout: 15000,
    keepAlive: 10000, // 10s TCP keep-alive prevents Upstash idle TLS drops
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    retryStrategy(times) {
        return Math.min(times * 500, 10000);
    }
};

// Base Redis connection
const connection = new Redis(process.env.REDIS_URL, bullmqConnection);

connection.on('connect', () => {
    console.log('✅ Upstash Redis Connected Successfully');
});

connection.on('error', (err) => {
    if (isTransientRedisError(err)) {
        console.warn(`⚠️ Redis transient blip (${err.code || 'NETWORK'}) — reconnecting...`);
        return;
    }
    console.error('❌ Redis Connection Error:', err.message);
});

// Initialize Queues
const auditQueue = new Queue('audit-logs', { connection });
const omniQueue = new Queue('omni-events', { connection });

// Attach error handlers to Queues (prevents unhandled stack traces on duplicated sockets)
[
    { instance: auditQueue, name: 'Audit Queue' },
    { instance: omniQueue, name: 'Omni Queue' }
].forEach(({ instance, name }) => {
    instance.on('error', (err) => {
        if (!isTransientRedisError(err)) {
            console.error(`❌ [${name}] Error:`, err.message);
        }
    });
});

// Helper to attach safe error listeners to BullMQ Workers
exports.attachWorkerErrorHandler = (worker, label = 'Worker') => {
    worker.on('error', (err) => {
        if (!isTransientRedisError(err)) {
            console.error(`❌ [${label}] Connection Error:`, err.message);
        }
    });
};

// Standard job configuration options
const defaultJobOptions = {
    removeOnComplete: true,
    attempts: 3,
    backoff: { type: 'exponential', delay: 1500 }
};

// --- AUDIT & AI TRAINING QUEUE PUBLISHERS ---
exports.publishAuditLog = async (messagePayload) => {
    try {
        await auditQueue.add('log-action', messagePayload, defaultJobOptions);
    } catch (error) {
        console.error('Failed to publish to Redis queue:', error.message);
    }
};

exports.publishTrainingEpisode = async (trainingPayload) => {
    try {
        await auditQueue.add('ai-self-train', trainingPayload, {
            removeOnComplete: true,
            attempts: 2
        });
    } catch (error) {
        console.error('Failed to queue AI training episode:', error.message);
    }
};

// --- OMNI-CHANNEL & BACKGROUND TASK PUBLISHERS ---
exports.publishOmniEvent = async (platform, payload) => {
    try {
        await omniQueue.add(platform, payload, defaultJobOptions);
    } catch (err) {
        console.error(`Failed to queue ${platform} event:`, err.message);
    }
};

exports.publishAssistantLeadJob = async (leadPayload) => {
    try {
        await omniQueue.add('assistant-lead-capture', leadPayload, {
            ...defaultJobOptions,
            attempts: 3,
            backoff: { type: 'exponential', delay: 2000 }
        });
    } catch (error) {
        console.error('Failed to queue assistant lead:', error.message);
    }
};

exports.publishOtpEmailJob = async (otpPayload) => {
    try {
        await omniQueue.add('send-otp-email', otpPayload, {
            ...defaultJobOptions,
            priority: 1 // High priority: process before social comments or monthly reports
        });
    } catch (err) {
        console.error('Failed to queue OTP email:', err.message);
    }
};

exports.publishMonthlyCronJob = async (cronPayload) => {
    try {
        await omniQueue.add('monthly-master-cron', cronPayload, {
            ...defaultJobOptions,
            attempts: 3,
            backoff: { type: 'exponential', delay: 5000 }
        });
    } catch (err) {
        console.error('Failed to queue monthly master cron:', err.message);
    }
};

exports.publishFacebookLeadJob = async (leadPayload) => {
    try {
        await omniQueue.add('facebook-lead-capture', leadPayload, defaultJobOptions);
    } catch (err) {
        console.error('Failed to queue Facebook lead job:', err.message);
    }
};

exports.publishRegistrationEmailJob = async (regEmailPayload) => {
    try {
        await omniQueue.add('send-registration-email', regEmailPayload, {
            ...defaultJobOptions,
            attempts: 3,
            backoff: { type: 'exponential', delay: 2000 }
        });
    } catch (err) {
        console.error('Failed to queue registration email:', err.message);
    }
};

exports.publishWhatsAppIncomingJob = async (whatsappPayload) => {
    try {
        await omniQueue.add('whatsapp-incoming-message', whatsappPayload, {
            ...defaultJobOptions,
            attempts: 3,
            backoff: { type: 'exponential', delay: 1500 }
        });
    } catch (err) {
        console.error('Failed to queue incoming WhatsApp message:', err.message);
    }
};

exports.redisConnection = connection;
exports.bullmqConnection = bullmqConnection;