import { HttpException, Inject, Logger, type OnModuleDestroy } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import {
  ConnectedSocket,
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
  type OnGatewayInit,
} from '@nestjs/websockets';
import {
  SOCKET_PATH,
  type PermissionKey,
  type SocketRoomKind,
  type TrackerDto,
} from '@brewops/shared';
import type Redis from 'ioredis';
import type { Server, Socket } from 'socket.io';
import { z } from 'zod';
import { runAsTenant } from '../../common/context/request-context';
import { ENV, type Env } from '../../config/env';
import { AccessTokenService } from '../auth/access-token.service';
import { SessionsService } from '../auth/sessions.service';
import { PrismaService } from '../prisma/prisma.service';
import { PermissionResolverService } from '../rbac/permission-resolver.service';
import { REDIS } from '../redis/redis.module';
import { DEV_TENANT_HEADER } from '../tenancy/tenant-context.middleware';
import { resolveHost } from '../tenancy/tenant-host';
import { PickupService } from '../tracker/pickup.service';
import { EventsService, rooms, type RealtimeMessage } from './events.service';

interface SocketUser {
  tenantId: string;
  guest?: false;
  userId: string;
  sessionId: string;
  lockedOutletId: string | null;
}

/** A customer's tracker page: no sign-in, may only follow orders it has the signed token of */
interface SocketGuest {
  tenantId: string;
  guest: true;
}

/** Who may listen to which room: any one of the permissions, in that outlet */
const ROOM_ACCESS: Record<SocketRoomKind, { room: (id: string) => string; any: PermissionKey[] }> =
  {
    orders: {
      room: rooms.outletOrders,
      any: ['orders.view', 'kitchen.view', 'pos.access'],
    },
    stock: {
      room: rooms.outletStock,
      any: ['menu.view', 'kitchen.view', 'stock.view_live', 'stock.receive_alerts', 'pos.access'],
    },
    board: { room: rooms.outletBoard, any: ['tracker.board_view'] },
  };

const subscribeSchema = z.object({
  room: z.enum(['orders', 'stock', 'board']),
  outletId: z.uuid(),
  /** Last event id this screen saw, to replay what it missed while disconnected */
  since: z.string().max(40).nullish(),
});

const trackSchema = z.object({ token: z.string().max(100) });

type Ack =
  | { ok: true; room: string; latestId: string | null; missed: RealtimeMessage[] | null }
  | { ok: false; error: string };

/**
 * Live updates (TASKS P3-05). Browsers connect to /api/socket.io on the café's own address with
 * their access token, then subscribe to rooms of outlets they have permission in.
 *
 * Fan-out: every API instance subscribes to the Redis channels and relays them to its own sockets,
 * which is what the Socket.IO Redis adapter would do, without an extra package.
 */
