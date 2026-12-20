const mongoose = require('mongoose');

const auditLogSchema = new mongoose.Schema({
    action: { type: String, required: true }, 
    performedBy: { type: String, required: true }, 
    targetName: { type: String, required: true },
    details: { type: String },
    timestamp: { type: Date, default: Date.now }
});

auditLogSchema.index({ timestamp: -1 });

module.exports = mongoose.model('AuditLog', auditLogSchema, 'auditlogs');