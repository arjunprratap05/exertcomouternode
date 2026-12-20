// services/aiService.js
const { OpenAI } = require('openai');
const Message = require('../models/Message');
const Student = require('../models/student');
const { sendWhatsAppMessage } = require('./whatsappService');
const courseData = require('../data/course'); 

// 1. Initialize OpenAI SDK pointing to OpenRouter's edge gateway
const openai = new OpenAI({ 
    baseURL: 'https://openrouter.ai/api/v1',
    apiKey: process.env.OPENROUTER_API_KEY,
    defaultHeaders: {
        'HTTP-Referer': 'https://expertcomputeracademy.com', // Updated to production domain
        'X-Title': 'ECA Live Agent'
    }
});

// Helper function for Deep ML sentiment and intent analysis
async function analyzeStudentDeepML(messageText, history) {
    try {
        const response = await openai.chat.completions.create({
            model: 'openrouter/free', 
            response_format: { type: "json_object" },
            messages: [
                {
                    role: "system",
                    content: `You are a Deep ML classification engine. Analyze the student's message and history. Return a JSON object with:
                    - "sentiment": "positive", "neutral", or "negative"
                    - "intent": "course_inquiry", "fee_negotiation", "technical_issue", or "general"
                    - "conversionProbability": a number from 0 to 100 representing likelihood to enroll`
                },
                ...history,
                { role: "user", content: messageText }
            ]
        });

        return JSON.parse(response.choices[0].message.content);
    } catch (err) {
        console.error("Deep ML Analysis Error:", err);
        return { sentiment: "neutral", intent: "general", conversionProbability: 50 };
    }
}

exports.processAiResponse = async (studentPhone, messageText) => {
    try {
        // OPTIMIZATION 1: Parallelize Database Reads & Add .lean() for speed
        const [student, history] = await Promise.all([
            Student.findOne({ phone: studentPhone }).lean(),
            Message.find({ phoneNumber: studentPhone }).sort({ timestamp: -1 }).limit(10).lean()
        ]);

        const formattedHistory = history.reverse().map(msg => ({
            role: msg.sender === 'student' ? 'user' : 'assistant',
            content: msg.text
        }));

        // Format Tech Courses for AI
        const techString = courseData.techCoursesData.map(c => 
            `- ${c.title}: ₹${c.fee} (Modules: ${c.modules.slice(0,2).join(', ')}...)`
        ).join('\n');

        // Format University Programs for AI
        const uniString = courseData.universityPrograms.map(u => 
            `- ${u.title} at ${u.university}: ₹${u.fee} (For: ${u.cat})`
        ).join('\n');

        const systemPrompt = `You are the official admissions assistant for Expert Computer Academy. 
        Use the following LIVE course data to answer student inquiries accurately. 
        All fees are in INR (₹).

        [TECHNICAL COURSES]
        ${techString}

        [UNIVERSITY PROGRAMS]
        ${uniString}

        YOUR RULES:
        1. Only quote prices and courses from the lists above.
        2. If a student asks about a course not listed, say you will have a counselor check the full catalog tomorrow morning.
        3. If they give their name, end your reply with exactly: |||{"update": {"name": "[Name]", "leadStatus": "Warm Lead"}}|||
        4. If they seem frustrated or have an urgent issue, end your reply with exactly: |||{"update": {"leadStatus": "Urgent Support Needed"}}|||
        
        Keep answers short, friendly, and formatted nicely for WhatsApp.`;

        // OPTIMIZATION 2: Execute both AI Models CONCURRENTLY to slash WhatsApp response latency
        const chatCompletionPromise = openai.chat.completions.create({
            model: 'openrouter/free', // Recommendation: use 4o-mini for chatbots to save 90% cost vs 4o
            messages: [{ role: 'system', content: systemPrompt }, ...formattedHistory, { role: 'user', content: messageText }]
        });

        const mlInsightsPromise = analyzeStudentDeepML(messageText, formattedHistory);

        // Wait for both models to finish
        const [completion, mlInsights] = await Promise.all([chatCompletionPromise, mlInsightsPromise]);

        // Background update for ML insights (Fire and Forget to save time)
        Student.updateOne(
            { phone: studentPhone },
            { $set: { sentiment: mlInsights.sentiment, conversionProbability: mlInsights.conversionProbability } }
        ).catch(err => console.warn("Failed to save ML insights:", err.message));

        const aiReply = completion.choices[0].message.content;
        
        // Parse for secret JSON command
        const commandRegex = /\|\|\|(.*?)\|\|\|/;
        const match = aiReply.match(commandRegex);
        let finalMessage = aiReply;

        if (match) {
            try {
                const command = JSON.parse(match[1]);
                
                // SECURITY FIX 1: Strict Allowlist (Defeats Prompt Injection Database Takeover)
                if (command.update) {
                    const allowedFields = ['name', 'leadStatus'];
                    const safeUpdatePayload = {};
                    
                    for (const field of allowedFields) {
                        if (command.update[field] !== undefined) {
                            safeUpdatePayload[field] = String(command.update[field]); // Coerce to string to prevent NoSQL injection
                        }
                    }

                    // Only update if the AI extracted safe, permitted fields
                    if (Object.keys(safeUpdatePayload).length > 0) {
                        await Student.updateOne({ phone: studentPhone }, { $set: safeUpdatePayload });
                    }
                }
                
                finalMessage = aiReply.replace(commandRegex, '').trim();
            } catch (err) {
                console.error("AI Command parse error:", err.message);
            }
        }

        // OPTIMIZATION 3: Parallelize saving the message and sending the WhatsApp API request
        await Promise.all([
            Message.create({ phoneNumber: studentPhone, sender: 'bot', text: finalMessage }),
            sendWhatsAppMessage(studentPhone, finalMessage)
        ]);

    } catch (error) {
        console.error('AI Processing Error:', error);
    }
};