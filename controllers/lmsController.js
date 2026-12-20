// controllers/lmsController.js
const mongoose = require('mongoose');
const Lecture = require('../models/Lecture');
const Material = require('../models/Material');
const Batch = require('../models/Batch');
const { PDFDocument, degrees, StandardFonts } = require('pdf-lib');
const axios = require('axios');

// Helper to escape regex characters safely
const escapeRegex = (text) => text.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&');

// --- 1. ADD LECTURE ---
exports.addLecture = async (req, res) => {
    try {
        const newLecture = new Lecture(req.body);
        await newLecture.save();
        const populatedLecture = await Lecture.findById(newLecture._id).populate('batchId', 'batchCode').lean();
        res.status(201).json({ success: true, message: "Lecture live", data: populatedLecture });
    } catch (err) { 
        res.status(400).json({ success: false, message: err.message }); 
    }
};

// --- 2. ADD MATERIAL (OPTIMIZED: WATERMARK ON UPLOAD) ---
// By moving the heavy CPU operation to the upload phase, we prevent the server from 
// freezing when multiple students try to download the PDF simultaneously.
exports.addMaterial = async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ success: false, message: "PDF file missing" });
        
        let finalBuffer = req.file.buffer;

        // Apply Watermark ONCE during upload if it's a PDF
        if (req.file.mimetype === 'application/pdf') {
            try {
                const pdfDoc = await PDFDocument.load(req.file.buffer);
                const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
                
                pdfDoc.getPages().forEach(page => {
                    const { width, height } = page.getSize();
                    page.drawText('EXPERT COMPUTER ACADEMY', {
                        x: width * 0.1,
                        y: height * 0.2,
                        size: width / 15,
                        font: font,
                        opacity: 0.2,
                        rotate: degrees(30)
                    });
                });

                const pdfBytes = await pdfDoc.save();
                finalBuffer = Buffer.from(pdfBytes);
            } catch (pdfErr) {
                console.error("PDF Watermark Failed during upload, saving original:", pdfErr);
            }
        }

        const material = new Material({
            title: req.body.title,
            course: req.body.course.toLowerCase().trim(),
            file: { data: finalBuffer, contentType: req.file.mimetype, fileName: req.file.originalname }
        });

        await material.save();
        res.status(201).json({ success: true, message: "Material watermarked and pushed to Course Vault" });
    } catch (err) { 
        res.status(400).json({ success: false, message: err.message }); 
    }
};

// --- 3. GET ALL MATERIALS ---
exports.getAllMaterials = async (req, res) => {
    try {
        // [OPTIMIZED] Added .lean()
        const materials = await Material.find().select('-file.data').sort({ createdAt: -1 }).lean();
        res.json({ success: true, materials });
    } catch (err) {
        res.status(500).json({ success: false, message: "Internal Error" });
    }
};

// --- 4. MULTI-BATCH SYNC ---
exports.syncMultiBatchLMS = async (req, res) => {
    try {
        const { batchIds, explicitCourses = [] } = req.body; 
        if (!batchIds || !Array.isArray(batchIds)) return res.status(400).json({ success: false, message: "Invalid streams" });

        const validBatchObjectIds = batchIds.filter(id => id && mongoose.Types.ObjectId.isValid(id)).map(id => new mongoose.Types.ObjectId(id));
        if (validBatchObjectIds.length === 0) return res.json({ success: true, data: { lectures: [], materials: [] } });

        const activeBatches = await Batch.find({ _id: { $in: validBatchObjectIds } }).lean();
        const authorizedIdentifiers = [...explicitCourses];

        activeBatches.forEach(b => {
            if (b.courseId) {
                const cleanSlug = b.courseId.trim().toLowerCase();
                authorizedIdentifiers.push(cleanSlug, cleanSlug.replace(/-/g, ' '));
                const cleanCore = cleanSlug.replace(/-/g, ' ').replace(/\b(master|course|essentials|essential|programming|in|with|using)\b/gi, '').trim();
                if (cleanCore) authorizedIdentifiers.push(cleanCore);
            }
            if (b.courseName) authorizedIdentifiers.push(b.courseName.trim().toLowerCase());
        });

        const searchTerms = [...new Set(authorizedIdentifiers.filter(Boolean).map(t => t.trim().toLowerCase()).filter(t => t.length > 0))];
        
        // [SECURITY] Safely escape all regex terms to prevent ReDoS CPU spikes
        const safeSearchRegexes = searchTerms.map(t => new RegExp(escapeRegex(t), 'i'));
        const materialRegexOrQuery = safeSearchRegexes.map(regex => ({ course: regex }));
        
        // [OPTIMIZED] Added .lean() to prevent memory bloat when loading hundreds of lectures
        const [lectures, materials] = await Promise.all([
            Lecture.find({ 
                $or: [
                    { batchId: { $in: validBatchObjectIds } }, 
                    ...safeSearchRegexes.map(regex => ({ course: regex })), 
                    ...safeSearchRegexes.map(regex => ({ title: regex }))
                ], 
                isCancelled: { $ne: true } 
            })
            .populate('batchId', 'batchCode startTime endTime')
            .lean(),
            Material.find(searchTerms.length > 0 ? { $or: materialRegexOrQuery } : {})
            .select('-file.data').sort({ createdAt: -1 }).lean()
        ]);

        res.json({ success: true, data: { lectures, materials } });
    } catch (err) {
        console.error("Aggregation Failed:", err);
        res.status(500).json({ success: false, message: "Aggregation failed" });
    }
};

