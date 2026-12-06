
const express = require('express');
const router = express.Router();
const User = require('../models/User');
const { protect } = require('../middleware/auth');
const sendEmail = require('../utils/sendEmail');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');

// ============================================
// HELPERS
// ============================================

const generateToken = (id) => {
  if (!process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET is not configured');
  }

  return jwt.sign(
    { id },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRE || '90d' }
  );
};

const generateOTP = () => {
  return crypto.randomInt(100000, 1000000).toString();
};

const normalizeEmail = (email) => {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
};

const validEmail = (email) => {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
};

const validPassword = (password) => {
  return typeof password === 'string' && password.length >= 6;
};

const sendOTPEmail = async ({ to, subject, heading, message, otp, fullName }) => {
  const safeName = String(fullName || 'there')
    .replace(/[&<>"']/g, (char) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[char]));

  const result = await sendEmail({
    to,
    subject,
    text: `${heading}\n\nHello ${fullName || 'there'},\n${message}\nYour code is ${otp}\nThis code expires in 10 minutes.`,
    html: `
      <div style="font-family:Arial,sans-serif;max-width:500px;margin:auto;color:#1d2e2a;">
        <h2>${heading}</h2>
        <p>Hello ${safeName},</p>
        <p>${message}</p>
        <div style="background:#f0f0f0;padding:18px;text-align:center;
          font-size:28px;letter-spacing:6px;font-weight:bold;">
          ${otp}
        </div>
        <p>This code expires in 10 minutes.</p>
        <p>Best regards,<br>Agency Bridge Team</p>
      </div>
    `,
  });

  if (!result?.success || result.devMode) {
    const error = new Error('Brevo could not send the email');
    error.code = 'EMAIL_SEND_FAILED';
    throw error;
  }

  return result;
};

const emailFailureResponse = (res) => {
  return res.status(502).json({
    success: false,
    message: 'Email could not be sent. Please try again later.',
  });
};

// ============================================
// ADMIN REGISTER — FIRST ADMIN SETUP
// ============================================

router.post('/admin-register', async (req, res) => {
  let createdUserId;

  try {
    const fullName =
      typeof req.body.fullName === 'string' ? req.body.fullName.trim() : '';
    const email = normalizeEmail(req.body.email);
    const { password } = req.body;

    if (!fullName || !validEmail(email) || !validPassword(password)) {
      return res.status(400).json({
        success: false,
        message: 'Enter a valid name, email and password of at least 6 characters.',
      });
    }

    // Prevent another first-admin registration after an admin is verified.
    const existingAdmin = await User.findOne({
      role: 'admin',
      isVerified: true,
    });

    if (existingAdmin) {
      return res.status(400).json({
        success: false,
        message: 'Admin already exists.',
      });
    }

    const existingUser = await User.findOne({ email });

    if (existingUser) {
      return res.status(409).json({
        success: false,
        message: 'An account with this email already exists.',
      });
    }

    const otp = generateOTP();

    const admin = await User.create({
      fullName,
      email,
      password,
      role: 'admin',
      isVerified: false,
      isActive: true,
      otp,
      otpExpires: new Date(Date.now() + 10 * 60 * 1000),
    });

    createdUserId = admin._id;

    try {
      await sendOTPEmail({
        to: email,
        subject: 'Admin Account Verification - Agency Bridge',
        heading: 'Verify Your Admin Account',
        message: 'Use this code to verify your admin account.',
        otp,
        fullName,
      });
    } catch (emailError) {
      console.error('Admin registration email failed:', {
        code: emailError.code || 'UNKNOWN',
        message: emailError.message,
      });

      // Remove the unverified account so the user can retry registration.
      await User.deleteOne({ _id: admin._id, isVerified: false });

      return emailFailureResponse(res);
    }

    return res.status(201).json({
      success: true,
      message: 'Verification code sent to your email.',
      userId: admin._id,
    });
  } catch (error) {
    console.error('Admin register error:', error.message);

    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        message: 'An account with this email already exists.',
      });
    }

    return res.status(500).json({
      success: false,
      message: 'Unable to register admin right now.',
    });
  }
});

// ============================================
// VERIFY OTP — ADMIN & CLIENT
// ============================================

