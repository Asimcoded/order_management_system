import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { PosDeviceDto } from '@brewops/shared';
import { requestContext } from '../../common/context/request-context';
import { randomToken, sha256 } from '../../common/security/crypto';
import { isUniqueViolation } from '../../common/prisma-errors';
import { AuditService } from '../audit/audit.service';
import { SessionsService } from '../auth/sessions.service';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Browsers registered as the POS of an outlet (TASKS P1-04). PIN sign-in only works on these,
 * so a staff PIN alone is useless from any other computer (TC-AUTH-08).
 */
@Injectable()
export class DevicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionsService,
    private readonly audit: AuditService,
  ) {}

  /** Returns the device secret, to be stored in an httpOnly cookie on that browser only. */
  async register(input: {
    outletId: string;
    name: string;
  }): Promise<{ device: PosDeviceDto; token: string }> {
    const outlet = await this.prisma.db.outlet.findFirst({
      where: { id: input.outletId, isActive: true },
      select: { id: true, name: true },
    });
    if (!outlet) throw new NotFoundException('Outlet not found');
    const token = randomToken();
    const device = await this.createWithFreeCode(outlet.id, input.name, sha256(token));
    await this.audit.record({
      action: 'device.register',
      entity: 'pos_device',
      entityId: device.id,
      after: { name: device.name, code: device.code, outletId: outlet.id },
    });
    return { device: this.toDto({ ...device, outlet }), token };
  }

  /** Two registers added at the same moment pick the same code; the second one tries the next. */
  private async createWithFreeCode(outletId: string, name: string, tokenHash: string) {
    for (let attempt = 1; ; attempt++) {
      const taken = await this.prisma.db.posDevice.findMany({
        where: { outletId },
        select: { code: true },
      });
      try {
        return await this.prisma.db.posDevice.create({
          data: {
            tenantId: requestContext.require().tenantId!,
            outletId,
            name,
            code: nextDeviceCode(new Set(taken.map((d) => d.code))),
            tokenHash,
            createdById: requestContext.get()?.userId ?? null,
          },
        });
      } catch (error) {
        if (!isUniqueViolation(error) || attempt >= 10) throw error;
      }
    }
  }

  async list(): Promise<PosDeviceDto[]> {
    const devices = await this.prisma.db.posDevice.findMany({
      include: { outlet: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return devices.map((d) => this.toDto(d));
  }

  async revoke(id: string): Promise<void> {
    const device = await this.prisma.db.posDevice.findFirst({ where: { id, revokedAt: null } });
    if (!device) throw new NotFoundException('Device not found');
    await this.prisma.db.posDevice.update({ where: { id }, data: { revokedAt: new Date() } });
    await this.sessions.revokeAllForDevice(id, 'device_removed');
    await this.audit.record({
      action: 'device.revoke',
      entity: 'pos_device',
      entityId: id,
      before: { name: device.name },
    });
  }

  /** The active device for a cookie value in this café, or 403. */
  async requireByToken(token: string | undefined) {
    if (!token || token.length > 100) throw new ForbiddenException(DEVICE_NOT_REGISTERED);
    const device = await this.prisma.db.posDevice.findFirst({
      where: { tokenHash: sha256(token), revokedAt: null, outlet: { isActive: true } },
      include: { outlet: { select: { id: true, name: true } } },
    });
    if (!device) throw new ForbiddenException(DEVICE_NOT_REGISTERED);
    return device;
  }

  async touch(id: string): Promise<void> {
    await this.prisma.db.posDevice.update({ where: { id }, data: { lastSeenAt: new Date() } });
  }

  private toDto(d: {
    id: string;
    name: string;
    code: string;
    outletId: string;
    outlet: { name: string };
    lastSeenAt: Date | null;
    createdAt: Date;
    revokedAt: Date | null;
  }): PosDeviceDto {
    return {
      id: d.id,
      name: d.name,
      code: d.code,
      outletId: d.outletId,
      outletName: d.outlet.name,
      lastSeenAt: d.lastSeenAt?.toISOString() ?? null,
      createdAt: d.createdAt.toISOString(),
      revokedAt: d.revokedAt?.toISOString() ?? null,
    };
  }
}

export const DEVICE_NOT_REGISTERED =
  'This device is not registered as a POS for this café. Ask a manager to register it.';

/** Register codes T1…T9, then U1…Z9 and A1…S9: two characters, so offline bill numbers fit in 16. */
export function nextDeviceCode(taken: ReadonlySet<string>): string {
  const letters = 'TUVWXYZABCDEFGHJKLMNPQRS';
  for (const letter of letters) {
    for (let digit = 1; digit <= 9; digit++) {
      const code = `${letter}${digit}`;
      if (!taken.has(code)) return code;
    }
  }
  throw new Error('This outlet has too many POS devices');
}
