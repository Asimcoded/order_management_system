import type { Env } from '../../config/env';
import type { MailService } from '../mail/mail.service';
import { SmsService } from './sms.service';

const env = {
  NODE_ENV: 'production',
  MSG91_AUTH_KEY: 'test-key',
  MSG91_API_URL: 'https://sms.test/flow',
  MSG91_TEMPLATE_ORDER_CONFIRMED: 'template-1',
} as Env;
const mail = { send: jest.fn() } as unknown as MailService;
const answer = (body: object, status = 200) =>
  jest.spyOn(global, 'fetch').mockResolvedValue(new Response(JSON.stringify(body), { status }));

describe('SmsService', () => {
  afterEach(() => jest.restoreAllMocks());

  it('sends the approved template; long names are cut, links are not', async () => {
    const fetched = answer({ type: 'success' });
    const link = 'https://a-long-cafe-name.example.com/track/A7K3';
    await new SmsService(env, mail).send('+919811111111', 'ORDER_CONFIRMED', [
      'The Extremely Long Name Coffee House',
      '#12',
      link,
    ]);
    const body = JSON.parse(fetched.mock.calls[0]![1]!.body as string) as object;
    expect(body).toMatchObject({
      template_id: 'template-1',
      recipients: [
        {
          mobiles: '919811111111',
          var1: 'The Extremely Long Name Coffee',
          var2: '#12',
          var3: link,
        },
      ],
    });
  });

  it('fails when MSG91 refuses, so the job tries again', async () => {
    answer({ type: 'error', message: 'no balance' });
    await expect(
      new SmsService(env, mail).send('+919811111111', 'ORDER_CONFIRMED', []),
    ).rejects.toThrow(/no balance/);
  });

  it('never falls back to email in production', async () => {
    const service = new SmsService({ ...env, MSG91_AUTH_KEY: undefined }, mail);
    await expect(service.send('+919811111111', 'OTP', ['123456', 'x'])).rejects.toThrow(
      /aren’t set up/,
    );
    expect(mail.send).not.toHaveBeenCalled();
  });
});
