// services/whatsappService.js
const axios = require('axios');

exports.sendWhatsAppMessage = async (toPhoneNumber, messageBody) => {
    try {
        const url = `https://graph.facebook.com/v21.0/${process.env.META_PHONE_NUMBER_ID}/messages`;
        
        await axios.post(url, {
            messaging_product: 'whatsapp',
            to: String(toPhoneNumber).replace(/\D/g, ''), // Ensure clean numeric string
            type: 'text',
            text: { body: String(messageBody) }
        }, {
            headers: { 
                'Authorization': `Bearer ${process.env.META_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            // SECURITY FIX: 10-second strict timeout prevents worker freezing
            timeout: 10000 
        });
        
    } catch (error) {
        const errorMessage = error.response?.data || error.message;
        console.error('WhatsApp API Error:', errorMessage);
        
        // SECURITY FIX: Throw the error so BullMQ knows the job failed and triggers a retry
        throw new Error(`Failed to dispatch WhatsApp message to ${toPhoneNumber}`);
    }
};