const assistantService = require('../services/assistantService');
const ChatSession = require('../models/ChatSession');
const { redisConnection, publishAssistantLeadJob } = require('../services/queueService');

// ============================================================================
// ALGORITHMIC LEAD SCORING & DETERMINISTIC EXTRACTION ENGINE
// ============================================================================

const COURSE_KEYWORDS = {
    'PGDCA': /\b(pgdca|post graduate diploma)\b/i,
    'DCA': /\b(dca|diploma in computer)\b/i,
    'ADCA': /\b(adca|advance diploma)\b/i,
    'Tally Prime & GST': /\b(tally|gst|accounting|accounts)\b/i,
    'Python & AI': /\b(python|ai|artificial intelligence|machine learning|data science)\b/i,
    'Full Stack Web Dev': /\b(web|react|node|mern|full stack|coding|programming|javascript|html)\b/i,
    'Hardware & Networking': /\b(hardware|networking|ccna|repair)\b/i,
    'Typing (Hindi/English)': /\b(typing|steno|beltron|ssc typing)\b/i
};

/**
 * 1. Deterministic Fallback Extractor ($O(N)$)
 * Catches Indian mobile numbers, emails, and courses even if the LLM JSON misses them.
 */
function deterministicExtract(messageText, currentLeadData) {
    const extracted = { ...currentLeadData };

    // Match Indian 10-digit mobile numbers
    const phoneMatch = messageText.match(/(?:\+91[\-\s]?)?[6-9]\d{9}\b/);
    
    // SECURITY FIX: Safe, non-backtracking email regex to prevent ReDoS CPU freezing
    const emailMatch = messageText.match(/\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,6}\b/);

    if (!extracted.contact) {
        if (phoneMatch) extracted.contact = phoneMatch[0].replace(/\D/g, '').slice(-10);
        else if (emailMatch) extracted.contact = emailMatch[0].toLowerCase().trim();
    }

    // Match Course Intent
    if (!extracted.course) {
        for (const [courseName, regex] of Object.entries(COURSE_KEYWORDS)) {
            if (regex.test(messageText)) {
                extracted.course = courseName;
                break;
            }
        }
    }

    // Heuristic Name Extractor 
    if (!extracted.name) {
        const nameMatch = messageText.match(/(?:my name is|i am|this is|myself)\s+([a-zA-Z]{2,15}(?:\s+[a-zA-Z]{2,15})?)/i);
        if (nameMatch && nameMatch[1]) {
            const candidate = nameMatch[1].trim();
            if (!/^(interested|looking|student|calling|from|in)$/i.test(candidate)) {
                extracted.name = candidate.replace(/\b\w/g, l => l.toUpperCase());
            }
        }
    }

    return extracted;
}

/**
 * 2. Multi-Factor Lead Scoring Algorithm (0 - 100 Scale)
 */
function calculateLeadScore(session) {
    let score = 0;
    const { leadData, history = [] } = session;

    if (leadData.contact) {
        score += /^\d{10}$/.test(leadData.contact.replace(/\D/g, '')) ? 30 : 20; 
    }
    if (leadData.name) score += 10;
    if (leadData.course && leadData.course !== "General Inquiry") score += 10;

    const fullUserText = history
        .filter(h => h.role === 'user')
        .map(h => h.content)
        .join(' ');

    if (/\b(fee|fees|price|cost|discount|installment|payment)\b/i.test(fullUserText)) score += 15; 
    if (/\b(batch|timing|schedule|demo|join|admission|enroll|start|seat)\b/i.test(fullUserText)) score += 15; 
    if (/\b(urgent|today|tomorrow|immediately|certificate|job|placement)\b/i.test(fullUserText)) score += 10; 
    if (history.length >= 6) score += 10; 

    const finalScore = Math.min(100, score);
    const tier = finalScore >= 75 ? 'HOT 🔥' : finalScore >= 45 ? 'WARM ⚡' : 'COLD ❄️';

    return { score: finalScore, tier };
}

// ============================================================================
// MAIN CONTROLLER
// ============================================================================

