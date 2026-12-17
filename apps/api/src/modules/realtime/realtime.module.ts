import { Global, Module } from '@nestjs/common';
import { EventsService } from './events.service';
import { RealtimeGateway } from './realtime.gateway';

/** Live events: Redis streams + pub/sub, delivered over Socket.IO (TASKS P3-02). */
@Global()
@Module({ providers: [EventsService, RealtimeGateway], exports: [EventsService] })
export class RealtimeModule {}
