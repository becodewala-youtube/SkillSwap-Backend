import nodemailer from 'nodemailer';
import dotenv from 'dotenv';
import { escapeHtml } from './sanitize.js';
import { getFrontendUrl } from '../config/env.js';

dotenv.config();

let pooledTransporter = null;

const getTransporter = () => {
  if (!pooledTransporter) {
    pooledTransporter = nodemailer.createTransport({
      service: process.env.EMAIL_SERVICE || 'gmail',
      pool: true,
      maxConnections: 5,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
      auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS,
      },
    });
  }
  return pooledTransporter;
};

const getFromAddress = () => {
  const email = process.env.EMAIL_USER;
  const displayName = process.env.EMAIL_FROM_NAME || 'SkillSwap';
  return email ? `"${displayName}" <${email}>` : undefined;
};

export const sendVerificationEmail = async (email, name, token) => {
  const transporter = getTransporter();
  const safeName = escapeHtml(name);
  const verificationUrl = `${getFrontendUrl()}/verify-email/${encodeURIComponent(token)}`;
  const safeUrl = escapeHtml(verificationUrl);

  await transporter.sendMail({
    from: getFromAddress(),
    to: email,
    subject: 'Verify your SkillSwap account',
    html: `
      <div style="max-width: 600px; margin: 0 auto; font-family: Arial, sans-serif;">
        <h2 style="color: #3B82F6;">Welcome to SkillSwap!</h2>
        <p>Hi ${safeName},</p>
        <p>Thank you for signing up for SkillSwap. Please click the button below to verify your email address:</p>
        <div style="text-align: center; margin: 30px 0;">
          <a href="${safeUrl}"
             style="background-color: #3B82F6; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; display: inline-block;">
            Verify Email Address
          </a>
        </div>
        <p>Or copy and paste this link in your browser:</p>
        <p style="word-break: break-all; color: #6B7280;">${safeUrl}</p>
        <p>This link will expire in 24 hours.</p>
        <p>If you didn't create an account, you can safely ignore this email.</p>
        <hr style="margin: 30px 0; border: none; border-top: 1px solid #E5E7EB;">
        <p style="color: #6B7280; font-size: 14px;">
          Best regards,<br>
          The SkillSwap Team
        </p>
      </div>
    `,
  });
};

export const sendPasswordResetEmail = async (email, name, token) => {
  const transporter = getTransporter();
  const safeName = escapeHtml(name);
  const resetUrl = `${getFrontendUrl()}/reset-password/${encodeURIComponent(token)}`;
  const safeUrl = escapeHtml(resetUrl);

  await transporter.sendMail({
    from: getFromAddress(),
    to: email,
    subject: 'Reset your SkillSwap password',
    html: `
      <div style="max-width: 600px; margin: 0 auto; font-family: Arial, sans-serif;">
        <h2 style="color: #3B82F6;">Password Reset Request</h2>
        <p>Hi ${safeName},</p>
        <p>You requested to reset your password for your SkillSwap account. Click the button below to reset it:</p>
        <div style="text-align: center; margin: 30px 0;">
          <a href="${safeUrl}"
             style="background-color: #EF4444; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; display: inline-block;">
            Reset Password
          </a>
        </div>
        <p>Or copy and paste this link in your browser:</p>
        <p style="word-break: break-all; color: #6B7280;">${safeUrl}</p>
        <p>This link will expire in 1 hour.</p>
        <p>If you didn't request a password reset, you can safely ignore this email.</p>
        <hr style="margin: 30px 0; border: none; border-top: 1px solid #E5E7EB;">
        <p style="color: #6B7280; font-size: 14px;">
          Best regards,<br>
          The SkillSwap Team
        </p>
      </div>
    `,
  });
};

export const sendWelcomeEmail = async (email, name, { emailNotifications = true } = {}) => {
  if (!emailNotifications) return;

  const transporter = getTransporter();
  const safeName = escapeHtml(name);
  const dashboardUrl = escapeHtml(`${getFrontendUrl()}/dashboard`);

  await transporter.sendMail({
    from: getFromAddress(),
    to: email,
    subject: 'Welcome to SkillSwap!',
    html: `
      <div style="max-width: 600px; margin: 0 auto; font-family: Arial, sans-serif;">
        <h2 style="color: #3B82F6;">Welcome to SkillSwap, ${safeName}!</h2>
        <p>Your email has been verified successfully. You can now start using SkillSwap to:</p>
        <ul style="line-height: 1.8;">
          <li>Share your skills with the community</li>
          <li>Discover new skills to learn</li>
          <li>Connect with other learners and teachers</li>
          <li>Chat with your exchange partners</li>
          <li>Build your reputation through reviews</li>
        </ul>
        <div style="text-align: center; margin: 30px 0;">
          <a href="${dashboardUrl}"
             style="background-color: #10B981; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; display: inline-block;">
            Get Started
          </a>
        </div>
        <p>Happy skill swapping!</p>
        <hr style="margin: 30px 0; border: none; border-top: 1px solid #E5E7EB;">
        <p style="color: #6B7280; font-size: 14px;">
          Best regards,<br>
          The SkillSwap Team
        </p>
      </div>
    `,
  });
};