router.post('/verify-otp', async (req, res) => {
  try {
    const { userId, otp } = req.body;

    if (
      typeof userId !== 'string' ||
      typeof otp !== 'string' ||
      !/^\d{6}$/.test(otp)
    ) {
      return res.status(400).json({
        success: false,
        message: 'A valid user ID and six-digit OTP are required.',
      });
    }

    const user = await User.findById(userId);

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found.',
      });
    }

    if (user.isVerified) {
      return res.status(400).json({
        success: false,
        message: 'Account is already verified.',
      });
    }

    if (
      !user.otp ||
      user.otp !== otp ||
      !user.otpExpires ||
      new Date(user.otpExpires).getTime() <= Date.now()
    ) {
      return res.status(400).json({
        success: false,
        message: 'Invalid or expired OTP. Request a new code.',
      });
    }

    user.isVerified = true;
    user.otp = undefined;
    user.otpExpires = undefined;
    await user.save();

    const token = generateToken(user._id);

    return res.status(200).json({
      success: true,
      message: 'Email verified successfully.',
      token,
      user: {
        id: user._id,
        fullName: user.fullName,
        email: user.email,
        role: user.role,
        isActive: user.isActive,
        avatar: user.avatar,
      },
    });
  } catch (error) {
    console.error('Verify OTP error:', error.message);

    return res.status(500).json({
      success: false,
      message: 'Unable to verify OTP right now.',
    });
  }
});

// ============================================
// RESEND OTP
// ============================================

router.post('/resend-otp', async (req, res) => {
  try {
    const { userId } = req.body;

    if (typeof userId !== 'string' || !userId.trim()) {
      return res.status(400).json({
        success: false,
        message: 'User ID is required.',
      });
    }

    const user = await User.findById(userId);

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found.',
      });
    }

    if (user.isVerified) {
      return res.status(400).json({
        success: false,
        message: 'Account is already verified.',
      });
    }

    const otp = generateOTP();

    user.otp = otp;
    user.otpExpires = new Date(Date.now() + 10 * 60 * 1000);
    await user.save();

    try {
      await sendOTPEmail({
        to: user.email,
        subject: 'New Verification Code - Agency Bridge',
        heading: 'Your New Verification Code',
        message: 'Use this new code to verify your account.',
        otp,
        fullName: user.fullName,
      });
    } catch (emailError) {
      console.error('Resend OTP email failed:', {
        code: emailError.code || 'UNKNOWN',
        message: emailError.message,
      });

      // Invalidate the code if delivery failed.
      user.otp = undefined;
      user.otpExpires = undefined;
      await user.save();

      return emailFailureResponse(res);
    }

    return res.status(200).json({
      success: true,
      message: 'New verification code sent to your email.',
    });
  } catch (error) {
    console.error('Resend OTP error:', error.message);

    return res.status(500).json({
      success: false,
      message: 'Unable to resend OTP right now.',
    });
  }
});

// ============================================
// LOGIN — ADMIN & CLIENT
// ============================================

router.post('/login', async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);
    const { password } = req.body;

    if (!validEmail(email) || typeof password !== 'string' || !password) {
      return res.status(400).json({
        success: false,
        message: 'Valid email and password are required.',
      });
    }

    const user = await User.findOne({ email }).select('+password');

    if (!user || !(await user.comparePassword(password))) {
      return res.status(401).json({
        success: false,
        message: 'Invalid credentials.',
      });
    }

    if (!user.isVerified) {
      return res.status(401).json({
        success: false,
        message: 'Please verify your email first.',
      });
    }

    if (user.role === 'client' && !user.isActive) {
      return res.status(401).json({
        success: false,
        message: 'Your account is not active. Contact admin.',
      });
    }

    user.lastLogin = new Date();
    await user.save();

    const token = generateToken(user._id);

    return res.status(200).json({
      success: true,
      message: 'Login successful.',
      token,
      user: {
        id: user._id,
        fullName: user.fullName,
        email: user.email,
        role: user.role,
        isActive: user.isActive,
        avatar: user.avatar,
      },
    });
  } catch (error) {
    console.error('Login error:', error.message);

    return res.status(500).json({
      success: false,
      message: 'Unable to log in right now.',
    });
  }
});

// ============================================
// GOOGLE LOGIN
// IMPORTANT: Must be upgraded to Firebase ID-token
// verification before production use.
// ============================================

router.post('/google', async (req, res) => {
  return res.status(501).json({
    success: false,
    message: 'Google login is temporarily unavailable while secure verification is configured.',
  });
});

// ============================================
// GET CURRENT USER
// ============================================

router.get('/me', protect, async (req, res) => {
  try {
    const user = await User.findById(req.user._id)
      .select('-password -plainPassword -otp -resetPasswordToken');

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found.',
      });
    }

    return res.status(200).json({ success: true, user });
  } catch (error) {
    console.error('Get current user error:', error.message);

    return res.status(500).json({
      success: false,
      message: 'Unable to retrieve user details.',
    });
  }
});

