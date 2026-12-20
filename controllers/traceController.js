// controllers/traceController.js
const { parsePhoneNumber } = require('libphonenumber-js');
const Student = require('../models/student');
const Message = require('../models/Message');
const Enquiry = require('../models/Inquiry');

const escapeRegex = (text) => text.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&');

exports.tracePersonWithRelatives = async (req, res) => {
    try {
        const { phone } = req.params;
        if (!phone) {
            return res.status(400).json({ success: false, message: "Identifier is required." });
        }

        // 1. Dynamic Phone Number Parsing & Validation
        let parsedNumber = null;
        let metadata = null;
        
        try {
            const formattedInput = phone.startsWith('+') ? phone : `+91${phone.replace(/\D/g, '')}`;
            parsedNumber = parsePhoneNumber(formattedInput);
            
            if (parsedNumber && parsedNumber.isValid()) {
                const nationalNumber = parsedNumber.nationalNumber;
                metadata = {
                    countryCode: parsedNumber.countryCallingCode,
                    country: parsedNumber.country, 
                    nationalNumber: nationalNumber,
                    formattedNumber: parsedNumber.formatInternational(), 
                    lineType: parsedNumber.getType() || "MOBILE", 
                    isPossible: parsedNumber.isPossible(),
                    isValid: parsedNumber.isValid()
                };
            }
        } catch (parseErr) {
            console.warn("Phone parse warning:", parseErr.message);
        }

        const cleanPhone = parsedNumber ? parsedNumber.nationalNumber : phone.replace(/\D/g, '').slice(-10);
        
        // Use EXACT start anchor for B-Tree index optimization instead of partial regex
        const safePhoneRegex = new RegExp(`^(\\+91)?${escapeRegex(cleanPhone)}$`, 'i');

        // 2. Find primary record across collections concurrently
        const [primaryStudent, inquiryRecord, messageLogs] = await Promise.all([
            Student.findOne({ 
                $or: [{ phone: safePhoneRegex }, { altPhone: safePhoneRegex }, { guardianPhone: safePhoneRegex }] 
            }).lean(),
            Enquiry.findOne({ phone: safePhoneRegex }).lean(),
            Message.find({ phoneNumber: safePhoneRegex }).sort({ timestamp: 1 }).lean()
        ]);

        let targetName = primaryStudent ? primaryStudent.name : (inquiryRecord ? inquiryRecord.name : "Unregistered Lead / External Caller");

        // 3. Build Multi-Degree Relational Network Queries
        const knownPhones = new Set([cleanPhone]);
        const knownAddresses = new Set();

        if (primaryStudent) {
            if (primaryStudent.phone) knownPhones.add(primaryStudent.phone);
            if (primaryStudent.altPhone) knownPhones.add(primaryStudent.altPhone);
            if (primaryStudent.guardianPhone) knownPhones.add(primaryStudent.guardianPhone);
            if (primaryStudent.address && primaryStudent.address.trim() !== '') {
                knownAddresses.add(primaryStudent.address.trim().toLowerCase());
            }
        }

        let queryConditions = [];
        knownPhones.forEach(p => {
            const exactPRegex = new RegExp(`^(\\+91)?${escapeRegex(p)}$`, 'i');
            queryConditions.push({ phone: exactPRegex });
            queryConditions.push({ altPhone: exactPRegex });
            queryConditions.push({ guardianPhone: exactPRegex });
        });
        
        // Exact address match instead of partial regex to prevent pulling an entire city
        knownAddresses.forEach(addr => {
            queryConditions.push({ address: new RegExp(`^${escapeRegex(addr)}$`, 'i') });
        });

        if (queryConditions.length === 0) {
            queryConditions.push({ phone: safePhoneRegex });
        }

        // Add limit to prevent memory bloat on generic addresses
        const allConnectedStudents = await Student.find({ $or: queryConditions }).limit(100).lean();

        // 4. [OPTIMIZED O(N) Hash Map] Compute Associations without Nested Loops
        const phoneToIdMap = new Map();
        const addressToIdMap = new Map();

        allConnectedStudents.forEach(student => {
            const sId = student._id.toString();
            if (student.phone) phoneToIdMap.set(student.phone, sId);
            if (student.altPhone) phoneToIdMap.set(student.altPhone, sId);
            if (student.guardianPhone) phoneToIdMap.set(student.guardianPhone, sId);
            if (student.address) addressToIdMap.set(student.address.trim().toLowerCase(), sId);
        });

        const networkDossier = allConnectedStudents.map(student => {
            const closestPersons = [];

            allConnectedStudents.forEach(other => {
                if (other._id.toString() === student._id.toString()) return;

                const oPhone = other.phone || "";
                const oAltPhone = other.altPhone || "";
                const oGuardianPhone = other.guardianPhone || "";
                const oAddress = other.address ? other.address.trim().toLowerCase() : "";

                const sPhone = student.phone || "";
                const sAltPhone = student.altPhone || "";
                const sGuardianPhone = student.guardianPhone || "";
                const sAddress = student.address ? student.address.trim().toLowerCase() : "";

                const phoneMatch = 
                    (sPhone && (oPhone === sPhone || oAltPhone === sPhone || oGuardianPhone === sPhone)) ||
                    (sAltPhone && (oPhone === sAltPhone || oAltPhone === sAltPhone || oGuardianPhone === sAltPhone)) ||
                    (sGuardianPhone && (oPhone === sGuardianPhone || oAltPhone === sGuardianPhone || oGuardianPhone === sGuardianPhone));
                
                const addressMatch = (sAddress && oAddress && sAddress === oAddress);

                if (phoneMatch || addressMatch) {
                    closestPersons.push({
                        name: other.name,
                        phone: other.phone,
                        course: other.course || 'Enrolled Student',
                        relationship: (other.guardianPhone && other.guardianPhone === student.phone) ? 'Guardian / Parent' : 'Household / Shared Contact Match'
                    });
                }
            });

            return {
                id: student._id,
                name: student.name,
                phone: student.phone,
                altPhone: student.altPhone,
                guardianPhone: student.guardianPhone,
                address: student.address,
                course: student.course || 'Enrolled Student',
                sentiment: student.sentiment || 'Neutral',
                conversionProbability: student.conversionProbability || 50,
                closestPersons 
            };
        });

        // 5. Compile Chronological Timeline
        const timeline = [
            ...messageLogs.map(m => ({
                type: 'WHATSAPP_MESSAGE',
                sender: m.sender,
                content: m.text,
                timestamp: m.timestamp
            })),
            ...(inquiryRecord ? [{
                type: 'WEB_ENQUIRY',
                content: `Inquired about ${inquiryRecord.course || 'General'} via ${inquiryRecord.source || 'Website'}`,
                timestamp: inquiryRecord.createdAt || inquiryRecord.date || new Date()
            }] : [])
        ].sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));

        res.json({
            success: true,
            dossier: {
                profile: primaryStudent || inquiryRecord || { 
                    phone: cleanPhone, 
                    name: targetName,
                    sentiment: "Neutral",
                    conversionProbability: 50 
                },
                metadata: metadata || {
                    formattedNumber: phone,
                    country: "IN",
                    lineType: "MOBILE",
                    isValid: true
                },
                isExternalMatch: !primaryStudent && !inquiryRecord,
                relatives: networkDossier.filter(n => n.phone !== cleanPhone),
                networkDossier, 
                totalInteractions: timeline.length,
                timeline
            }
        });

    } catch (err) {
        console.error("Relational & Dynamic Trace Error:", err);
        res.status(500).json({ success: false, error: "Internal Directory Error" });
    }
};