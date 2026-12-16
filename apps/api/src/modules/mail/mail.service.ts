import { Global, Inject, Injectable, Logger, Module } from '@nestjs/common';
import { createTransport, type Transporter } from 'nodemailer';
import { ENV, type Env } from '../../config/env';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

/**
 * Transactional email (invites, password resets). Development sends to Mailpit
 * (http://localhost:8025); without SMTP_URL messages are only logged (subject + recipient).
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger('Mail');
  private readonly transport?: Transporter;

  constructor(@Inject(ENV) private readonly env: Env) {
    if (env.SMTP_URL) this.transport = createTransport(env.SMTP_URL);
  }

  async send(message: MailMessage): Promise<void> {
    if (!this.transport) {
      this.logger.log(`Email not sent (no SMTP_URL): "${message.subject}"`);
      return;
    }
    await this.transport.sendMail({ from: this.env.MAIL_FROM, ...message });
  }

  /** Dashboard URL for a café slug, or "admin" for the platform. */
  appUrl(sub: string, path: string): string {
    return this.env.APP_URL_TEMPLATE.replace('{sub}', sub) + path;
  }
}

@Global()
@Module({ providers: [MailService], exports: [MailService] })
export class MailModule {}
