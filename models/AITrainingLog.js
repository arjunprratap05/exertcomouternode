const mongoose = require('mongoose');

const aiTrainingLogSchema = new mongoose.Schema({
    prompt: { type: String, required: true },
    tokens: [{ type: String }], // Pre-computed tokens for fast Jaccard matching
    action: { type: String, required: true },
    parameters: { type: Object, required: true },
    role: { type: String, default: 'ADMIN' },
    rewardScore: { type: Number, default: 1.0 }, // +1.0 for execution success, -1.0 for failure/correction
    isVerifiedGold: { type: Boolean, default: true },
    timestamp: { type: Date, default: Date.now }
});

module.exports = mongoose.model('AITrainingLog', aiTrainingLogSchema);