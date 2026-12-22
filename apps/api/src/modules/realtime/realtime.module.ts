import { Global, Module } from '@nestjs/common';
import { PickupService } from '../tracker/pickup.service';
import { EventsService } from './events.service';
import { RealtimeGateway } from './realtime.gateway';

/** Live events: Redis streams + pub/sub, delivered over Socket.IO (TASKS P3-02). */
@Global()
@Module({
  providers: [EventsService, PickupService, RealtimeGateway],
  exports: [EventsService, PickupService],
})
export class RealtimeModule {}