// ============================================
// FORGOT PASSWORD — SEND OTP
// ============================================

router.post('/forgot-password', async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);

    if (!validEmail(email)) {
      return res.status(400).json({
        success: false,
        message: 'Enter a valid email address.',
      });
    }

    const user = await User.findOne({ email });

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'No account was found for this email.',
      });
    }

    const otp = generateOTP();

    user.otp = otp;
    user.otpExpires = new Date(Date.now() + 10 * 60 * 1000);
    await user.save();

    try {
      await sendOTPEmail({
        to: user.email,
        subject: 'Password Reset OTP - Agency Bridge',
        heading: 'Reset Your Password',
        message: 'Use this code to continue resetting your password.',
        otp,
        fullName: user.fullName,
      });
    } catch (emailError) {
      console.error('Forgot password email failed:', {
        code: emailError.code || 'UNKNOWN',
        message: emailError.message,
      });

      user.otp = undefined;
      user.otpExpires = undefined;
      await user.save();

      return emailFailureResponse(res);
    }

    return res.status(200).json({
      success: true,
      message: 'Password reset code sent to your email.',
      userId: user._id,
    });
  } catch (error) {
    console.error('Forgot password error:', error.message);

    return res.status(500).json({
      success: false,
      message: 'Unable to process password reset right now.',
    });
  }
});

// ============================================
// VERIFY FORGOT-PASSWORD OTP
// ============================================

router.post('/verify-forgot-otp', async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);
    const { otp } = req.body;

    if (!validEmail(email) || typeof otp !== 'string' || !/^\d{6}$/.test(otp)) {
      return res.status(400).json({
        success: false,
        message: 'Valid email and six-digit OTP are required.',
      });
    }

    const user = await User.findOne({ email });

    if (
      !user ||
      !user.otp ||
      user.otp !== otp ||
      !user.otpExpires ||
      new Date(user.otpExpires).getTime() <= Date.now()
    ) {
      return res.status(400).json({
        success: false,
        message: 'Invalid or expired OTP.',
      });
    }

    const resetToken = crypto.randomBytes(32).toString('hex');

    user.resetPasswordToken = crypto
      .createHash('sha256')
      .update(resetToken)
      .digest('hex');

    user.resetPasswordExpires = new Date(Date.now() + 30 * 60 * 1000);
    user.otp = undefined;
    user.otpExpires = undefined;
    await user.save();

    return res.status(200).json({
      success: true,
      resetToken,
      message: 'OTP verified successfully.',
    });
  } catch (error) {
    console.error('Verify forgot OTP error:', error.message);

    return res.status(500).json({
      success: false,
      message: 'Unable to verify reset code right now.',
    });
  }
});

// ============================================
// RESET PASSWORD
// ============================================

router.post('/reset-password/:token', async (req, res) => {
  try {
    const { password } = req.body;

    if (!validPassword(password)) {
      return res.status(400).json({
        success: false,
        message: 'Password must be at least 6 characters.',
      });
    }

    const resetPasswordToken = crypto
      .createHash('sha256')
      .update(req.params.token)
      .digest('hex');

    const user = await User.findOne({
      resetPasswordToken,
      resetPasswordExpires: { $gt: Date.now() },
    });

    if (!user) {
      return res.status(400).json({
        success: false,
        message: 'Invalid or expired reset token.',
      });
    }

    user.password = password;
    user.resetPasswordToken = undefined;
    user.resetPasswordExpires = undefined;
    await user.save();

    return res.status(200).json({
      success: true,
      message: 'Password reset successfully.',
    });
  } catch (error) {
    console.error('Reset password error:', error.message);

    return res.status(500).json({
      success: false,
      message: 'Unable to reset password right now.',
    });
  }
});

// ============================================
// CHANGE PASSWORD — LOGGED-IN USER
// ============================================

router.put('/change-password', protect, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;

    if (
      typeof currentPassword !== 'string' ||
      !validPassword(newPassword)
    ) {
      return res.status(400).json({
        success: false,
        message: 'Enter your current password and a new password of at least 6 characters.',
      });
    }

    const user = await User.findById(req.user._id).select('+password');

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found.',
      });
    }

    const isMatch = await user.comparePassword(currentPassword);

    if (!isMatch) {
      return res.status(400).json({
        success: false,
        message: 'Current password is incorrect.',
      });
    }

    user.password = newPassword;
    await user.save();

    return res.status(200).json({
      success: true,
      message: 'Password changed successfully.',
    });
  } catch (error) {
    console.error('Change password error:', error.message);

    return res.status(500).json({
      success: false,
      message: 'Unable to change password right now.',
    });
  }
});

module.exports = router;
