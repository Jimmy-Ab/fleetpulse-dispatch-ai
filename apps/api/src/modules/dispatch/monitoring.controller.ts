import { Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import type { MonitoringScanResultDto, MonitoringStatusDto } from '@fleetpulse/shared';
import { ANY_SIGNED_IN, ApiAuthGuard, Roles } from '../../common/guards/api-auth.guard';
import { MonitoringService } from './monitoring.service';

@Controller('monitoring')
export class MonitoringController {
  constructor(private readonly monitoring: MonitoringService) {}

  @Get()
  @UseGuards(ApiAuthGuard)
  @Roles(...ANY_SIGNED_IN)
  getStatus(): MonitoringStatusDto {
    return this.monitoring.status();
  }

  /** Manual scan from the console, or the Cloud Scheduler target (send the dispatcher key in x-api-key). */
  @Post('scan')
  @HttpCode(200)
  @UseGuards(ApiAuthGuard)
  scan(): Promise<MonitoringScanResultDto> {
    return this.monitoring.scan('MANUAL');
  }
}
