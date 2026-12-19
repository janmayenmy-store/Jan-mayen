/**
 * Outgoing email (scheduled reports, alerts) through the SMTP server configured in
 * Settings → Integrations → Email. Credentials are stored encrypted and never reach the browser.
 */
import nodemailer from "nodemailer";
import { getCredentials } from "@/lib/integrations/credentials";
import { logger } from "@/lib/logger";

export type Attachment = { filename: string; content: Buffer; contentType: string };

export async function emailConfigured(): Promise<boolean> {
  return Boolean(await getCredentials("smtp"));
}

export async function sendEmail(opts: { to: string[]; subject: string; text: string; html?: string; attachments?: Attachment[] }) {
  const creds = await getCredentials("smtp");
  if (!creds) throw new Error("Email is not configured. Add SMTP settings in Settings → Integrations.");
  if (!opts.to.length) throw new Error("No recipients");
  const transport = nodemailer.createTransport({
    host: creds.host,
    port: creds.port,
    secure: creds.secure,
    auth: creds.user ? { user: creds.user, pass: creds.password ?? "" } : undefined,
    connectionTimeout: 20_000,
  });
  const info = await transport.sendMail({ from: creds.from, to: opts.to, subject: opts.subject, text: opts.text, html: opts.html, attachments: opts.attachments });
  logger.info("email.sent", { messageId: info.messageId, recipients: opts.to.length, subject: opts.subject });
  return info.messageId;
}
