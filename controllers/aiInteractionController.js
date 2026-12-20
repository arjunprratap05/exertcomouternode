const crypto = require('crypto');
const { publishOmniEvent } = require('../services/queueService');

// --- 1. META ENGINE WEBHOOK (INSTAGRAM & FACEBOOK) ---

// A. Meta Handshake (Required for Developer Console Setup)
exports.verifyMetaWebhook = (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    // Verify the token matches your environment variable
    if (mode === 'subscribe' && token === process.env.META_VERIFY_TOKEN) {
        console.log("✅ Meta Webhook Verified.");
        return res.status(200).send(challenge);
    } else {
        return res.sendStatus(403);
    }
};

// B. Secure Meta Payload Processing
exports.processMetaComment = (req, res) => {
    try {
        const payload = req.body;
        const signature = req.headers['x-hub-signature-256'];

        // SECURITY: Verify Payload Origin (Prevents AI Billing DDoS)
        if (!signature) {
            console.warn("Unauthorized Meta Webhook Attempt: Missing Signature");
            return res.sendStatus(401);
        }

        const expectedSignature = 'sha256=' + crypto
            .createHmac('sha256', process.env.META_APP_SECRET)
            .update(JSON.stringify(payload))
            .digest('hex');

        if (signature !== expectedSignature) {
            console.warn("Unauthorized Meta Webhook Attempt: Signature Mismatch");
            return res.sendStatus(401);
        }

        // 1. Acknowledge Receipt IMMEDIATELY (Meta requires < 20 seconds)
        res.status(200).send('EVENT_RECEIVED');

        // 2. TRUE Fire-and-Forget Queue Dispatch (No 'await')
        publishOmniEvent('meta-comment', payload).catch(err => {
            console.error("Meta Queue Push Failed:", err.message);
        });

    } catch (error) {
        console.error("Meta Webhook Error:", error.message);
        if (!res.headersSent) res.sendStatus(500);
    }
};

// --- 2. GOOGLE ENGINE WEBHOOK (BUSINESS REVIEWS) ---
exports.processGoogleReview = (req, res) => {
    try {
        const payload = req.body;
        
        // SECURITY: Google Pub/Sub sends a verification token in the query or body
        const token = req.query.token || payload.message?.attributes?.token;
        if (token !== process.env.GOOGLE_WEBHOOK_TOKEN) {
            return res.sendStatus(401);
        }

        // Acknowledge immediately
        res.status(200).send('OK');

        // Detached background push
        publishOmniEvent('google-review', payload).catch(err => {
            console.error("Google Queue Push Failed:", err.message);
        });

    } catch (error) {
        console.error("Google Webhook Error:", error.message);
        if (!res.headersSent) res.sendStatus(500);
    }
};

// --- 3. JUSTDIAL ENGINE WEBHOOK (LIVE LEADS) ---
exports.processJustdialLead = (req, res) => {
    try {
        const payload = req.body;
        const sourceIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress;

        // SECURITY: Justdial doesn't use HMAC, but requires IP Allowlisting or a custom header
        const validHeader = req.headers['x-justdial-auth'];
        if (validHeader !== process.env.JUSTDIAL_AUTH_KEY) {
            return res.status(401).json({ success: false, message: "Unauthorized Source" });
        }

        // Acknowledge immediately
        res.status(200).json({ success: true, message: "Lead captured" });

        // Detached background push
        publishOmniEvent('justdial-lead', payload).catch(err => {
            console.error("Justdial Queue Push Failed:", err.message);
        });

    } catch (error) {
        console.error("Justdial Webhook Error:", error.message);
        if (!res.headersSent) res.sendStatus(500);
    }
};