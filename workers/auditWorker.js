// workers/auditWorker.js
const { Worker } = require('bullmq');
const { redisConnection } = require('../services/queueService');
const AuditLog = require('../models/AuditLog'); 
const AITrainingLog = require('../models/AITrainingLog');

let auditWorkerInstance = null;

exports.startAuditWorker = () => {
    // SECURITY FIX: Prevent multiple worker instances from spawning and stealing jobs
    if (auditWorkerInstance) {
        console.warn('⚠️ Audit Worker is already running.');
        return auditWorkerInstance;
    }

    // 1. Initialize a SINGLE unified worker
    auditWorkerInstance = new Worker('audit-logs', async (job) => {
        
        // 2. ROUTING: Check the job name assigned in queueService.js
        if (job.name === 'ai-self-train') {
            await AITrainingLog.create(job.data);
            console.log(`[ML Worker] Indexed self-training episode for action: ${job.data.action}`);
            return;
        } 
        
        if (job.name === 'log-action') {
            await AuditLog.create(job.data);
            console.log(`[Queue Worker] Saved Audit Log for: ${job.data.targetName || 'System'}`);
            return;
        }

        // Catch-all for unknown job types
        console.warn(`[Queue Worker] Received unknown job type: ${job.name}`);
        
    }, { connection: redisConnection });

    // 3. EVENT LISTENERS
    auditWorkerInstance.on('completed', job => {
        // Keeps the console clean in production, but good for debugging
        // console.log(`[Worker] Job ${job.id} completed successfully`);
    });

    auditWorkerInstance.on('failed', (job, err) => {
        // BullMQ will automatically retry this based on your queueService settings
        console.error(`[Worker] Job ${job.id} (${job.name}) failed:`, err.message);
    });

    console.log('✅ Redis Unified Audit & ML Worker Listening...');
    
    return auditWorkerInstance;
};

// ==========================================
// SECURITY: GRACEFUL SHUTDOWN
// ==========================================
// Ensures active MongoDB writes finish before the server restarts or scales down.
const gracefulShutdown = async () => {
    if (auditWorkerInstance) {
        console.log('Closing Redis Worker gracefully...');
        await auditWorkerInstance.close();
        console.log('Worker closed safely.');
    }
};

process.on('SIGTERM', gracefulShutdown);
process.on('SIGINT', gracefulShutdown);
