// workers/omniWorker.js
const { Worker } = require('bullmq');
const { redisConnection, bullmqConnection, publishAuditLog } = require('../services/queueService');
const axios = require('axios');
const nodemailer = require('nodemailer');
const ExcelJS = require('exceljs');

// Models
const Student = require('../models/student');
const Inquiry = require('../models/Inquiry');
const ChatSession = require('../models/ChatSession');
const Message = require('../models/Message');
const IntelDirectory = require('../models/IntelDirectory');
const Coupon = require('../models/Coupon');
const Batch = require('../models/Batch');

// Services
const { sendWhatsAppMessage } = require('../services/whatsappService');
const { sendInquiryEmail, sendRegistrationEmail } = require('../services/mailService');

// --- INTERNAL AI GENERATOR HELPER ---
async function generateAIResponse(prompt) {
    try {
        const response = await axios.post(
            'https://openrouter.ai/api/v1/chat/completions',
            {
                model: "openrouter/free",
                messages: [
                    { 
                        role: "system", 
                        content: "You are the automated Social Media Manager for Expert Computer Academy. Keep responses concise, highly professional, encouraging, and free of emojis unless requested. Output raw text only, no markdown." 
                    },
                    { role: "user", content: prompt }
                ],
                temperature: 0.3
            },
            { headers: { "Authorization": `Bearer ${process.env.OPENROUTER_API_KEY}` } }
        );
        return response.data.choices?.[0]?.message?.content || "";
    } catch (error) {
        console.error("AI Generation Error:", error?.response?.data || error.message);
        return null;
    }
}

// --- ALGORITHMIC FINANCIAL FORECASTING HELPER (OLS Linear Regression) ---
function computeRevenueForecast(monthlyHistoryMap) {
    const sortedMonths = Object.entries(monthlyHistoryMap).sort(([a], [b]) => a.localeCompare(b));
    const n = sortedMonths.length;

    if (n === 0) {
        return { predictedRevenue: 0, predictedEnrollments: 0, momGrowth: 0, trendDirection: 'FLAT' };
    }
    if (n === 1) {
        return { 
            predictedRevenue: sortedMonths[0][1].revenue, 
            predictedEnrollments: sortedMonths[0][1].enrollments, 
            momGrowth: 100, 
            trendDirection: 'UP 📈' 
        };
    }

    const prevRev = sortedMonths[n - 2][1].revenue || 1;
    const currRev = sortedMonths[n - 1][1].revenue || 0;
    const momGrowth = Number((((currRev - prevRev) / prevRev) * 100).toFixed(1));

    let sumX = 0, sumYRev = 0, sumYEnr = 0, sumXYRev = 0, sumXYEnr = 0, sumXX = 0;
    for (let i = 0; i < n; i++) {
        const x = i + 1;
        const yRev = sortedMonths[i][1].revenue;
        const yEnr = sortedMonths[i][1].enrollments;

        sumX += x;
        sumYRev += yRev;
        sumYEnr += yEnr;
        sumXYRev += x * yRev;
        sumXYEnr += x * yEnr;
        sumXX += x * x;
    }

    const denominator = (n * sumXX - sumX * sumX) || 1;
    const slopeRev = (n * sumXYRev - sumX * sumYRev) / denominator;
    const interceptRev = (sumYRev - slopeRev * sumX) / n;

    const slopeEnr = (n * sumXYEnr - sumX * sumYEnr) / denominator;
    const interceptEnr = (sumYEnr - slopeEnr * sumX) / n;

    const nextX = n + 1;
    const predictedRevenue = Math.max(0, Math.round(slopeRev * nextX + interceptRev));
    const predictedEnrollments = Math.max(0, Math.round(slopeEnr * nextX + interceptEnr));
    const trendDirection = slopeRev > 0 ? 'GROWTH 📈' : slopeRev < 0 ? 'DECLINE 📉' : 'STABLE ➖';

    return { predictedRevenue, predictedEnrollments, momGrowth, trendDirection };
}

