import {
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  handoverSchema,
  verifyPickupSchema,
  type BoardEntryDto,
  type OrderDto,
  type PickupCheckDto,
  type TrackerDto,
} from '@brewops/shared';
import { requestContext } from '../../common/context/request-context';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { Public, RequirePermissions } from '../rbac/access.decorators';
import { TrackerService } from './tracker.service';

/** Order tracker and pickup (Phase 4) */
@ApiTags('tracker')
@Controller()
export class TrackerController {
  constructor(private readonly tracker: TrackerService) {}

  /** The customer's tracker page: a pickup code or the token from the QR. No personal data. */
  @Public()
  @Get('public/track/:ref')
  track(@Param('ref') ref: string): Promise<TrackerDto> {
    if (!requestContext.require().tenantId) throw new NotFoundException('Unknown café');
    return this.tracker.track(ref);
  }

  @RequirePermissions('tracker.board_view')
  @Get('tracker/board')
  board(): Promise<BoardEntryDto[]> {
    return this.tracker.board();
  }

  /** Looks up a typed code or scanned QR before handing over. Changes nothing. */
  @RequirePermissions('tracker.verify_pickup')
  @Post('tracker/verify')
  @HttpCode(200)
  verify(
    @Body(new ZodValidationPipe(verifyPickupSchema)) body: { ref: string },
  ): Promise<PickupCheckDto> {
    return this.tracker.verify(body.ref);
  }

  @RequirePermissions('tracker.verify_pickup')
  @Post('tracker/:orderId/handover')
  @HttpCode(200)
  handover(
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body(new ZodValidationPipe(handoverSchema)) body: { override: boolean },
  ): Promise<OrderDto> {
    return this.tracker.handover(orderId, body.override);
  }
}
