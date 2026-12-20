// src/utils/aiAlgorithms.js

const STOP_WORDS = new Set(['the', 'is', 'at', 'which', 'on', 'for', 'a', 'an', 'to', 'in', 'of', 'and', 'please', 'can', 'you']);

/**
 * 1. Tokenizer & Normalizer
 */
function tokenize(text) {
    if (!text || typeof text !== 'string') return [];
    return text
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, '')
        .split(/\s+/)
        .filter(word => word.length > 1 && !STOP_WORDS.has(word));
}

/**
 * 2. Jaccard Similarity Index
 */
function calculateJaccardSimilarity(tokensA, tokensB) {
    if (!tokensA.length || !tokensB.length) return 0;
    
    // OPTIMIZATION: Use smaller array for the loop to increase speed
    const [smaller, larger] = tokensA.length < tokensB.length 
        ? [tokensA, new Set(tokensB)] 
        : [tokensB, new Set(tokensA)];
        
    let intersection = 0;
    for (const item of smaller) {
        if (larger.has(item)) intersection++;
    }
    
    const union = smaller.length + larger.size - intersection;
    return union === 0 ? 0 : intersection / union;
}

/**
 * 3. Sorensen-Dice Bigram Coefficient
 */
function getBigrams(str) {
    const s = str.toLowerCase().replace(/\s+/g, '');
    const bigrams = [];
    for (let i = 0; i < s.length - 1; i++) {
        bigrams.push(s.slice(i, i + 2));
    }
    return bigrams;
}

function calculateDiceSimilarity(str1, str2) {
    if (!str1 || !str2) return 0;
    const s1 = str1.toLowerCase().trim();
    const s2 = str2.toLowerCase().trim();
    
    // O(1) EARLY EXIT: Don't do heavy bigram math if it's an exact match!
    if (s1 === s2) return 1.0;
    if (s1.length < 2 || s2.length < 2) return 0;

    const bigrams1 = getBigrams(s1);
    const bigrams2 = getBigrams(s2);
    
    let intersection = 0;
    const copy2 = [...bigrams2];

    for (let i = 0; i < bigrams1.length; i++) {
        const idx = copy2.indexOf(bigrams1[i]);
        if (idx !== -1) {
            intersection++;
            copy2.splice(idx, 1); 
        }
    }

    return (2.0 * intersection) / (bigrams1.length + bigrams2.length);
}

/**
 * 4. Fuzzy Entity Matcher
 */
function findBestStudentMatch(queryName, studentList, threshold = 0.55) {
    let bestMatch = null;
    let highestScore = -1;

    // SECURITY: CPU Safeguard. Prevent event loop blocking on massive arrays.
    // The controller should use .limit(1000) on the DB query before passing it here.
    const safeList = studentList.slice(0, 1000); 

    for (const student of safeList) {
        if (!student.name) continue;
        
        const fullScore = calculateDiceSimilarity(queryName, student.name);
        
        // EARLY EXIT: If we find a 100% match, stop freezing the CPU and return immediately.
        if (fullScore === 1.0) {
            return { student, confidence: 1.0 };
        }

        const firstName = student.name.split(' ')[0];
        const firstScore = calculateDiceSimilarity(queryName, firstName) * 0.9; 
        
        const score = Math.max(fullScore, firstScore);

        if (score > highestScore && score >= threshold) {
            highestScore = score;
            bestMatch = student;
        }
    }

    return { student: bestMatch, confidence: Number(highestScore.toFixed(2)) };
}

/**
 * 5. Retrieve Top-K Self-Trained Examples
 */
function getTopFewShotExamples(userPrompt, historicalLogs, topK = 3) {
    const queryTokens = tokenize(userPrompt);
    if (!queryTokens.length || !historicalLogs.length) return [];

    // SECURITY: CPU Safeguard. Prevent event loop blocking on massive log histories.
    const safeLogs = historicalLogs.slice(0, 500);

    const scoredLogs = safeLogs.map(log => {
        const similarity = calculateJaccardSimilarity(queryTokens, log.tokens || tokenize(log.prompt));
        const weightedScore = similarity * (log.rewardScore || 1.0);
        return { log, score: weightedScore };
    });

    return scoredLogs
        .filter(item => item.score > 0.15) 
        .sort((a, b) => b.score - a.score)
        .slice(0, topK)
        .map(item => ({
            prompt: item.log.prompt,
            idealResponse: JSON.stringify({
                action: item.log.action,
                parameters: item.log.parameters
            })
        }));
}

module.exports = {
    tokenize,
    calculateJaccardSimilarity,
    calculateDiceSimilarity,
    findBestStudentMatch,
    getTopFewShotExamples
};