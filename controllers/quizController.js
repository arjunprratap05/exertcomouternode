// controllers/quizController.js
const { Quiz, QuizAttempt } = require('../models/Quiz');
const AuditLog = require('../models/AuditLog');
const Student = require('../models/student');
const pdfParse = require('pdf-parse');
const axios = require('axios');

// ==========================================
// ADMIN: QUIZ MANAGEMENT
// ==========================================

exports.createQuiz = async (req, res) => {
    try {
        const newQuiz = await Quiz.create({ ...req.body, status: 'LOCKED' });

        // Dynamically format the role & username from the JWT
        const rawRole = req.user?.role || "Unknown";
        const username = req.user?.username || "System";
        const formattedRole = rawRole.charAt(0).toUpperCase() + rawRole.slice(1);
        const adminIdentifier = `${formattedRole} (${username})`;

        await AuditLog.create({
            action: "Quiz Deployed",
            performedBy: adminIdentifier, 
            targetName: newQuiz.title,
            details: `Target Program: ${newQuiz.targetCourse}`
        });

        res.status(201).json({ success: true, data: newQuiz });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// [OPTIMIZED] O(1) Batched query for Admin Dashboard
exports.getAdminQuizzes = async (req, res) => {
    try {
        // 1. Fetch quizzes as lightweight JS objects (.lean())
        const quizzes = await Quiz.find().sort({ createdAt: -1 }).lean();
        const quizIds = quizzes.map(q => q._id);

        // 2. Fetch ALL attempts for these quizzes in a SINGLE query
        const allAttempts = await QuizAttempt.find({ quizId: { $in: quizIds } })
            .select('quizId studentId score') 
            .lean();

        // 3. Process relationships in memory safely
        const quizzesWithAnalytics = quizzes.map(quiz => {
            const quizAttempts = allAttempts.filter(a => a.quizId.toString() === quiz._id.toString());
            
            const passingScore = Math.ceil((quiz.questions?.length || 0) * 0.6);
            const passedAttempts = quizAttempts.filter(a => a.score >= passingScore);

            return {
                ...quiz,
                studentsAttempted: new Set(quizAttempts.map(a => a.studentId.toString())).size,
                studentsPassed: new Set(passedAttempts.map(a => a.studentId.toString())).size,
                totalAttempts: quizAttempts.length
            };
        });

        res.status(200).json({ success: true, data: quizzesWithAnalytics });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

exports.deleteQuiz = async (req, res) => {
    try {
        const { id } = req.params;
        
        const quizToDelete = await Quiz.findById(id);
        if (!quizToDelete) return res.status(404).json({ success: false, message: "Quiz not found" });

        await Quiz.findByIdAndDelete(id);

        const rawRole = req.user?.role || "Unknown";
        const username = req.user?.username || "System";
        const formattedRole = rawRole.charAt(0).toUpperCase() + rawRole.slice(1);
        const adminIdentifier = `${formattedRole} (${username})`;

        await AuditLog.create({
            action: "Quiz Terminated",
            performedBy: adminIdentifier, 
            targetName: quizToDelete.title,
            details: `Exam permanently deleted from vault`
        });

        res.status(200).json({ success: true, message: "Quiz deleted successfully" });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

exports.toggleQuizStatus = async (req, res) => {
    try {
        const { id } = req.params;
        const quiz = await Quiz.findById(id);
        if (!quiz) return res.status(404).json({ success: false, message: "Quiz not found" });

        quiz.status = quiz.status === 'ACTIVE' ? 'LOCKED' : 'ACTIVE';
        await quiz.save();

        const rawRole = req.user?.role || "Unknown";
        const username = req.user?.username || "System";
        const formattedRole = rawRole.charAt(0).toUpperCase() + rawRole.slice(1);
        
        await AuditLog.create({
            action: quiz.status === 'ACTIVE' ? "Quiz Unlocked (Published)" : "Quiz Locked (Hidden)",
            performedBy: `${formattedRole} (${username})`, 
            targetName: quiz.title,
            details: `Visibility changed to ${quiz.status}`
        });

        res.status(200).json({ 
            success: true, 
            status: quiz.status,
            message: `Quiz is now ${quiz.status === 'ACTIVE' ? 'Visible to students' : 'Hidden from students'}`
        });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// ==========================================
// STUDENT: QUIZ INTERACTION
// ==========================================

exports.getQuizForStudent = async (req, res) => {
    try {
        // Excludes the 'correctIndex' field so students cannot cheat
        const quiz = await Quiz.findById(req.params.quizId).select('-questions.correctIndex').lean();
        if (!quiz) return res.status(404).json({ success: false, message: "Quiz not found" });
        
        res.status(200).json({ success: true, data: quiz });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// [OPTIMIZED] O(1) Batched query for Student Dashboard
exports.getStudentQuizzes = async (req, res) => {
    try {
        const studentId = req.user._id || req.user.id;
        
        const student = await Student.findById(studentId).lean();
        if (!student) return res.status(404).json({ success: false, message: "Student not found" });

        const enrolledCourses = student.enrollments ? student.enrollments.map(e => e.course) : [];
        if (student.course && !enrolledCourses.includes(student.course)) {
            enrolledCourses.push(student.course);
        }

        const availableQuizzes = await Quiz.find({
            $or: [
                { targetCourse: { $in: enrolledCourses } },
                { targetCourse: "ALL" }
            ],
            status: 'ACTIVE'
        }).select('-questions.correctIndex').lean();

        const quizIds = availableQuizzes.map(q => q._id);

        // Fetch all attempts for this student across all their quizzes in 1 query
        const studentAttempts = await QuizAttempt.find({ 
            studentId, 
            quizId: { $in: quizIds } 
        }).select('quizId score').lean();

        const quizzesWithAttempts = availableQuizzes.map(quiz => {
            const attemptsForThisQuiz = studentAttempts.filter(a => a.quizId.toString() === quiz._id.toString());
            
            const passingScore = Math.ceil((quiz.questions?.length || 0) * 0.6);
            const hasPassed = attemptsForThisQuiz.some(attempt => attempt.score >= passingScore);

            return {
                ...quiz,
                attemptsUsed: attemptsForThisQuiz.length,
                maxAttempts: 3,
                hasPassed: hasPassed
            };
        });

        res.status(200).json({ success: true, data: quizzesWithAttempts });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// [OPTIMIZED] Read-only lean operations for fast mass-grading
exports.submitQuiz = async (req, res) => {
    try {
        const { quizId } = req.params;
        const { studentAnswers } = req.body; 
        
        const studentId = req.user._id || req.user.id; 

        // Use .lean() to prevent memory bloat during mass submissions
        const masterQuiz = await Quiz.findById(quizId).lean();
        if (!masterQuiz) return res.status(404).json({ success: false, message: "Quiz not found" });

        if (!Array.isArray(studentAnswers)) {
            return res.status(400).json({ success: false, message: "Invalid answers format." });
        }

        // SECURITY GATE (.lean() keeps this fast)
        const existingAttempts = await QuizAttempt.find({ studentId, quizId }).lean();
        
        if (existingAttempts.length >= 3) {
            return res.status(403).json({ success: false, message: "Maximum attempts (3) reached for this exam." });
        }

        const passingScore = Math.ceil(masterQuiz.questions.length * 0.6);
        const hasPassed = existingAttempts.some(attempt => attempt.score >= passingScore);
        if (hasPassed) {
            return res.status(403).json({ success: false, message: "You have already passed this exam. Retakes are locked." });
        }

        // Auto-Grade
        let calculatedScore = 0;
        masterQuiz.questions.forEach((question, index) => {
            if (studentAnswers[index] !== null && studentAnswers[index] !== undefined && studentAnswers[index] === question.correctIndex) {
                calculatedScore++;
            }
        });

        const attempt = await QuizAttempt.create({
            studentId,
            quizId,
            studentAnswers,
            score: calculatedScore,
            totalQuestions: masterQuiz.questions.length
        });

        res.status(200).json({ 
            success: true, 
            score: calculatedScore, 
            total: masterQuiz.questions.length,
            attemptId: attempt._id
        });

    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// ==========================================
// AI / LLM: PDF TO QUIZ GENERATOR
// ==========================================

exports.generateQuizFromPdf = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ success: false, message: "No PDF file provided." });
        }

        console.log("[AI Quiz] Parsing PDF Document safely...");
        
        // SECURITY FIX: Limit parse to 2 pages to prevent CPU event-loop blocking
        const pdfData = await pdfParse(req.file.buffer, { max: 2 });
        let extractedText = pdfData.text.replace(/\s+/g, ' ').trim();

        const contextText = extractedText.substring(0, 3000);

        console.log("[AI Quiz] Querying LLM for precise JSON Generation...");

        // Use OpenRouter for strict JSON structuring instead of raw web-search
        const response = await axios.post(
            'https://openrouter.ai/api/v1/chat/completions',
            {
                model: "openrouter/free", 
                messages: [
                    { 
                        role: "system", 
                        content: `You are an expert curriculum designer. Generate 3 multiple choice questions based on the provided text.
                        You MUST output ONLY a valid JSON object. Do not wrap it in markdown blockquotes or add conversational text.
                        The JSON structure must exactly match this format:
                        {
                            "questions": [
                                {
                                    "question": "Question text?",
                                    "options": ["Option A", "Option B", "Option C", "Option D"],
                                    "correctIndex": 0,
                                    "explanation": "Brief explanation of the answer."
                                }
                            ]
                        }`
                    },
                    { role: "user", content: `Here is the reference text:\n\n${contextText}` }
                ],
                temperature: 0.2
            },
            {
                headers: {
                    "Authorization": `Bearer ${process.env.OPENROUTER_API_KEY}`,
                    "Content-Type": "application/json"
                }
            }
        );

        let aiAnswer = response.data.choices?.[0]?.message?.content || "";

        if (!aiAnswer) {
            throw new Error("LLM failed to generate a response.");
        }

        let cleanJson = aiAnswer.replace(/```json/gi, '').replace(/```/g, '').trim();
        
        const startIndex = cleanJson.indexOf('{');
        const endIndex = cleanJson.lastIndexOf('}');
        
        if (startIndex === -1 || endIndex === -1) {
            throw new Error("Invalid JSON structure returned by AI.");
        }
        
        cleanJson = cleanJson.substring(startIndex, endIndex + 1);

        let parsedData;
        try {
            parsedData = JSON.parse(cleanJson);
        } catch (parseError) {
            console.error("[AI Quiz] JSON Parse failed on:", cleanJson);
            throw new Error("The AI returned badly formatted JSON data.");
        }

        if (!parsedData.questions || !Array.isArray(parsedData.questions)) {
            throw new Error("Missing questions array in AI response.");
        }

        const formattedQuestions = parsedData.questions.map(q => ({
            question: q.question || "Generated Question",
            options: q.options || ["A", "B", "C", "D"],
            correctIndex: typeof q.correctIndex === 'number' ? q.correctIndex : 0,
            explanation: q.explanation || "No explanation provided." 
        }));

        return res.status(200).json({ 
            success: true, 
            questions: formattedQuestions 
        });

    } catch (error) {
        console.error("AI Quiz Generator Error:", error.message);
        return res.status(500).json({ 
            success: false, 
            message: "The AI request failed to format properly. Please click 'Generate' again!" 
        });
    }
};