// controllers/globalSearchController.js
const Student = require('../models/student');
const Message = require('../models/Message');
const Enquiry = require('../models/Inquiry');
const Coupon = require('../models/Coupon');
const Batch = require('../models/Batch');

const escapeRegex = (text) => text.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&');

const parsePhoneMetadata = (phone) => {
    const clean = phone.replace(/\D/g, '');
    if (clean.length < 10) return null;
    const num = clean.slice(-10);
    const prefix = num.slice(0, 4);

    let region = "India (National)";
    if (prefix.startsWith('9431') || prefix.startsWith('620') || prefix.startsWith('700')) region = "Bihar / Jharkhand";
    else if (prefix.startsWith('9810') || prefix.startsWith('9910') || prefix.startsWith('8800')) region = "Delhi NCR";
    else if (prefix.startsWith('9820') || prefix.startsWith('9819') || prefix.startsWith('9920')) region = "Mumbai, Maharashtra";
    else if (prefix.startsWith('9840') || prefix.startsWith('9940')) region = "Chennai, Tamil Nadu";
    else if (prefix.startsWith('9830') || prefix.startsWith('9831')) region = "Kolkata, West Bengal";
    else if (prefix.startsWith('9880') || prefix.startsWith('9900')) region = "Bangalore, Karnataka";
    else if (prefix.startsWith('9871') || prefix.startsWith('9811')) region = "North India Zone";

    return {
        formattedNumber: `+91 ${num.slice(0, 5)} ${num.slice(5)}`,
        telecomCircle: region,
        lineType: "Mobile (GSM / VoLTE)",
        riskScore: "Low Risk (Verified Format)"
    };
};

exports.globalSearch = async (req, res) => {
    try {
        const { q } = req.query;
        if (!q || q.trim().length === 0) {
            return res.json({ success: true, results: { students: [], enquiries: [], messages: [], coupons: [], batches: [], extractedProfile: null } });
        }

        const safeQuery = escapeRegex(q.trim());
        const isPhoneQuery = /\d{5,}/.test(q);

        let promises = [];

        // 1. DUAL QUERY STRATEGY: Text Search vs. Indexed Prefix Regex
        if (isPhoneQuery) {
            // Standard indexes CAN process Regex rapidly IF they anchor at the start (^)
            const searchRegex = new RegExp('^(\\+91)?' + safeQuery);
            promises = [
                Student.find({ phone: searchRegex }).limit(3).lean(),
                Enquiry.find({ phone: searchRegex }).limit(3).lean(),
                Message.find({ phoneNumber: searchRegex }).sort({ timestamp: -1 }).limit(5).lean(),
                // Skip Coupons and Batches for phone number queries to save DB connections
                Promise.resolve([]), 
                Promise.resolve([])
            ];
        } else {
            // Non-phone queries: Use High-Performance $text inverted indexes
            // Requires: Schema.index({ name: 'text', email: 'text' })
            promises = [
                Student.find({ $text: { $search: q.trim() } }).limit(3).lean(),
                Enquiry.find({ $text: { $search: q.trim() } }).limit(3).lean(),
                // Text search doesn't usually apply to WhatsApp Messages
                Promise.resolve([]),
                Coupon.find({ $text: { $search: q.trim() } }).limit(3).lean(),
                Batch.find({ $text: { $search: q.trim() } }).limit(3).lean()
            ];
        }

        const [students, enquiries, messages, coupons, batches] = await Promise.all(promises);

        // 3. Extract live profile intelligence for phone queries
        let extractedProfile = null;

        if (isPhoneQuery) {
            const phoneNum = q.replace(/\D/g, '').slice(-10);
            const metadata = parsePhoneMetadata(phoneNum);
            
            // Look into our already-fetched arrays first
            const linkedStudent = students.find(s => s.phone && s.phone.includes(phoneNum));
            const linkedEnquiry = enquiries.find(e => e.phone && e.phone.includes(phoneNum));
                
            const exactPhoneRegex = new RegExp(`(?:\\+91)?${phoneNum}$`);
            let msgHistory = messages;
            
            if (!msgHistory || msgHistory.length === 0) {
                 msgHistory = await Message.find({ phoneNumber: exactPhoneRegex }).sort({ timestamp: -1 }).lean();
            }

            extractedProfile = {
                identifier: phoneNum,
                metadata,
                matchedName: linkedStudent?.name || linkedEnquiry?.name || "Unregistered Lead / External Caller",
                totalMessages: msgHistory.length,
                lastMessage: msgHistory[0]?.text || "No direct WhatsApp messages recorded.",
                sentiment: linkedStudent?.sentiment || "Neutral",
                conversionProbability: linkedStudent?.conversionProbability || 50,
                status: linkedStudent ? "Registered Student" : (linkedEnquiry ? "Website Lead" : "Direct WhatsApp Caller")
            };
        }

        res.json({
            success: true,
            results: { students, enquiries, messages, coupons, batches, extractedProfile }
        });

    } catch (err) {
        console.error("Global Search Error:", err);
        res.status(500).json({ success: false, error: err.message });
    }
};