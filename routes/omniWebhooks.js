// routes/webhookRoutes.js
const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { processMetaComment, processGoogleReview, processJustdialLead } = require('../controllers/aiInteractionController');

// ==========================================
// 1. RECEIVE INBOUND SOCIAL EVENTS
// ==========================================
router.post('/social-inbound', (req, res) => {
    try {
        const body = req.body;
        const signature = req.headers['x-hub-signature-256'];

        // 1. SECURITY: Verify Payload Origin (Prevents AI Budget Drain & Spam)
        if (!signature) {
            console.warn("Unauthorized Social Webhook: Missing Signature");
            return res.sendStatus(401);
        }

        // Calculate expected signature using your Facebook App Secret
        const expectedSignature = 'sha256=' + crypto
            .createHmac('sha256', process.env.META_APP_SECRET) 
            .update(JSON.stringify(body))
            .digest('hex');

        if (signature !== expectedSignature) {
            console.warn("Unauthorized Social Webhook: Signature Mismatch");
            return res.sendStatus(401);
        }

        // 2. TIMEOUT PREVENTION: Acknowledge Meta IMMEDIATELY
        // Must be done before any heavy AI processing to prevent Meta from retrying
        res.status(200).send('EVENT_RECEIVED');

        // 3. BACKGROUND PROCESSING: Fire-and-Forget
        if (body.object === 'page' || body.object === 'instagram') {
            body.entry.forEach(entry => {
                
                // Handle feed comments
                if (entry.changes) {
                    entry.changes.forEach(change => {
                        if (change.field === 'feed') {
                            // Notice there is no 'await'. We process in the background.
                            processMetaComment(body).catch(err => 
                                console.error("Background AI Comment Error:", err.message)
                            );
                        }
                    });
                }
                
                // Handle direct inbox messages
                if (entry.messaging) {
                    entry.messaging.forEach(messagingEvent => {
                        if (messagingEvent.message && !messagingEvent.message.is_echo) {
                            processMetaComment(body).catch(err => 
                                console.error("Background AI DM Error:", err.message)
                            );
                        }
                    });
                }
            });
        }
    } catch (error) {
        console.error("Webhook Intake Error:", error.message);
        if (!res.headersSent) res.sendStatus(500);
    }
});

// ==========================================
// 2. META WEBHOOK VERIFICATION (Handshake)
// ==========================================
router.get('/social-inbound', (req, res) => {
    const verify_token = process.env.META_VERIFY_TOKEN;
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    
    if (mode === 'subscribe' && token === verify_token) {
        console.log("✅ Social Webhook Verified.");
        res.status(200).send(challenge);
    } else {
        res.sendStatus(403);
    }
});

module.exports = router;