exports.handleAssistantRequest = async (req, res) => {
    try {
        const { type, message, agentId, sessionId } = req.body;

        if (!sessionId && type === 'chat') {
            return res.status(400).json({ success: false, reply: "Session ID required." });
        }

        if (type === 'chat') {
            // SECURITY FIX: Truncate input to 1000 characters to prevent Token Exhaustion and Regex attacks
            const safeMessage = typeof message === 'string' ? message.substring(0, 1000) : "";
            if (!safeMessage) return res.json({ success: true, reply: "How can I help you today?" });

            const REDIS_SESSION_KEY = `chat:session:${sessionId}`;
            let session = null;

            // 1. FAST PATH: Fetch Session from Upstash Redis Cache
            try {
                const cachedSession = await redisConnection.get(REDIS_SESSION_KEY);
                if (cachedSession) {
                    session = JSON.parse(cachedSession);
                }
            } catch (redisErr) {
                console.warn("Redis session read skipped:", redisErr.message);
            }

            // 2. FALLBACK: Fetch from MongoDB if not in Redis
            if (!session) {
                let dbSession = await ChatSession.findOne({ sessionId }).lean();
                if (!dbSession) {
                    dbSession = {
                        sessionId,
                        history: [],
                        leadData: { name: null, contact: null, course: null },
                        isLeadSaved: false
                    };
                }
                session = dbSession;
            }

            // 3. Get AI Reply using the safe truncated message
            const botResponse = await assistantService.getBotReply(safeMessage, session);
            
            if (!botResponse || !botResponse.reply) {
                return res.json({ 
                    success: true, 
                    reply: "I'm having a little trouble connecting right now. Please call us at 7282983335!" 
                });
            }

            // 4. Merge AI Extractions + Deterministic Regex Fallbacks
            if (botResponse.extracted) {
                if (botResponse.extracted.name) session.leadData.name = botResponse.extracted.name;
                if (botResponse.extracted.contact) session.leadData.contact = botResponse.extracted.contact;
                if (botResponse.extracted.course) session.leadData.course = botResponse.extracted.course;
            }
            session.leadData = deterministicExtract(safeMessage, session.leadData);

            // 5. Update Rolling Context Window (Last 10 messages)
            session.history.push({ role: 'user', content: safeMessage });
            session.history.push({ role: 'assistant', content: botResponse.reply });

            if (session.history.length > 10) {
                session.history = session.history.slice(-10);
            }

            // 6. Compute Real-Time Algorithmic Lead Score
            const { score: leadScore, tier: leadTier } = calculateLeadScore(session);

            // 7. NON-BLOCKING QUEUE DISPATCH (Lead Save + Email + Audit Log)
            if (session.leadData.name && session.leadData.contact && !session.isLeadSaved && !session.leadData.isLeadSaved) {
                session.isLeadSaved = true;
                session.leadData.isLeadSaved = true;

                publishAssistantLeadJob({
                    sessionId,
                    leadData: session.leadData,
                    leadScore,
                    leadTier,
                    sessionSnapshot: session
                });
            } else {
                ChatSession.findOneAndUpdate(
                    { sessionId },
                    { 
                        $set: { 
                            history: session.history, 
                            leadData: session.leadData, 
                            isLeadSaved: session.isLeadSaved || false 
                        } 
                    },
                    { upsert: true }
                ).catch(err => console.error("Background session sync warning:", err.message));
            }

            // 8. Cache updated session in Upstash Redis for 24 hours
            redisConnection.set(REDIS_SESSION_KEY, JSON.stringify(session), 'EX', 86400).catch(() => {});

            // 9. Respond instantly to the student
            return res.json({ 
                success: true, 
                reply: botResponse.reply,
                leadScore 
            });
        }

        if (type === 'redirect') {
            const secureUrl = assistantService.generateSecureLink(agentId);
            return res.json({ success: true, url: secureUrl });
        }

    } catch (error) {
        console.error("ASSISTANT ERROR:", error);
        res.status(500).json({ 
            success: false, 
            reply: "Expert AI is syncing. Please call 7282983335 for immediate assistance." 
        });
    }
};