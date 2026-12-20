// controllers/inquiryController.js
const Inquiry = require('../models/Inquiry');
const { publishAuditLog, publishInquiryEmailJob } = require('../services/queueService'); 

exports.processNewLead = async (req, res) => {
    try {
        let { name, email, phone, message, course, source = 'Website' } = req.body;
        
        // 1. STRICT TYPE COERCION (NoSQL Injection Defense)
        if (!name || !phone) {
            return res.status(400).json({ success: false, message: "Name and phone number are required." });
        }
        
        // Force inputs to Strings so .trim() and .toLowerCase() never crash the server
        name = String(name).trim();
        phone = String(phone).trim();
        const cleanEmail = (email && String(email).trim() !== "" && String(email) !== "Not Provided") 
            ? String(email).toLowerCase().trim() 
            : "Not Provided";

        // 2. SMART DUPLICATE CHECK
        const duplicateQuery = [{ phone }];
        if (cleanEmail !== "Not Provided") {
            duplicateQuery.push({ email: cleanEmail });
        }

        const existingInquiry = await Inquiry.findOne({ $or: duplicateQuery }).lean();

        if (existingInquiry) {
            return res.status(409).json({ 
                success: false, 
                message: "An inquiry with this phone number or email already exists in our system. Our team will contact you shortly!" 
            });
        }

        // 3. SAVE NEW LEAD
        const newInquiry = new Inquiry({ 
            name, 
            email: cleanEmail, 
            phone, 
            course, 
            message, 
            source 
        });
        
        await newInquiry.save();

        // 4. DURABLE QUEUE DISPATCH
        // Uses Upstash Redis. Guaranteed to execute even if the Vercel container spins down instantly.
        publishInquiryEmailJob(newInquiry).catch(err => {
            console.warn("Background mail queue dispatch failed:", err.message);
        });
        
        res.status(200).json({ success: true, message: "Inquiry captured successfully." });
    } catch (error) {
        console.error("Inquiry Controller Error:", error.message);
        res.status(500).json({ success: false, message: "Server error." });
    }
};

exports.updateEnquiry = async (req, res) => {
    try {
        const { id } = req.params;
        const { isContacted, remarks, auditAction, targetName } = req.body;

        const updatedInquiry = await Inquiry.findByIdAndUpdate(
            id,
            { isContacted, remarks },
            { new: true }
        );

        if (!updatedInquiry) {
            return res.status(404).json({ success: false, message: "Lead not found" });
        }

        // 5. UNIFIED AUDIT LOGGING (Queue-Based)
        if (auditAction) {
            const adminIdentifier = req.user?.username 
                ? `${req.user.role?.toUpperCase() || 'ADMIN'} (${req.user.username})` 
                : "System";
                
            publishAuditLog({
                action: String(auditAction),
                performedBy: adminIdentifier,
                targetName: targetName ? String(targetName) : updatedInquiry.name,
                details: `Lead status updated. Contacted: ${isContacted}`
            });
        }

        res.status(200).json({ success: true, data: updatedInquiry });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};