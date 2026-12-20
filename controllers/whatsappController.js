// controllers/whatsappController.js
const axios = require('axios');
const crypto = require('crypto');
const Student = require('../models/student');
const Message = require('../models/Message');
const Pusher = require('pusher');
const { publishWhatsAppIncomingJob } = require('../services/queueService');

// Initialize Pusher
const pusher = new Pusher({
    appId: process.env.PUSHER_APP_ID,
    key: process.env.PUSHER_KEY,
    secret: process.env.PUSHER_SECRET,
    cluster: process.env.PUSHER_CLUSTER,
    useTLS: true
});

exports.verifyWebhook = (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode === 'subscribe' && token === process.env.META_VERIFY_TOKEN) {
        return res.status(200).send(challenge);
    }
    res.sendStatus(403);
};

exports.handleIncomingMessage = async (req, res) => {
    try {
        const body = req.body;
        const signature = req.headers['x-hub-signature-256'];

        // 1. SECURITY: Verify Payload Origin to prevent spam and AI budget drain
        if (!signature) {
            console.warn("Unauthorized WhatsApp Webhook: Missing Signature");
            return res.sendStatus(401);
        }

        const expectedSignature = 'sha256=' + crypto
            .createHmac('sha256', process.env.META_APP_SECRET) 
            .update(JSON.stringify(body))
            .digest('hex');

        if (signature !== expectedSignature) {
            console.warn("Unauthorized WhatsApp Webhook: Signature Mismatch");
            return res.sendStatus(401);
        }

        // 2. Acknowledge Meta immediately ONLY AFTER security check passes
        res.status(200).send('EVENT_RECEIVED');

        const value = body.entry?.[0]?.changes?.[0]?.value;
        if (!value?.messages) return;

        let rawPhone = value.messages[0].from; 
        
        // Normalize Indian Phone Numbers
        let studentPhone = rawPhone;
        if (rawPhone.startsWith('91') && rawPhone.length === 12) {
            studentPhone = rawPhone.substring(2); 
        }
        
        const messageText = value.messages[0].text?.body;
        if (!messageText) return;

        // 3. Offload processing to Upstash Redis background queue (Fire-and-forget)
        publishWhatsAppIncomingJob({
            studentPhone,
            messageText
        }).catch(err => console.error("WhatsApp Queue Push Error:", err.message));

    } catch (err) {
        console.error("WhatsApp Webhook Intake Error:", err.message);
        if (!res.headersSent) res.sendStatus(500);
    }
};

// --- DIRECT WHATSAPP CHATS ---
exports.getDirectWhatsAppChats = async (req, res) => {
    try {
        // 1. Aggregate unique phone numbers
        const activeThreads = await Message.aggregate([
            { $sort: { timestamp: -1 } },
            {
                $group: {
                    _id: "$phoneNumber",
                    lastMessage: { $first: "$text" },
                    lastTimestamp: { $first: "$timestamp" },
                    lastSender: { $first: "$sender" }
                }
            },
            { $sort: { lastTimestamp: -1 } }
        ]);

        // 2. [OPTIMIZED] Eliminate N+1 Bug with a single batched query
        const phoneNumbers = activeThreads.map(thread => thread._id);
        const students = await Student.find({ phone: { $in: phoneNumbers } }).select('name phone leadStatus isAiControlled').lean();

        // 3. [OPTIMIZED] O(1) Hash Map for instant relational mapping
        const studentMap = new Map();
        students.forEach(student => studentMap.set(student.phone, student));

        // 4. Enrich threads instantly without querying the DB inside the loop
        const enrichedThreads = activeThreads.map((thread) => {
            const student = studentMap.get(thread._id);
            return {
                phone: thread._id,
                name: student ? student.name : `WhatsApp Lead (${thread._id})`,
                leadStatus: student ? student.leadStatus : 'Cold Lead',
                isAiControlled: student ? student.isAiControlled : true,
                lastMessage: thread.lastMessage,
                lastTimestamp: thread.lastTimestamp
            };
        });

        res.json({ success: true, chats: enrichedThreads });
    } catch (err) {
        console.error("Error fetching direct WhatsApp chats:", err);
        res.status(500).json({ success: false, message: "Failed to fetch WhatsApp chats" });
    }
};

// --- ADMIN DASHBOARD FUNCTIONS ---

exports.getMessages = async (req, res) => {
    try {
        // [OPTIMIZED] Added .lean() to prevent memory bloat on heavy chat threads
        const messages = await Message.find({ phoneNumber: req.params.phone }).sort({ timestamp: 1 }).lean();
        res.json({ success: true, messages });
    } catch (err) {
        console.error("Error fetching messages:", err);
        res.status(500).json({ success: false, message: "Failed to fetch messages" });
    }
};

exports.sendManualMessage = async (req, res) => {
    try {
        const { phone, text } = req.body; 
        
        // 1. Connect to Meta API to send the message
        await axios.post(
            `https://graph.facebook.com/v18.0/${process.env.META_PAGE_ID}/messages`,
            {
                messaging_product: "whatsapp",
                recipient_type: "individual",
                to: phone.length === 10 ? `91${phone}` : phone, 
                type: "text",
                text: { preview_url: false, body: text }
            },
            {
                headers: {
                    'Authorization': `Bearer ${process.env.FB_PAGE_ACCESS_TOKEN}`,
                    'Content-Type': 'application/json'
                }
            }
        );

        // 2. Save the admin's message to the database
        const newMessage = await Message.create({ 
            phoneNumber: phone, 
            sender: 'agent', 
            text: text,
            agentNumber: process.env.AGENT_1_PHONE || "Admin",
            timestamp: new Date()
        });

        // [OPTIMIZED] Added .lean() for fast retrieval
        const student = await Student.findOne({ phone: phone }).lean();

        // 3. PUSHER REAL-TIME EMIT
        pusher.trigger("eca-chat-channel", "live_whatsapp_message", {
            message: newMessage,
            student: student || { phone: phone }
        });

        res.json({ success: true, message: newMessage });
        
    } catch (err) {
        const exactError = err.response?.data || err.message;
        console.error("WhatsApp Send Error:", exactError);
        
        res.status(500).json({ 
            success: false, 
            message: "Failed to send message.",
            metaDetails: exactError 
        });
    }
};

exports.toggleAi = async (req, res) => {
    try {
        const { isAiControlled } = req.body;
        const student = await Student.findByIdAndUpdate(
            req.params.id, 
            { isAiControlled: isAiControlled },
            { new: true }
        ).lean();
        res.json({ success: true, student });
    } catch (err) {
        console.error("Error toggling AI:", err);
        res.status(500).json({ success: false, message: "Failed to toggle AI" });
    }
};