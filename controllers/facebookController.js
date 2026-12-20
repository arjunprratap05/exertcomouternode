// controllers/facebookController.js
const crypto = require('crypto');
const { publishFacebookLeadJob } = require('../services/queueService');

// 1. VERIFY WEBHOOK (Required for Meta Setup)
exports.verifyWebhook = (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    // Verify token matches your .env securely
    if (mode === 'subscribe' && token === process.env.FB_VERIFY_TOKEN) {
        console.log("✅ Facebook Webhook Verified.");
        res.status(200).send(challenge);
    } else {
        res.sendStatus(403);
    }
};

// 2. RECEIVE LEAD DATA & OFFLOAD TO REDIS QUEUE
exports.handleLeadWebhook = (req, res) => {
    try {
        const body = req.body;
        const signature = req.headers['x-hub-signature-256'];

        // 1. SECURITY: Verify Payload Origin (Prevents Fake Leads & Spam)
        if (!signature) {
            console.warn("Unauthorized FB Webhook: Missing Signature");
            return res.sendStatus(401);
        }

        // Calculate expected signature using your Facebook App Secret
        const expectedSignature = 'sha256=' + crypto
            .createHmac('sha256', process.env.FB_APP_SECRET) 
            .update(JSON.stringify(body))
            .digest('hex');

        if (signature !== expectedSignature) {
            console.warn("Unauthorized FB Webhook: Signature Mismatch");
            return res.sendStatus(401);
        }

        // 2. Acknowledge Receipt IMMEDIATELY (Only after confirming it's genuinely from Meta)
        res.status(200).send('EVENT_RECEIVED');

        // 3. Process Payload & Dispatch to Queue (Fire-and-forget)
        if (body.object === 'page') {
            body.entry.forEach(entry => {
                if (entry.changes) {
                    entry.changes.forEach(change => {
                        if (change.field === 'leadgen') {
                            const leadId = change.value.leadgen_id;
                            
                            // FIX: Removed 'await' to prevent sequential blocking. 
                            // This pushes all leads to Upstash Redis in parallel in the background.
                            publishFacebookLeadJob({ leadId }).catch(err => {
                                console.error(`Failed to queue FB Lead ${leadId}:`, err.message);
                            });
                        }
                    });
                }
            });
        }
    } catch (err) {
        console.error("Facebook Webhook Intake Error:", err.message);
        if (!res.headersSent) res.sendStatus(500);
    }
};