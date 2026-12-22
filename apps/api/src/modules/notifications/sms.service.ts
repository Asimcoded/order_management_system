import { Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ENV, type Env } from '../../config/env';
import { MailService } from '../mail/mail.service';

/**
 * Message texts exactly as registered on the DLT portal ({#var#} = the next variable).
 * A changed text needs a new approval there.
 */
export const SMS_TEXTS = {
  OTP: '{#var#} is your OTP to sign in at {#var#}. Valid for 5 minutes. Do not share it with anyone.',
  ORDER_CONFIRMED: '{#var#}: order {#var#} is confirmed. Track it: {#var#}',
  ORDER_READY: '{#var#}: order {#var#} is ready. Show code {#var#} at the counter.',
  ORDER_CANCELLED: '{#var#}: order {#var#} was cancelled. {#var#}',
} as const;
export type SmsTemplate = keyof typeof SMS_TEXTS;

/** DLT allows 30 characters per variable. A cut link would lead nowhere, so links stay whole. */
const MAX_VARIABLE = 30;
const fit = (value: string) => (/^https?:\/\//.test(value) ? value : value.slice(0, MAX_VARIABLE));

export const smsText = (template: SmsTemplate, variables: readonly string[]) =>
  variables.reduce<string>(
    (text, value) => text.replace('{#var#}', () => value),
    SMS_TEXTS[template],
  );

/**
 * SMS through MSG91 (DLT-registered templates). Without MSG91 keys, development shows messages
 * in the Mailpit inbox and production refuses, so a sign-in code never ends up in a log.
 */
@Injectable()
export class SmsService {
  private readonly logger = new Logger('SMS');

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly mail: MailService,
  ) {}

  async send(phone: string, template: SmsTemplate, variables: string[]): Promise<void> {
    if (!this.env.MSG91_AUTH_KEY) {
      if (this.env.NODE_ENV === 'production') {
        throw new ServiceUnavailableException('Text messages aren’t set up yet');
      }
      await this.mail.send({
        to: `${phone.replace('+', '')}@sms.test`,
        subject: `SMS to ${phone}`,
        text: smsText(template, variables),
      });
      return;
    }
    const templateId = this.env[`MSG91_TEMPLATE_${template}`];
    if (!templateId) throw new ServiceUnavailableException(`No MSG91 template for ${template}`);
    const res = await fetch(this.env.MSG91_API_URL, {
      method: 'POST',
      headers: { authkey: this.env.MSG91_AUTH_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        template_id: templateId,
        short_url: '0',
        recipients: [
          {
            mobiles: phone.replace('+', ''),
            ...Object.fromEntries(variables.map((value, i) => [`var${i + 1}`, fit(value)])),
          },
        ],
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.json().catch(() => null)) as { type?: string; message?: string } | null;
    if (!res.ok || body?.type === 'error') {
      // The provider's message never contains the text itself
      this.logger.warn(`MSG91 refused ${template}: ${res.status} ${body?.message ?? ''}`);
      throw new Error(`MSG91: ${body?.message ?? res.status}`);
    }
  }
}