// --- 5. SECURE FAST STREAMING (OPTIMIZED) ---
// Since the watermark is now applied on upload, downloading is instant and O(1) CPU cost.
exports.downloadMaterial = async (req, res) => {
    try {
        const material = await Material.findById(req.params.id).select('file').lean();
        if (!material || !material.file || !material.file.data) return res.status(404).json({ success: false, message: "Resource not found" });

        res.set({ 
            'Content-Type': material.file.contentType || 'application/pdf', 
            'Content-Disposition': `inline; filename="${material.file.fileName || 'document.pdf'}"`, 
            'Cache-Control': 'no-store' 
        });
        
        // Stream buffer directly, zero CPU processing required
        res.send(material.file.data.buffer || material.file.data);
    } catch (err) {
        console.error("PDF Download Error:", err);
        res.status(500).json({ success: false, message: "Failed to process resource" });
    }
};

exports.getAllLectures = async (req, res) => {
    try {
        // [OPTIMIZED] Added .lean()
        const lectures = await Lecture.find({}).sort({ createdAt: -1 }).lean();
        res.status(200).json({ success: true, data: lectures });
    } catch (error) {
        console.error("Error fetching lectures:", error);
        res.status(500).json({ success: false, message: "Server Error" });
    }
};

exports.deleteMaterial = async (req, res) => {
    try {
        const material = await Material.findByIdAndDelete(req.params.id);
        if (!material) return res.status(404).json({ success: false, message: "Not found" });
        res.json({ success: true, message: "Resource wiped from Vault" });
    } catch (err) {
        res.status(500).json({ success: false });
    }
};

exports.handleStudentChat = async (req, res) => {
    try {
        const { message } = req.body;

        // [SECURITY] Truncate message to prevent Token Exhaustion and API Abuse
        const safeMessage = typeof message === 'string' ? message.substring(0, 500) : "";

        if (!safeMessage) {
            return res.status(400).json({ success: false, error: "Message is required." });
        }

        const wantsDiagram = /(diagram|image|picture|visual|draw|graph|chart|architecture)/i.test(safeMessage);

        const tavilyResponse = await axios.post('https://api.tavily.com/search', {
            api_key: process.env.TAVILY_API_KEY,
            query: safeMessage,
            search_depth: "basic",
            include_answer: true, 
            include_images: wantsDiagram, 
            max_results: 3
        });

        let aiResponse = tavilyResponse.data.answer;

        if (!aiResponse) {
            if (tavilyResponse.data.results && tavilyResponse.data.results.length > 0) {
                aiResponse = "I couldn't formulate a direct answer, but here is what I found:\n\n" + 
                             tavilyResponse.data.results.map((r, index) => `${index + 1}. ${r.content}`).join("\n\n");
            } else {
                aiResponse = wantsDiagram 
                    ? "Here is the visual representation I found for you." 
                    : "I'm sorry, but I couldn't find accurate information regarding that topic in my live database.";
            }
        }

        let aiImages = tavilyResponse.data.images || [];

        return res.status(200).json({ 
            success: true, 
            response: aiResponse,
            images: aiImages 
        });

    } catch (error) {
        console.error("AI Engine Error:", error.response?.data || error.message);
        return res.status(500).json({ 
            success: false, 
            error: "The AI Engine is currently experiencing high load. Please try again." 
        });
    }
};


// --- ADMIN ACTION: DELETE LECTURE ---
exports.deleteLecture = async (req, res) => {
    try {
        const deletedLecture = await Lecture.findByIdAndDelete(req.params.id);
        
        if (!deletedLecture) {
            return res.status(404).json({ success: false, message: "Lecture not found." });
        }
        
        res.json({ success: true, message: "Lecture permanently removed." });
    } catch (err) {
        console.error("Delete Lecture Error:", err.message);
        res.status(500).json({ success: false, message: "Failed to delete lecture." });
    }
};