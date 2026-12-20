// controllers/cronJobs.js
const { redisConnection, publishMonthlyCronJob, publishAuditLog } = require('../services/queueService');

exports.triggerMonthlyReport = async (req, res) => {
    try {
        // 1. SECURITY: Prevent Public Unauthorized Execution
        // Vercel Cron automatically sends this Bearer token.
        const authHeader = req.headers.authorization;
        if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
            console.warn("Unauthorized Cron Attempt Detected");
            return res.status(401).json({ success: false, message: "Unauthorized execution." });
        }

        const forceRun = req.query.force === 'true';

        // 2. TIMEZONE CORRECTION (Fixes UTC vs IST Serverless Drift)
        // Convert the server's UTC time to Indian Standard Time (IST) 
        const now = new Date();
        const istString = now.toLocaleString("en-US", { timeZone: "Asia/Kolkata" });
        const todayIST = new Date(istString);
        
        const tomorrowIST = new Date(todayIST);
        tomorrowIST.setDate(tomorrowIST.getDate() + 1);

        // 3. Verify Last Day of the Month (unless ?force=true is passed)
        if (!forceRun && tomorrowIST.getDate() !== 1) {
            console.log("Not the last day of the month in IST. Skipped.");
            return res.status(200).json({ message: "Not the last day of the month. Skipped." });
        }

        const targetYear = todayIST.getFullYear();
        const targetMonthNum = todayIST.getMonth() + 1;
        const targetMonthKey = `${targetYear}-${String(targetMonthNum).padStart(2, '0')}`;

        // 4. REDIS IDEMPOTENCY LOCK (Prevents duplicate emails if cron triggers twice)
        const lockKey = `cron:lock:monthly-report:${targetMonthKey}`;
        if (!forceRun) {
            const acquiredLock = await redisConnection.set(lockKey, 'LOCKED', 'EX', 86400, 'NX');
            if (!acquiredLock) {
                return res.status(200).json({ 
                    success: true, 
                    message: `Report for ${targetMonthKey} was already queued today. Duplicate prevented.` 
                });
            }
        }

        // 5. Offload heavy ExcelJS + Dual SMTP Dispatch to Upstash Redis Worker
        await publishMonthlyCronJob({
            targetMonthKey,
            triggeredAt: todayIST.toISOString(),
            forceRun
        });

        publishAuditLog({
            action: "Monthly Master Report Queued",
            performedBy: forceRun ? "ADMIN (MANUAL FORCE)" : "SYSTEM CRON",
            targetName: targetMonthKey,
            details: "Queued Dual Excel Workbooks & Predictive Revenue Forecast"
        });

        // 6. Instant 200 OK so Vercel Cron never times out
        return res.status(200).json({ 
            success: true, 
            message: `Monthly Intelligence & Master Ledger for ${targetMonthKey} queued for background dispatch.` 
        });

    } catch (error) {
        console.error("Cron Trigger Error:", error);
        return res.status(500).json({ success: false, error: "Cron dispatch failed." });
    }
};