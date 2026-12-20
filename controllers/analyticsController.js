// controllers/analyticsController.js
const Message = require('../models/Message');
const { redisConnection } = require('../services/queueService');

exports.getTimeSeriesAnalytics = async (req, res) => {
    try {
        const CACHE_KEY = 'analytics:time-series:messages';

        // 1. Safe Cache Retrieval (Graceful Fallback if Redis blips)
        let cachedTrends = null;
        try {
            cachedTrends = await redisConnection.get(CACHE_KEY);
        } catch (cacheErr) {
            console.warn("Redis Cache Get Failed, falling back to MongoDB:", cacheErr.message);
        }
        
        if (cachedTrends) {
            return res.json({ success: true, trends: JSON.parse(cachedTrends), cached: true });
        }

        // 2. Calculate the exact Date for 30 days ago to utilize MongoDB Indexes
        const thirtyDaysAgo = new Date();
        thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

        // 3. Highly Optimized Aggregation Pipeline
        const messageTrends = await Message.aggregate([
            {
                // FIX: Match FIRST. This uses the timestamp index and prevents a full collection scan.
                $match: {
                    timestamp: { $gte: thirtyDaysAgo }
                }
            },
            {
                $group: {
                    _id: { 
                        $dateToString: { 
                            format: "%Y-%m-%d", 
                            date: "$timestamp",
                            timezone: "Asia/Kolkata" // FIX: Aligns boundaries to Indian Standard Time
                        } 
                    },
                    totalMessages: { $sum: 1 },
                    studentMessages: {
                        $sum: { $cond: [{ $eq: ["$sender", "student"] }, 1, 0] }
                    }
                }
            },
            { 
                // FIX: Sort chronologically (oldest to newest within the 30-day window)
                $sort: { "_id": 1 } 
            }
        ]);

        // 4. Safe Cache Writing
        try {
            await redisConnection.set(CACHE_KEY, JSON.stringify(messageTrends), 'EX', 3600);
        } catch (cacheErr) {
            console.warn("Redis Cache Set Failed, skipping cache write:", cacheErr.message);
        }

        // Serve from DB (First load only)
        res.json({ success: true, trends: messageTrends, cached: false });

    } catch (err) {
        console.error("Time-Series Analytics Error:", err);
        res.status(500).json({ success: false, error: "Failed to fetch time series analytics" });
    }
};