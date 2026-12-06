
const nodemailer = require('nodemailer');

const sendEmail = async ({ to, subject, html, text }) => {
  // Brevo is the ONLY email provider.
  const {
    BREVO_SMTP_USER,
    BREVO_SMTP_KEY,
    BREVO_FROM_EMAIL,
    NODE_ENV,
  } = process.env;

  // Check required configuration before attempting to send.
  const missingVariables = [];

  if (!BREVO_SMTP_USER) missingVariables.push('BREVO_SMTP_USER');
  if (!BREVO_SMTP_KEY) missingVariables.push('BREVO_SMTP_KEY');
  if (!BREVO_FROM_EMAIL) missingVariables.push('BREVO_FROM_EMAIL');

  if (missingVariables.length > 0) {
    console.error(
      `Email configuration missing: ${missingVariables.join(', ')}`
    );

    return {
      success: false,
      error: 'Email service is not configured. Please try again later.',
    };
  }

  // Validate required email fields.
  if (
    typeof to !== 'string' ||
    !to.trim() ||
    typeof subject !== 'string' ||
    !subject.trim() ||
    (!html && !text)
  ) {
    console.error('Email sending failed: recipient, subject or body is missing.');

    return {
      success: false,
      error: 'Invalid email details.',
    };
  }

  let transporter;

  try {
    transporter = nodemailer.createTransport({
      host: 'smtp-relay.brevo.com',
      port: 587,
      secure: false,
      auth: {
        user: BREVO_SMTP_USER,
        pass: BREVO_SMTP_KEY,
      },
      connectionTimeout: 20000,
      greetingTimeout: 20000,
      socketTimeout: 30000,
    });

    console.log(`Attempting to send email through Brevo to: ${to}`);

    const info = await transporter.sendMail({
      from: {
        name: 'Agency Bridge',
        address: BREVO_FROM_EMAIL,
      },
      to: to.trim(),
      subject,
      ...(html ? { html } : {}),
      ...(text ? { text } : {}),
    });

    console.log(`Brevo accepted email. Message ID: ${info.messageId}`);

    return {
      success: true,
      messageId: info.messageId,
    };
  } catch (error) {
    // Log the technical error for debugging, but never log credentials.
    console.error('Brevo email sending failed:', {
      code: error.code || 'UNKNOWN',
      responseCode: error.responseCode || null,
      command: error.command || null,
      message: error.message,
    });

    return {
      success: false,
      error:
        NODE_ENV === 'development'
          ? error.message
          : 'Email could not be sent. Please try again later.',
    };
  } finally {
    if (transporter) {
      transporter.close();
    }
  }
};

module.exports = sendEmail;
