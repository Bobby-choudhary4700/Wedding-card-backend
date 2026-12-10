import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import nodemailer, { type Transporter } from 'nodemailer';
import type { Env } from '../../config/env.schema.js';
import {
  accountReactivatedEmail,
  accountSuspendedEmail,
  emailChangedNoticeEmail,
  emailChangeEmail,
  invitationDisabledEmail,
  invitationEnabledEmail,
  orderConfirmationEmail,
  passwordChangedEmail,
  refundNoticeEmail,
  passwordResetEmail,
  verifyEmailEmail,
} from './mail.templates.js';

export interface MailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
}

/**
 * Sends transactional email over SMTP (`SMTP_URL`). When SMTP isn't
 * configured, which is the normal case in local development, messages are
 * written to the log instead, so the links can be copied from the terminal.
 */
@Injectable()
export class MailService implements OnModuleInit {
  private readonly logger = new Logger(MailService.name);
  private transporter: Transporter | null = null;
  private readonly frontendUrl: string;
  private readonly from: string;

  constructor(private readonly config: ConfigService<Env, true>) {
    this.frontendUrl = config.get('FRONTEND_URL', { infer: true });
    this.from = config.get('MAIL_FROM', { infer: true });
  }

  onModuleInit(): void {
    const smtpUrl = this.config.get('SMTP_URL', { infer: true });
    if (smtpUrl) {
      this.transporter = nodemailer.createTransport(smtpUrl);
    } else {
      this.logger.warn(
        'SMTP_URL is not set: emails will be printed to the log, not sent.',
      );
    }
  }

  sendVerifyEmail(to: string, name: string, token: string): Promise<void> {
    const link = `${this.frontendUrl}/verify-email?token=${encodeURIComponent(token)}`;
    return this.send({ to, ...verifyEmailEmail(name, link) });
  }

  sendPasswordReset(to: string, name: string, token: string): Promise<void> {
    const link = `${this.frontendUrl}/reset-password?token=${encodeURIComponent(token)}`;
    return this.send({ to, ...passwordResetEmail(name, link) });
  }

  sendOrderConfirmation(
    to: string,
    name: string,
    order: {
      orderId: string;
      templateName: string;
      amountInPaise: number;
      paymentId: string;
      invitationId: string;
    },
  ): Promise<void> {
    const link = `${this.frontendUrl}/dashboard/invitations/${order.invitationId}`;
    const receiptLink = `${this.frontendUrl}/dashboard/orders/${order.orderId}`;
    return this.send({
      to,
      ...orderConfirmationEmail(name, { ...order, link, receiptLink }),
    });
  }

  /** Sent to the new address; the change happens when the link is opened. */
  sendEmailChange(to: string, name: string, token: string): Promise<void> {
    const link = `${this.frontendUrl}/confirm-email?token=${encodeURIComponent(token)}`;
    return this.send({ to, ...emailChangeEmail(name, to, link) });
  }

  /** Sent to the old address once the change is confirmed. */
  sendEmailChangedNotice(
    to: string,
    name: string,
    newEmail: string,
  ): Promise<void> {
    return this.send({ to, ...emailChangedNoticeEmail(name, newEmail) });
  }

  sendPasswordChanged(to: string, name: string): Promise<void> {
    return this.send({ to, ...passwordChangedEmail(name) });
  }

  sendAccountSuspended(
    to: string,
    name: string,
    reason: string,
    linksTakenOffline = 0,
  ): Promise<void> {
    return this.send({
      to,
      ...accountSuspendedEmail(name, reason, linksTakenOffline),
    });
  }

  sendAccountReactivated(
    to: string,
    name: string,
    linksRestored = 0,
  ): Promise<void> {
    return this.send({
      to,
      ...accountReactivatedEmail(
        name,
        `${this.frontendUrl}/login`,
        linksRestored,
      ),
    });
  }

  sendInvitationDisabled(
    to: string,
    name: string,
    invitation: { title: string; url: string },
    note: string,
  ): Promise<void> {
    return this.send({
      to,
      ...invitationDisabledEmail(
        name,
        invitation,
        note,
        `${this.frontendUrl}/dashboard`,
      ),
    });
  }

  sendInvitationEnabled(
    to: string,
    name: string,
    invitation: { title: string; url: string; live: boolean },
  ): Promise<void> {
    return this.send({ to, ...invitationEnabledEmail(name, invitation) });
  }

  sendRefundNotice(
    to: string,
    name: string,
    refund: { templateName: string; amountInPaise: number; refundId: string },
  ): Promise<void> {
    return this.send({ to, ...refundNoticeEmail(name, refund) });
  }

  /**
   * Never throws. A mail outage must not fail sign-up or password-reset
   * requests, so failures are logged instead.
   */
  protected async send(message: MailMessage): Promise<void> {
    if (!this.transporter) {
      this.logger.log(
        `\n✉  To: ${message.to}\n   Subject: ${message.subject}\n${message.text}\n`,
      );
      return;
    }
    try {
      await this.transporter.sendMail({ from: this.from, ...message });
    } catch (error) {
      this.logger.error(
        `Failed to send "${message.subject}" to ${message.to}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
