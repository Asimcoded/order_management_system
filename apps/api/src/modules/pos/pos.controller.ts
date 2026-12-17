import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  cashMovementSchema,
  closeShiftSchema,
  openShiftSchema,
  type CashMovementInput,
  type PosConfigDto,
  type ShiftDto,
  type ShiftReportDto,
} from '@brewops/shared';
import { z } from 'zod';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RequirePermissions } from '../rbac/access.decorators';
import { PosService } from './pos.service';
import { ShiftsService } from './shifts.service';

/** POS register: its set-up and cash drawer shifts (TASKS P3-06, P3-10). */
@ApiTags('pos')
@Controller('pos')
export class PosController {
  constructor(
    private readonly pos: PosService,
    private readonly shifts: ShiftsService,
  ) {}

  /** Everything the POS needs to start (and to keep billing while offline). */
  @RequirePermissions('pos.access')
  @Get('config')
  config(): Promise<PosConfigDto> {
    return this.pos.config();
  }

  @RequirePermissions('pos.access')
  @Get('shift')
  current(): Promise<ShiftDto | null> {
    return this.shifts.currentDto();
  }

  @RequirePermissions('pos.open_shift')
  @Post('shift/open')
  open(
    @Body(new ZodValidationPipe(openShiftSchema)) body: { openingCashPaise: number },
  ): Promise<ShiftDto> {
    return this.shifts.open(body.openingCashPaise);
  }

  @RequirePermissions('pos.cash_in_out')
  @Post('shift/cash')
  cash(
    @Body(new ZodValidationPipe(cashMovementSchema)) body: CashMovementInput,
  ): Promise<ShiftDto> {
    return this.shifts.moveCash(body);
  }

  @RequirePermissions('pos.close_shift')
  @Post('shift/close')
  @HttpCode(200)
  close(
    @Body(new ZodValidationPipe(closeShiftSchema))
    body: {
      countedCashPaise: number;
      note?: string | null;
    },
  ): Promise<ShiftReportDto> {
    return this.shifts.close(body.countedCashPaise, body.note);
  }

  /** Recent shifts of the outlet (manager view). */
  @RequirePermissions('reports.staff')
  @Get('shifts')
  list(
    @Query('limit', new ZodValidationPipe(z.coerce.number().int().min(1).max(100).default(30)))
    limit: number,
  ): Promise<ShiftDto[]> {
    return this.shifts.list(limit);
  }

  @RequirePermissions('reports.staff')
  @Get('shifts/:id/report')
  report(@Param('id', ParseUUIDPipe) id: string): Promise<ShiftReportDto> {
    return this.shifts.report(id);
  }
}