// --- MAIN WORKER INITIALIZER ---
exports.startOmniWorker = () => {
    const worker = new Worker('omni-events', async (job) => {
        const payload = job.data;

        // 1. META COMMENTS (INSTAGRAM & FACEBOOK)
        if (job.name === 'meta-comment') {
            const isInstagram = payload.object === 'instagram';
            const entry = payload.entry?.[0];
            const changes = entry?.changes?.[0]?.value;
            
            if (!changes || changes.item !== 'comment' || changes.verb !== 'add') return;

            const commentId = changes.id;
            const commentText = changes.text;
            const senderId = changes.from?.id;

            if (senderId === process.env.META_PAGE_ID || senderId === process.env.IG_ACCOUNT_ID) return;

            const publicReply = await generateAIResponse(`A user just commented "${commentText}" on our post. Generate a friendly, 1-sentence public reply acknowledging them and telling them to check their DMs.`);
            const privateDM = await generateAIResponse(`A user commented "${commentText}". Generate a short private direct message introducing Expert Computer Academy, offering to answer questions, and asking for their WhatsApp number for a syllabus link.`);

            if (!publicReply || !privateDM) return;
            const headers = { Authorization: `Bearer ${process.env.FB_PAGE_ACCESS_TOKEN}` };

            if (isInstagram) {
                await axios.post(`https://graph.facebook.com/v19.0/${commentId}/replies`, { message: publicReply }, { headers });
                await axios.post(`https://graph.facebook.com/v19.0/${process.env.IG_ACCOUNT_ID}/messages`, { recipient: { comment_id: commentId }, message: { text: privateDM } }, { headers });
            } else {
                await axios.post(`https://graph.facebook.com/v19.0/${commentId}/comments`, { message: publicReply }, { headers });
                await axios.post(`https://graph.facebook.com/v19.0/me/messages`, { recipient: { id: senderId }, messaging_type: "RESPONSE", message: { text: privateDM } }, { headers });
            }

            await publishAuditLog({ 
                action: `${isInstagram ? 'Instagram' : 'Facebook'} Auto-Reply Sent`, 
                performedBy: "OMNI-AGENT", 
                targetName: changes.from?.username || changes.from?.name || "Social User" 
            });
        }

        // 2. GOOGLE BUSINESS REVIEWS
        if (job.name === 'google-review') {
            const decodedData = Buffer.from(payload.message.data, 'base64').toString('utf-8');
            const event = JSON.parse(decodedData);
            if (!event.review || event.review.comment === undefined) return;

            const aiPrompt = `A student left a ${event.review.starRating} star review saying: "${event.review.comment}". Generate a polite, professional reply from the Director of Expert Computer Academy thanking them. If the review is negative, apologize and ask them to contact the front desk.`;
            const generatedReply = await generateAIResponse(aiPrompt);

            if (generatedReply) {
                await axios.put(
                    `https://mybusiness.googleapis.com/v4/${event.reviewName}/reply`, 
                    { comment: generatedReply }, 
                    { headers: { Authorization: `Bearer ${process.env.GOOGLE_ACCESS_TOKEN}` } }
                );
                await publishAuditLog({ 
                    action: "Google Review Replied", 
                    performedBy: "OMNI-AGENT", 
                    targetName: event.review.reviewer?.displayName || "Reviewer" 
                });
            }
        }

        // 3. JUSTDIAL LIVE LEADS
        if (job.name === 'justdial-lead') {
            const { name, mobile, email, category } = payload;
            if (!mobile) return;

            let formattedPhone = mobile.replace(/[^0-9+]/g, '');
            if (formattedPhone.length === 10) formattedPhone = `+91${formattedPhone}`;

            await Student.create({
                name: name || "Justdial Lead",
                phone: formattedPhone,
                email: email || "",
                leadStatus: "New",
                isAiControlled: true, 
                source: "Justdial"
            });

            const introMessage = `Hi ${name || 'there'}! 👋 This is the AI Admissions Desk at Expert Computer Academy. We received your inquiry via Justdial regarding ${category || 'our computer courses'}. How can we assist you today? We can provide batch timings, syllabus PDFs, or fee structures!`;
            
            await sendWhatsAppMessage(formattedPhone, introMessage);
            await publishAuditLog({ 
                action: "Justdial Lead Captured", 
                performedBy: "OMNI-AGENT", 
                targetName: name || formattedPhone 
            });
        }

        // 4. WEBSITE AI CHATBOT LEAD CAPTURE & EMAIL
        if (job.name === 'assistant-lead-capture') {
            const { sessionId, leadData, leadScore, leadTier, sessionSnapshot } = payload;

            let phone = "Not Provided";
            let email = "Not Provided";
            
            if (leadData.contact.includes("@")) {
                email = leadData.contact.toLowerCase().trim();
            } else {
                phone = leadData.contact.replace(/\D/g, '').slice(-10);
            }

            const duplicateQuery = [];
            if (phone !== "Not Provided") duplicateQuery.push({ phone });
            if (email !== "Not Provided") duplicateQuery.push({ email });

            const existingInquiry = duplicateQuery.length > 0 
                ? await Inquiry.findOne({ $or: duplicateQuery }) 
                : null;

            if (!existingInquiry) {
                const newInquiry = await Inquiry.create({
                    name: leadData.name,
                    email,
                    phone,
                    course: leadData.course || "General Inquiry",
                    message: `[AI Lead Score: ${leadScore}/100 - ${leadTier}] Captured via Website AI Assistant.`,
                    source: "AI Chatbot"
                });

                console.log(`🔥 [Omni Worker] NEW AI LEAD SAVED: ${leadData.name} (Score: ${leadScore})`);

                try {
                    await sendInquiryEmail(newInquiry);
                } catch (mailErr) {
                    console.warn("Mail failed for AI Lead, but lead saved securely.");
                }

                await publishAuditLog({
                    action: `AI Lead Captured (${leadTier})`,
                    performedBy: "WEBSITE-BOT",
                    targetName: leadData.name,
                    details: `Course: ${leadData.course || 'General'} | Score: ${leadScore}/100`
                });
            }

            if (sessionSnapshot) {
                await ChatSession.findOneAndUpdate(
                    { sessionId },
                    { $set: sessionSnapshot },
                    { upsert: true }
                );
            }
        }

        // 5. MANUAL WHATSAPP DISPATCH
        if (job.name === 'send-whatsapp') {
            const { phone, message, sender } = payload;
            await sendWhatsAppMessage(phone, message);
            await Message.create({ phoneNumber: phone, sender: sender || 'agent', text: message });
        }

        // 6. FOUNDER MONTHLY INTELLIGENCE REPORT EMAIL
        if (job.name === 'founder-email-report') {
            const { targetMonth, totalRevenue = 0, topCourses = [], totalStudents = 0, pendingQueue = 0 } = payload;

            const transporter = nodemailer.createTransport({
                service: 'gmail', 
                auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS }
            });

            const coursesHtml = topCourses
                .map((c, i) => `<li><strong>${i + 1}. ${c.courseName}</strong> - Enrolls: ${c.enrollments} | Revenue: ₹${Number(c.revenue || 0).toLocaleString()}</li>`)
                .join('');

            const mailOptions = {
                from: process.env.EMAIL_USER,
                to: process.env.FOUNDER_EMAILS, 
                subject: `📊 Expert Academy Monthly Intelligence Report: ${targetMonth}`,
                html: `
                    <div style="font-family: Arial, sans-serif; color: #1A5F7A; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden;">
                        <div style="background-color: #F37021; padding: 20px; text-align: center;">
                            <h2 style="color: white; margin: 0; font-style: italic;">EXPERT ACADEMY</h2>
                            <p style="color: rgba(255,255,255,0.8); margin: 5px 0 0; text-transform: uppercase; font-size: 12px; letter-spacing: 2px;">Automated Market Intelligence</p>
                        </div>
                        <div style="padding: 30px;">
                            <h3 style="border-bottom: 2px solid #f1f5f9; padding-bottom: 10px; margin-top: 0;">Period: ${targetMonth}</h3>
                            <div style="display: flex; gap: 20px; margin-bottom: 30px;">
                                <div style="background-color: #f8fafc; padding: 15px; border-radius: 8px; flex: 1;">
                                    <p style="font-size: 10px; text-transform: uppercase; color: #64748b; margin: 0;">Monthly Revenue</p>
                                    <p style="font-size: 24px; font-weight: bold; margin: 5px 0 0;">₹${Number(totalRevenue).toLocaleString()}</p>
                                </div>
                                <div style="background-color: #f8fafc; padding: 15px; border-radius: 8px; flex: 1;">
                                    <p style="font-size: 10px; text-transform: uppercase; color: #64748b; margin: 0;">Total Students</p>
                                    <p style="font-size: 24px; font-weight: bold; margin: 5px 0 0;">${totalStudents}</p>
                                </div>
                            </div>
                            <h4 style="color: #F37021; text-transform: uppercase;">Top Performing Programs</h4>
                            <ul style="line-height: 1.8; color: #334155; background: #f8fafc; padding: 20px 40px; border-radius: 8px;">
                                ${coursesHtml || "<li>No course data generated for this period.</li>"}
                            </ul>
                            <p style="font-size: 12px; color: #94a3b8; margin-top: 30px;">
                                Pending verification queues: <strong>${pendingQueue}</strong>.<br/>
                                Report generated automatically by the Admin Dashboard.
                            </p>
                        </div>
                    </div>
                `
            };

            await transporter.sendMail(mailOptions);
            console.log(`📊 [Omni Worker] Dispatched Founder Report for ${targetMonth}`);
        }

        // 7. OSINT INTEL DIRECTORY PERSISTENCE
        if (job.name === 'intel-log') {
            await IntelDirectory.create(payload);
        }

        // 8. OTP EMAIL DISPATCH (HIGH PRIORITY)
        if (job.name === 'send-otp-email') {
            const { email, otp, type } = payload;

            const transporter = nodemailer.createTransport({
                host: 'smtp.gmail.com',
                port: 465,
                secure: true,
                auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS }
            });

            const isReset = type === 'PASSWORD_RESET';
            const subject = isReset ? "Password Reset OTP - Expert Academy" : "Verification Token - Expert Academy";
            const heading = isReset ? "Expert Academy Password Reset" : "Security Verification";

            await transporter.sendMail({
                from: `"Expert Academy" <${process.env.EMAIL_USER}>`,
                to: email,
                subject,
                html: `<div style="font-family: Arial, sans-serif; padding: 20px; border: 1px solid #eee; border-radius: 10px;">
                        <h2 style="color: #1A5F7A;">${heading}</h2>
                        <p>Your OTP is: <b style="color: #F37021; font-size: 24px; letter-spacing: 2px;">${otp}</b></p>
                        <p style="font-size: 12px; color: gray;">This code is valid for 5 minutes. Do not share it with anyone.</p>
                       </div>`
            });

            console.log(`🔐 [Omni Worker] Dispatched ${type} OTP to ${email}`);
        }

        // 9. AUTOMATED MONTHLY DUAL EXCEL & FORECAST CRON
        if (job.name === 'monthly-master-cron') {
            const { targetMonthKey } = payload;
            console.log(`📊 [Omni Worker] Generating Dual Excel Reports & AI Forecast for ${targetMonthKey}...`);

            const [students, enquiries, coupons, batches] = await Promise.all([
                Student.find({}).lean(),
                Inquiry.find({}).lean(),
                Coupon.find({}).lean(),
                Batch.find({ $or: [{ active: true }, { isActive: true }] }).lean()
            ]);

            let totalRevenue = 0;
            let currentMonthRevenue = 0;
            let pendingQueue = 0;

            const statsAll = {};
            const statsCurrent = {};
            const monthlyHistory = {};

            const currentMonthStudents = [];
            const currentMonthEnquiries = [];

            students.forEach(student => {
                if (student.discountRequest?.status === 'PENDING') pendingQueue += 1;

                let enrolls = student.enrollments && student.enrollments.length > 0 ? student.enrollments : [];
                if (enrolls.length === 0 && student.course) {
                    enrolls.push({
                        course: student.course,
                        amountPaid: student.amountPaid || 0,
                        enrolledAt: student.createdAt || student.date
                    });
                }

                let studentHasCurrentMonthEnrollment = false;

                enrolls.forEach(en => {
                    const amt = Number(en.amountPaid) || Number(student.amountPaid) || 0;
                    totalRevenue += amt;

                    const enrollmentDate = new Date(en.enrolledAt || student.createdAt || student.date || Date.now());
                    if (!isNaN(enrollmentDate.getTime())) {
                        const enrollMonthKey = `${enrollmentDate.getFullYear()}-${String(enrollmentDate.getMonth() + 1).padStart(2, '0')}`;

                        if (!monthlyHistory[enrollMonthKey]) {
                            monthlyHistory[enrollMonthKey] = { revenue: 0, enrollments: 0 };
                        }
                        monthlyHistory[enrollMonthKey].revenue += amt;
                        monthlyHistory[enrollMonthKey].enrollments += 1;

                        if (enrollMonthKey === targetMonthKey) {
                            currentMonthRevenue += amt;
                            studentHasCurrentMonthEnrollment = true;

                            if (en.course) {
                                if (!statsCurrent[en.course]) statsCurrent[en.course] = { enrollments: 0, revenue: 0 };
                                statsCurrent[en.course].enrollments += 1;
                                statsCurrent[en.course].revenue += amt;
                            }
                        }
                    }

                    if (en.course) {
                        if (!statsAll[en.course]) statsAll[en.course] = { enrollments: 0, revenue: 0 };
                        statsAll[en.course].enrollments += 1;
                        statsAll[en.course].revenue += amt;
                    }
                });

                if (studentHasCurrentMonthEnrollment) currentMonthStudents.push(student);
            });

            enquiries.forEach(lead => {
                const leadDate = new Date(lead.createdAt || lead.date || Date.now());
                const leadMonthKey = `${leadDate.getFullYear()}-${String(leadDate.getMonth() + 1).padStart(2, '0')}`;
                if (leadMonthKey === targetMonthKey) currentMonthEnquiries.push(lead);
            });

            const forecast = computeRevenueForecast(monthlyHistory);

            const topCoursesCurrent = Object.entries(statsCurrent)
                .map(([courseName, data]) => ({ courseName, ...data }))
                .sort((a, b) => b.enrollments - a.enrollments)
                .slice(0, 4);

            const topCoursesAll = Object.entries(statsAll)
                .map(([courseName, data]) => ({ courseName, ...data }))
                .sort((a, b) => b.enrollments - a.enrollments)
                .slice(0, 4);

            const coursesCurrentHtml = topCoursesCurrent.map((c, i) => 
                `<li><strong>${i + 1}. ${c.courseName}</strong> - Enrolls: ${c.enrollments} | Revenue: ₹${c.revenue.toLocaleString()}</li>`
            ).join('');

            const coursesAllHtml = topCoursesAll.map((c, i) => 
                `<li><strong>${i + 1}. ${c.courseName}</strong> - Enrolls: ${c.enrollments} | Revenue: ₹${c.revenue.toLocaleString()}</li>`
            ).join('');

            const styleHeaderRow = (sheet) => {
                sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
                sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1A5F7A' } };
                sheet.getRow(1).alignment = { vertical: 'middle', horizontal: 'center' };
            };

            // WORKBOOK 1: CURRENT MONTH
            const wbCurrent = new ExcelJS.Workbook();
            const sheetCurrentReg = wbCurrent.addWorksheet('Current Month Registrations');
            sheetCurrentReg.columns = [
                { header: 'Profile Identity', key: 'name', width: 25 },
                { header: 'Phone Number', key: 'phone', width: 15 },
                { header: 'Enrolled Program(s)', key: 'course', width: 40 },
                { header: 'Collection (₹)', key: 'revenue', width: 18, style: { numFmt: '₹#,##0.00' } },
                { header: 'Portal Status', key: 'status', width: 15 },
                { header: 'Identity Document Status', key: 'docStatus', width: 20 },
                { header: 'Registration Date', key: 'date', width: 20 }
            ];
            styleHeaderRow(sheetCurrentReg);

            currentMonthStudents.forEach(student => {
                let coursesList = [];
                let studentMonthPaid = 0;
                const enrolls = student.enrollments && student.enrollments.length > 0 
                    ? student.enrollments : (student.course ? [{ course: student.course, amountPaid: student.amountPaid, enrolledAt: student.createdAt }] : []);

                enrolls.forEach(en => {
                    const enrollmentDate = new Date(en.enrolledAt || student.createdAt || Date.now());
                    const enrollMonthKey = `${enrollmentDate.getFullYear()}-${String(enrollmentDate.getMonth() + 1).padStart(2, '0')}`;
                    if (enrollMonthKey === targetMonthKey) {
                        if (en.course) coursesList.push(en.course);
                        studentMonthPaid += (Number(en.amountPaid) || Number(student.amountPaid) || 0);
                    }
                });

                sheetCurrentReg.addRow({
                    name: student.name || 'N/A',
                    phone: student.phone || 'N/A',
                    course: coursesList.join(', ') || 'General Enquiry',
                    revenue: studentMonthPaid,
                    status: student.isApproved ? 'ACTIVE' : 'INACTIVE',
                    docStatus: student.aadhaarNo || student.aadhar ? '[ID Redacted]' : 'Pending',
                    date: new Date(student.createdAt || student.date || Date.now()).toLocaleDateString()
                });
            });

            const bufferCurrent = await wbCurrent.xlsx.writeBuffer();

            // WORKBOOK 2: MASTER LEDGER
            const wbMaster = new ExcelJS.Workbook();
            const sheetRegistry = wbMaster.addWorksheet('All Registrations');
            sheetRegistry.columns = [
                { header: 'Profile Identity', key: 'name', width: 25 },
                { header: 'Phone Number', key: 'phone', width: 15 },
                { header: 'Enrolled Program(s)', key: 'course', width: 40 },
                { header: 'Total Revenue (₹)', key: 'revenue', width: 18, style: { numFmt: '₹#,##0.00' } },
                { header: 'Portal Status', key: 'status', width: 15 },
                { header: 'Identity Document Status', key: 'docStatus', width: 20 },
                { header: 'Registration Date', key: 'date', width: 20 }
            ];
            styleHeaderRow(sheetRegistry);

            students.forEach(student => {
                let coursesList = [];
                let studentTotalPaid = 0;
                const enrolls = student.enrollments && student.enrollments.length > 0 
                    ? student.enrollments : (student.course ? [{ course: student.course, amountPaid: student.amountPaid }] : []);

                enrolls.forEach(en => {
                    if (en.course) coursesList.push(en.course);
                    studentTotalPaid += (Number(en.amountPaid) || Number(student.amountPaid) || 0);
                });

                sheetRegistry.addRow({
                    name: student.name || 'N/A',
                    phone: student.phone || 'N/A',
                    course: coursesList.join(', ') || 'General Enquiry',
                    revenue: studentTotalPaid,
                    status: student.isApproved ? 'ACTIVE' : 'INACTIVE',
                    docStatus: student.aadhaarNo || student.aadhar ? '[ID Redacted]' : 'Pending',
                    date: new Date(student.createdAt || student.date || Date.now()).toLocaleDateString()
                });
            });

            const sheetTrends = wbMaster.addWorksheet('Monthly Trends & AI Forecast');
            sheetTrends.columns = [
                { header: 'Month-Year', key: 'month', width: 25 },
                { header: 'Total Enrollments', key: 'enrollments', width: 20 },
                { header: 'Gross Revenue (₹)', key: 'revenue', width: 25, style: { numFmt: '₹#,##0.00' } }
            ];
            styleHeaderRow(sheetTrends);

            Object.entries(monthlyHistory)
                .sort(([a], [b]) => a.localeCompare(b))
                .forEach(([monthStr, data]) => {
                    sheetTrends.addRow({ month: monthStr, enrollments: data.enrollments, revenue: data.revenue });
                });

            sheetTrends.addRow({
                month: 'NEXT MONTH (OLS FORECAST)',
                enrollments: forecast.predictedEnrollments,
                revenue: forecast.predictedRevenue
            });

            const sheetLeads = wbMaster.addWorksheet('Web Leads');
            sheetLeads.columns = [
                { header: 'Lead Identity', key: 'name', width: 25 },
                { header: 'Phone Number', key: 'phone', width: 15 },
                { header: 'Program Interest', key: 'course', width: 30 },
                { header: 'Lead Source', key: 'source', width: 20 },
                { header: 'Contact Status', key: 'status', width: 15 },
                { header: 'Enquiry Date', key: 'date', width: 20 }
            ];
            styleHeaderRow(sheetLeads);

            enquiries.forEach(lead => {
                sheetLeads.addRow({
                    name: lead.name || 'N/A',
                    phone: lead.phone || 'N/A',
                    course: lead.course || 'GENERAL',
                    source: lead.source || 'Website',
                    status: lead.isContacted || lead.enrolled ? 'CONTACTED' : 'PENDING',
                    date: new Date(lead.createdAt || lead.date || Date.now()).toLocaleDateString()
                });
            });

            const sheetCoupons = wbMaster.addWorksheet('Coupons');
            sheetCoupons.columns = [
                { header: 'Campaign Narrative', key: 'desc', width: 40 },
                { header: 'Activation Code', key: 'code', width: 20 },
                { header: 'Target Scope', key: 'scope', width: 20 },
                { header: 'Benefit Value', key: 'benefit', width: 15 },
                { header: 'Usage Metrics', key: 'usage', width: 15 },
                { header: 'System Status', key: 'status', width: 15 },
                { header: 'Expiry Date', key: 'expiry', width: 20 }
            ];
            styleHeaderRow(sheetCoupons);

            coupons.forEach(coupon => {
                sheetCoupons.addRow({
                    desc: coupon.description || 'N/A',
                    code: coupon.code,
                    scope: coupon.courseCode,
                    benefit: coupon.discountType === 'FLAT' ? `₹${coupon.discountValue}` : `${coupon.discountValue}%`,
                    usage: `${coupon.usedCount || 0} / ${coupon.maxUsage}`,
                    status: coupon.isActive ? 'ACTIVE' : 'EXPIRED',
                    expiry: new Date(coupon.validTo).toLocaleDateString()
                });
            });

            const sheetBatches = wbMaster.addWorksheet('Active Batches');
            sheetBatches.columns = [
                { header: 'Batch Code', key: 'code', width: 20 },
                { header: 'Assigned Program', key: 'course', width: 40 },
                { header: 'Instructor', key: 'instructor', width: 25 },
                { header: 'Broadcast Schedule', key: 'schedule', width: 20 }
            ];
            styleHeaderRow(sheetBatches);

            batches.forEach(batch => {
                sheetBatches.addRow({
                    code: batch.batchCode,
                    course: batch.courseName || batch.courseId?.replace(/-/g, ' ') || 'N/A',
                    instructor: batch.instructor || 'Instructor TBD',
                    schedule: batch.startTime || 'TBD'
                });
            });

            const bufferMaster = await wbMaster.xlsx.writeBuffer();

            const transporter = nodemailer.createTransport({
                service: 'gmail',
                auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS }
            });

            await transporter.sendMail({
                from: process.env.EMAIL_USER,
                to: process.env.FOUNDER_EMAILS,
                subject: `📈 Expert Academy Current Month Report: ${targetMonthKey} (MoM: ${forecast.momGrowth >= 0 ? '+' : ''}${forecast.momGrowth}%)`,
                html: `
                    <div style="font-family: Arial, sans-serif; color: #1A5F7A; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden;">
                        <div style="background-color: #F37021; padding: 20px; text-align: center;">
                            <h2 style="color: white; margin: 0; font-style: italic;">EXPERT ACADEMY</h2>
                            <p style="color: rgba(255,255,255,0.8); margin: 5px 0 0; text-transform: uppercase; font-size: 12px; letter-spacing: 2px;">Current Month Performance & AI Forecast</p>
                        </div>
                        <div style="padding: 30px;">
                            <h3 style="border-bottom: 2px solid #f1f5f9; padding-bottom: 10px; margin-top: 0;">Period: ${targetMonthKey}</h3>
                            <div style="display: flex; gap: 20px; margin-bottom: 20px; margin-top: 20px;">
                                <div style="background-color: #f8fafc; padding: 15px; border-radius: 8px; flex: 1;">
                                    <p style="font-size: 10px; text-transform: uppercase; color: #64748b; margin: 0;">Current Month Collection</p>
                                    <p style="font-size: 24px; font-weight: bold; margin: 5px 0 0; color: #F37021;">₹${currentMonthRevenue.toLocaleString()}</p>
                                </div>
                                <div style="background-color: #f8fafc; padding: 15px; border-radius: 8px; flex: 1;">
                                    <p style="font-size: 10px; text-transform: uppercase; color: #64748b; margin: 0;">Next Month AI Forecast (${forecast.trendDirection})</p>
                                    <p style="font-size: 24px; font-weight: bold; margin: 5px 0 0; color: #1A5F7A;">₹${forecast.predictedRevenue.toLocaleString()}</p>
                                </div>
                            </div>
                            <h4 style="color: #F37021; text-transform: uppercase;">Top Performing Programs This Month</h4>
                            <ul style="line-height: 1.8; color: #334155; background: #f8fafc; padding: 20px 40px; border-radius: 8px;">
                                ${coursesCurrentHtml || "<li>No course data recorded for this month.</li>"}
                            </ul>
                            <p style="font-size: 12px; color: #94a3b8; margin-top: 30px;">
                                New Leads Captured This Month: <strong>${currentMonthEnquiries.length}</strong> | Predicted Next Month Enrolls: <strong>${forecast.predictedEnrollments}</strong>
                            </p>
                        </div>
                    </div>
                `,
                attachments: [{
                    filename: `ExpertAcademy_CurrentMonth_${targetMonthKey}.xlsx`,
                    content: bufferCurrent,
                    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                }]
            });

            await transporter.sendMail({
                from: process.env.EMAIL_USER,
                to: process.env.FOUNDER_EMAILS,
                subject: `📊 Expert Academy Master Data Ledger (All-Time): ${targetMonthKey}`,
                html: `
                    <div style="font-family: Arial, sans-serif; color: #1A5F7A; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden;">
                        <div style="background-color: #1A5F7A; padding: 20px; text-align: center;">
                            <h2 style="color: white; margin: 0; font-style: italic;">EXPERT ACADEMY</h2>
                            <p style="color: rgba(255,255,255,0.8); margin: 5px 0 0; text-transform: uppercase; font-size: 12px; letter-spacing: 2px;">Master Ledger & All-Time Intelligence</p>
                        </div>
                        <div style="padding: 30px;">
                            <h3 style="border-bottom: 2px solid #f1f5f9; padding-bottom: 10px; margin-top: 0;">Cumulative Data as of ${targetMonthKey}</h3>
                            <div style="display: flex; gap: 20px; margin-bottom: 30px; margin-top: 20px;">
                                <div style="background-color: #f8fafc; padding: 15px; border-radius: 8px; flex: 1;">
                                    <p style="font-size: 10px; text-transform: uppercase; color: #64748b; margin: 0;">Gross Collection (All-Time)</p>
                                    <p style="font-size: 24px; font-weight: bold; margin: 5px 0 0;">₹${totalRevenue.toLocaleString()}</p>
                                </div>
                                <div style="background-color: #f8fafc; padding: 15px; border-radius: 8px; flex: 1;">
                                    <p style="font-size: 10px; text-transform: uppercase; color: #64748b; margin: 0;">Total Registered Students</p>
                                    <p style="font-size: 24px; font-weight: bold; margin: 5px 0 0;">${students.length}</p>
                                </div>
                            </div>
                            <h4 style="color: #F37021; text-transform: uppercase;">Top Programs (All-Time Volume)</h4>
                            <ul style="line-height: 1.8; color: #334155; background: #f8fafc; padding: 20px 40px; border-radius: 8px;">
                                ${coursesAllHtml || "<li>No course data generated.</li>"}
                            </ul>
                            <p style="font-size: 12px; color: #94a3b8; margin-top: 30px;">
                                Pending verification queues: <strong>${pendingQueue}</strong> | Total All-Time Leads: <strong>${enquiries.length}</strong>
                            </p>
                        </div>
                    </div>
                `,
                attachments: [{
                    filename: `ExpertAcademy_MasterLedger_AllTime_${targetMonthKey}.xlsx`,
                    content: bufferMaster,
                    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                }]
            });

            console.log(`✅ [Omni Worker] Both Monthly Excel Reports Dispatched for ${targetMonthKey}`);
        }

        // 10. FACEBOOK LEAD CAPTURE WORKER
        if (job.name === 'facebook-lead-capture') {
            const { leadId } = payload;
            try {
                const response = await axios.get(
                    `https://graph.facebook.com/v19.0/${leadId}?access_token=${process.env.FB_PAGE_ACCESS_TOKEN}`
                );

                const { field_data } = response.data;
                const leadInfo = {};
                
                field_data.forEach(item => {
                    if (item.name === 'full_name') leadInfo.name = item.values[0];
                    if (item.name === 'email') leadInfo.email = item.values[0];
                    if (item.name === 'phone_number') leadInfo.phone = item.values[0];
                });

                const existingLead = await Inquiry.findOne({ leadId });
                if (!existingLead) {
                    const newInquiry = await Inquiry.create({
                        name: leadInfo.name || "Meta Prospect",
                        email: leadInfo.email || "Not Provided",
                        phone: leadInfo.phone,
                        course: "Interested via Meta Ads",
                        source: 'Facebook',
                        leadId: leadId
                    });

                    try {
                        await sendInquiryEmail(newInquiry);
                    } catch (mailErr) {
                        console.warn("Mail failed for Facebook Lead, but inquiry saved securely.");
                    }

                    await publishAuditLog({
                        action: "Facebook Lead Captured",
                        performedBy: "META-WEBHOOK",
                        targetName: newInquiry.name,
                        details: `Phone: ${newInquiry.phone || 'N/A'}`
                    });

                    console.log(`🔥 [Omni Worker] Facebook Lead Saved: ${newInquiry.name}`);
                }
            } catch (error) {
                console.error("Meta API Background Worker Error:", error?.response?.data || error.message);
                throw error;
            }
        }

        // 11. REGISTRATION EMAIL WORKER
        if (job.name === 'send-registration-email') {
            try {
                await sendRegistrationEmail(payload);
                console.log(`✉️ [Omni Worker] Registration email dispatched to: ${payload.email}`);
            } catch (mailErr) {
                console.error("Background Registration Mail Error:", mailErr.message);
                throw mailErr;
            }
        }

        // 12. WHATSAPP INCOMING MESSAGE & AI WORKER
        if (job.name === 'whatsapp-incoming-message') {
            const { studentPhone, messageText } = payload;
            try {
                let student = await Student.findOne({ phone: studentPhone });
                
                if (!student) {
                    student = await Student.create({ 
                        name: "New WhatsApp Lead",
                        phone: studentPhone, 
                        email: `${studentPhone}@whatsapp.temp`,
                        isAiControlled: true,
                        leadStatus: 'Cold Lead',
                        leadSource: 'WhatsApp'
                    });
                } else if (student.leadSource !== 'WhatsApp') {
                    await Student.updateOne(
                        { _id: student._id }, 
                        { leadSource: 'WhatsApp' }
                    );
                }

                if (student.name === "New WhatsApp Lead" || student.name.startsWith("WhatsApp Lead")) {
                    const nameMatch = messageText.match(/(?:my name is|i am|this is|i'm|myself)\s+([a-zA-Z\s]{2,30})/i);
                    if (nameMatch && nameMatch[1]) {
                        student.name = nameMatch[1].trim();
                        await student.save();
                    }
                }

                const newMessage = await Message.create({ 
                    phoneNumber: studentPhone,
                    sender: 'student', 
                    text: messageText,
                    timestamp: new Date()
                });

                const Pusher = require('pusher');
                const pusher = new Pusher({
                    appId: process.env.PUSHER_APP_ID,
                    key: process.env.PUSHER_KEY,
                    secret: process.env.PUSHER_SECRET,
                    cluster: process.env.PUSHER_CLUSTER,
                    useTLS: true
                });

                pusher.trigger("eca-chat-channel", "live_whatsapp_message", newMessage);

                const currentHour = new Date().getHours();
                const isBusinessHours = currentHour >= 9 && currentHour < 18; 

                if (!isBusinessHours && student.isAiControlled) {
                    const { processAiResponse } = require('../services/aiService');
                    await processAiResponse(studentPhone, messageText);
                }
                console.log(`✅ [Omni Worker] Processed incoming WhatsApp message from ${studentPhone}`);
            } catch (error) {
                console.error("WhatsApp Incoming Message Worker Error:", error.message);
                throw error;
            }
        }

    }, {
        connection: bullmqConnection || redisConnection,
        stalledInterval: 300000, // Reduces Upstash idle command usage
        drainDelay: 30
    });

    worker.on('error', (err) => {
        if (err.code === 'ECONNRESET' || err.code === 'ENOTFOUND') {
            console.warn(`⚠️ [Omni Worker] Transient Redis blip (${err.code}) — reconnecting...`);
            return;
        }
        console.error('[Omni Worker] Connection Error:', err.message);
    });

    worker.on('failed', (job, err) => console.error(`[Omni Worker] Job ${job?.name} failed:`, err.message));
    console.log('✅ Omni-Channel AI Worker Listening...');
};