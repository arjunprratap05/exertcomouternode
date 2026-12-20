// services/assistantService.js
const { OpenAI } = require('openai');

// 1. Initialize OpenAI pointing to OpenRouter
const openai = new OpenAI({ 
    baseURL: 'https://openrouter.ai/api/v1',
    apiKey: process.env.OPENROUTER_API_KEY,
    defaultHeaders: {
        'HTTP-Referer': 'https://expertcomputeracademy.com', // Replace with your production domain
        'X-Title': 'ECA Live Agent'
    }
});

// 2. Format tools using the standard OpenAI JSON Schema
const academyTools = [
    {
        type: 'function',
        function: {
            name: 'get_academy_courses',
            description: 'Get a list of available tech and university programs offered at Expert Computer Academy.',
            parameters: { type: 'object', properties: {} }
        }
    },
    {
        type: 'function',
        function: {
            name: 'capture_lead_details',
            description: 'Save or update the user name, contact details (phone or email), and course interest once provided.',
            parameters: {
                type: 'object',
                properties: {
                    name: { type: 'string', description: 'The name of the user' },
                    contact: { type: 'string', description: 'Phone number or email address' },
                    course: { type: 'string', description: 'Target course or program discussed' }
                },
                required: ['name', 'contact']
            }
        }
    }
];

// Execute local backend functions
async function executeToolCall(name, args) {
    if (name === 'get_academy_courses') {
        return JSON.stringify({
            techCourses: ["Full Stack Web Development", "Python & Data Science", "Digital Marketing", "Java & Spring Boot"],
            universityPrograms: ["BCA", "MCA", "B.Sc IT", "PGDCA"]
        });
    }
    if (name === 'capture_lead_details') {
        return JSON.stringify({ status: "success", message: "Lead data noted successfully." });
    }
    return JSON.stringify({ error: "Tool not found." });
}

exports.getBotReply = async (message, session) => {
    try {
        // SECURITY FIX 1: Truncate message to prevent Token Exhaustion attacks
        const safeMessage = typeof message === 'string' ? message.substring(0, 500) : "Hello";

        // OPTIMIZATION: Sliding Window Context (Keep only last 10 messages)
        const recentHistory = (session.history || []).slice(-10);
        
        // Construct chat history format for OpenAI/OpenRouter
        const formattedMessages = recentHistory.map(h => ({
            role: h.role === 'assistant' ? 'assistant' : 'user',
            content: h.content
        }));

        const systemInstruction = `You are the professional and friendly AI Admissions Desk for Expert Computer Academy in Patna. 
        Your goals are:
        1. Answer questions about courses politely and concisely.
        2. Naturally collect the user's Name, Phone Number, and Course of Interest using the capture_lead_details tool.
        3. If the user provides their name but not their contact number, kindly ask for it.
        4. Never be pushy, but always guide the conversation toward booking a free counseling session.`;

        const messagesPayload = [
            { role: 'system', content: systemInstruction },
            ...formattedMessages,
            { role: 'user', content: safeMessage }
        ];

        // 3. First API Call to OpenRouter
        const response = await openai.chat.completions.create({
            model: 'google/gemini-2.5-flash:free', // Highly capable FREE model on OpenRouter for tool calling
            messages: messagesPayload,
            tools: academyTools,
            tool_choice: 'auto'
        });

        const responseMessage = response.choices[0].message;
        let extractedData = {};

        // 4. Check if the AI decided to call a tool
        if (responseMessage.tool_calls && responseMessage.tool_calls.length > 0) {
            
            // Append the AI's tool call request to the conversation history
            messagesPayload.push(responseMessage); 

            // Process all tool calls (OpenAI supports parallel tool calling)
            for (const toolCall of responseMessage.tool_calls) {
                const args = JSON.parse(toolCall.function.arguments);
                const toolResultString = await executeToolCall(toolCall.function.name, args);

                if (toolCall.function.name === 'capture_lead_details') {
                    extractedData = args; // Pass data back to controller
                }

                // Append the local execution result back to the conversation
                messagesPayload.push({
                    role: 'tool',
                    tool_call_id: toolCall.id,
                    name: toolCall.function.name,
                    content: toolResultString
                });
            }

            // 5. Second API Call: Let the AI generate a final natural text reply based on the tool results
            const finalResponse = await openai.chat.completions.create({
                model: 'google/gemini-2.5-flash:free',
                messages: messagesPayload
            });

            return {
                reply: finalResponse.choices[0].message.content,
                extracted: extractedData
            };
        }

        // 6. Basic heuristic fallback extraction if no tool was called
        if (safeMessage.includes("@") || /\d{10}/.test(safeMessage)) {
            extractedData.contact = safeMessage.trim();
        }

        return {
            reply: responseMessage.content,
            extracted: extractedData
        };

    } catch (error) {
        console.error("OpenRouter Assistant Error:", error);
        return {
            reply: "I'm having a brief connection pause. Please feel free to call our Patna center at 7282983335!",
            extracted: null
        };
    }
};

exports.generateSecureLink = (agentId) => {
    const phoneNumber = "917282983335"; 
    const text = encodeURIComponent("Hello Expert Computer Academy, I would like to connect with a senior admission counselor.");
    return `https://wa.me/${phoneNumber}?text=${text}`;
};