import type { Env } from '../../config/env';
import type { PrismaService } from '../prisma/prisma.service';
import { PickupService } from './pickup.service';

const OLD = 'old-signing-key-old-signing-key-00000';
const NEW = 'new-signing-key-new-signing-key-00000';
const order = {
  id: '0193c0de-1234-7abc-8def-0123456789ab',
  outletId: '0193c0de-0000-7abc-8def-0123456789ab',
  pickupCode: 'A7K3',
  createdAt: new Date(),
};
const service = (...keys: string[]) =>
  new PickupService(
    { TRACKER_SIGNING_KEYS: keys, JWT_ACCESS_SECRET: 'x'.repeat(40) } as unknown as Env,
    { db: { order: { findFirst: async () => order } } } as unknown as PrismaService,
  );

describe('pickup token keys (TASKS P4-02)', () => {
  it('still accepts QR codes signed with the previous key while rotating', async () => {
    const printed = service(OLD).token(order);
    await expect(service(NEW, OLD).byToken(printed)).resolves.toBe(order);
    await expect(service(NEW).byToken(printed)).rejects.toThrow('Invalid code');
  });

  it('signs with the first key', () => {
    expect(service(NEW, OLD).token(order)).toBe(service(NEW).token(order));
  });

  it('works without configured keys, and those tokens are not valid under others', async () => {
    const token = service().token(order);
    await expect(service().byToken(token)).resolves.toBe(order);
    await expect(service(NEW).byToken(token)).rejects.toThrow('Invalid code');
  });
});
