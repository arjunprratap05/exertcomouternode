// routes/lectureRoutes.js
const express = require('express');
const router = express.Router();
const Lecture = require('../models/Lecture');
const { authMiddleware, authorize } = require('../middleware/authMiddleware');

// ==========================================
// 1. ADMIN ACTION: ADD LECTURE
// ==========================================
router.post('/add', 
    authMiddleware, 
    authorize('founder', 'accounts', 'frontoffice'), 
    async (req, res) => {
        try {
            // SECURITY FIX: Explicit Destructuring prevents Mass Assignment / NoSQL Injection
            const { title, course, batchId, startTime, endTime, zoomLink, passcode } = req.body;
            
            if (!title || !course) {
                return res.status(400).json({ success: false, message: "Title and Course are required." });
            }

            const lecture = new Lecture({
                title: String(title).trim(),
                course: String(course).toUpperCase().trim(),
                batchId,
                startTime,
                endTime,
                zoomLink,
                passcode
            });

            await lecture.save();
            res.status(201).json({ success: true, message: "Lecture live on Student Portal" });
        } catch (err) {
            res.status(500).json({ success: false, error: "Failed to deploy lecture." });
        }
    }
);

// ==========================================
// 2. STUDENT ACTION: GET LECTURES BY COURSE
// ==========================================
router.get('/:courseName', authMiddleware, async (req, res) => {
    try {
        const requestedCourse = String(req.params.courseName).toUpperCase().trim();
        
        // SECURITY FIX: BOLA / Data Theft Protection
        // If the user is a student, ensure they are actually enrolled in the requested course.
        // (Assuming req.user.activeBatches or req.user.course is injected into the JWT in authController)
        if (req.user.role === 'student') {
            const enrolledCourses = req.user.activeBatches || [];
            
            // Allow if the requested course matches their legacy root course OR any of their active batches
            const isAuthorized = (req.user.course && req.user.course.toUpperCase() === requestedCourse) || 
                                 enrolledCourses.some(batch => batch.course?.toUpperCase() === requestedCourse);

            if (!isAuthorized) {
                console.warn(`Unauthorized curriculum access attempt by Student ID: ${req.user.id}`);
                return res.status(403).json({ 
                    success: false, 
                    message: "You are not authorized to view the curriculum for this course." 
                });
            }
        }

        // OPTIMIZATION: .lean() prevents memory bloat when loading hundreds of lectures
        const lectures = await Lecture.find({ course: requestedCourse })
                                      .sort({ createdAt: -1 })
                                      .lean();

        res.json({ success: true, lectures });
    } catch (err) {
        console.error("Lecture Fetch Error:", err.message);
        res.status(500).json({ success: false, message: "Could not sync lectures" });
    }
});

// ==========================================
// 3. ADMIN ACTION: DELETE LECTURE
// ==========================================
router.delete('/:id', 
    authMiddleware, 
    authorize('founder'), 
    async (req, res) => {
        try {
            const deletedLecture = await Lecture.findByIdAndDelete(req.params.id);
            if (!deletedLecture) {
                return res.status(404).json({ success: false, message: "Lecture not found" });
            }
            res.json({ success: true, message: "Lecture removed" });
        } catch (err) {
            res.status(500).json({ success: false, message: "Failed to delete lecture." });
        }
    }
);

module.exports = router;