@WebSocketGateway({ path: SOCKET_PATH, serveClient: false, cors: false })
export class RealtimeGateway implements OnGatewayInit, OnModuleDestroy {
  @WebSocketServer() server!: Server;
  private readonly logger = new Logger(RealtimeGateway.name);
  private subscriber?: Redis;

  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly adapterHost: HttpAdapterHost,
    private readonly tokens: AccessTokenService,
    private readonly sessions: SessionsService,
    private readonly resolver: PermissionResolverService,
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
    private readonly pickup: PickupService,
  ) {}

  afterInit(server: Server): void {
    server.use((socket, next) => {
      this.authenticate(socket)
        .then((user) => {
          socket.data = user;
          next();
        })
        .catch((error: unknown) =>
          next(new Error(error instanceof Error ? error.message : 'unauthorized')),
        );
    });

    this.subscriber = this.redis.duplicate();
    this.subscriber.on('pmessage', (_pattern, channel, raw) => {
      const room = channel.slice('rt:'.length);
      try {
        const message = JSON.parse(raw) as RealtimeMessage;
        server.to(room).emit(message.event, message);
      } catch {
        this.logger.warn(`Bad realtime message on ${channel}`);
      }
    });
    void this.subscriber.psubscribe('rt:*');
  }

  async onModuleDestroy(): Promise<void> {
    await this.subscriber?.quit().catch(() => this.subscriber?.disconnect());
  }

  @SubscribeMessage('subscribe')
  async subscribe(@ConnectedSocket() socket: Socket, @MessageBody() body: unknown): Promise<Ack> {
    const parsed = subscribeSchema.safeParse(body);
    if (!parsed.success) return { ok: false, error: 'Invalid subscription' };
    const user = socket.data as SocketUser | SocketGuest;
    if (user.guest) return { ok: false, error: 'Please sign in again.' };
    const { room: kind, outletId, since } = parsed.data;
    if (user.lockedOutletId && user.lockedOutletId !== outletId) {
      return { ok: false, error: 'This POS session can only be used in its own outlet' };
    }
    if (
      !(await runAsTenant(user.tenantId, () => this.sessions.isAlive(user.sessionId, user.userId)))
    ) {
      socket.disconnect(true);
      return { ok: false, error: 'Please sign in again.' };
    }
    const allowed = await runAsTenant(user.tenantId, async () => {
      const outlet = await this.prisma.db.outlet.findFirst({
        where: { id: outletId },
        select: { id: true },
      });
      if (!outlet) return false;
      const effective = await this.resolver.resolve({
        userId: user.userId,
        tenantId: user.tenantId,
        outletId,
      });
      return ROOM_ACCESS[kind].any.some((key) => effective.permissions.includes(key));
    });
    if (!allowed) return { ok: false, error: 'You don’t have permission to do this' };

    const room = ROOM_ACCESS[kind].room(outletId);
    await socket.join(room);
    const missed = since ? await this.events.since(room, since) : [];
    return { ok: true, room, latestId: await this.events.latestId(room), missed };
  }

  /** The tracker page follows its order. The answer has the current state, so nothing is missed. */
  @SubscribeMessage('track')
  async track(
    @ConnectedSocket() socket: Socket,
    @MessageBody() body: unknown,
  ): Promise<{ ok: true; order: TrackerDto } | { ok: false; error: string }> {
    const parsed = trackSchema.safeParse(body);
    if (!parsed.success) return { ok: false, error: 'Invalid code' };
    const { tenantId } = socket.data as SocketUser | SocketGuest;
    try {
      return await runAsTenant(tenantId, async () => {
        const { id } = await this.pickup.byToken(parsed.data.token);
        // Join first, then read: a change in between is delivered either way
        await socket.join(rooms.order(id));
        const order = await this.pickup.byToken(parsed.data.token);
        return { ok: true as const, order: this.pickup.toTrackerDto(order) };
      });
    } catch (error) {
      if (error instanceof HttpException) return { ok: false, error: error.message };
      this.logger.error(error);
      return { ok: false, error: 'Something went wrong. Please try again.' };
    }
  }

  @SubscribeMessage('unsubscribe')
  async unsubscribe(@ConnectedSocket() socket: Socket, @MessageBody() body: unknown) {
    const parsed = subscribeSchema.pick({ room: true, outletId: true }).safeParse(body);
    if (parsed.success)
      await socket.leave(ROOM_ACCESS[parsed.data.room].room(parsed.data.outletId));
    return { ok: true };
  }

  /**
   * Same rules as HTTP requests: the café comes from the hostname, the token must belong to it.
   * Tracker pages connect as `{ guest: true }`.
   */
  private async authenticate(socket: Socket): Promise<SocketUser | SocketGuest> {
    const headers = socket.handshake.headers;
    const express = this.adapterHost.httpAdapter.getInstance<{ get(name: string): unknown }>();
    const trust = express.get('trust proxy fn') as
      ((addr: string, i: number) => boolean) | undefined;
    const forwarded = headers['x-forwarded-host'];
    const viaProxy = trust?.(socket.handshake.address ?? '', 0) && typeof forwarded === 'string';
    const hostname = (viaProxy ? forwarded.split(',')[0]! : (headers.host ?? '')).trim();

    let resolution = resolveHost(hostname, this.env.BASE_DOMAIN);
    const devTenant = headers[DEV_TENANT_HEADER];
    if (
      typeof devTenant === 'string' &&
      this.env.NODE_ENV !== 'production' &&
      resolution.kind === 'root'
    ) {
      resolution = { kind: 'tenant', slug: devTenant.toLowerCase() };
    }
    if (resolution.kind !== 'tenant') throw new Error('Unknown café');
    const tenant = await this.prisma.db.tenant.findUnique({
      where: { slug: resolution.slug },
      select: { id: true, status: true },
    });
    if (!tenant || tenant.status === 'SUSPENDED') throw new Error('Unknown café');

    const auth = socket.handshake.auth as { token?: unknown; guest?: unknown } | undefined;
    if (auth?.guest === true) return { tenantId: tenant.id, guest: true };
    const claims = typeof auth?.token === 'string' ? this.tokens.verify(auth.token) : null;
    if (!claims || claims.tid !== tenant.id) throw new Error('Please sign in again.');
    const alive = await runAsTenant(tenant.id, () => this.sessions.isAlive(claims.sid, claims.sub));
    if (!alive) throw new Error('Please sign in again.');
    return {
      tenantId: tenant.id,
      userId: claims.sub,
      sessionId: claims.sid,
      lockedOutletId: claims.oid ?? null,
    };
  }
}
