const nodemailer = require("nodemailer");
const config = require("../config");

let transporter = null;

if (config.smtp.host && config.smtp.user && config.smtp.pass) {
  transporter = nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure, // true for port 465, false for 587/25
    auth: {
      user: config.smtp.user,
      pass: config.smtp.pass,
    },
  });
} else {
  console.warn("SMTP not configured (SMTP_HOST/SMTP_USER/SMTP_PASS missing). Emails will not be sent.");
}

const EmailService = {
  async sendEmail({ to, subject, html, replyTo, attachments }) {
    if (!transporter) {
      console.error("Email not sent: SMTP is not configured in environment variables.");
      return { success: false, error: "SMTP not configured" };
    }

    const from = config.smtp.fromName
      ? `"${config.smtp.fromName}" <${config.smtp.fromEmail || config.smtp.user}>`
      : config.smtp.fromEmail || config.smtp.user;

    const msg = {
      to,
      from,
      replyTo: replyTo || config.smtp.replyTo || undefined,
      subject,
      html,
    };

    if (attachments && Array.isArray(attachments) && attachments.length > 0) {
      // Accepts both SendGrid-style {content: base64, type, filename}
      // and nodemailer-style attachment objects.
      msg.attachments = attachments.map((a) => ({
        filename: a.filename,
        content: a.content,
        encoding: a.encoding || (typeof a.content === "string" ? "base64" : undefined),
        contentType: a.contentType || a.type,
      }));
    }

    try {
      await transporter.sendMail(msg);
      console.log(`Email sent successfully to ${to} | Subject: "${subject}"`);
      return { success: true };
    } catch (err) {
      console.error(`Failed to send email to ${to}:`, err.message);
      return { success: false, error: err.message };
    }
  },
};

module.exports = EmailService;
