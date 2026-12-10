import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { LoginRequestSchema, type LoginRequestDto, type LoginResponseDto, type SessionUser } from '@fleetpulse/shared';
import { SessionService } from '../../common/auth/session.service';
import { ANY_SIGNED_IN, ApiAuthGuard, CurrentUser, Roles } from '../../common/guards/api-auth.guard';

@Controller('auth')
export class AuthController {
  constructor(private readonly sessions: SessionService) {}

  @Post('login')
  @HttpCode(200)
  login(@Body() body: LoginRequestDto): LoginResponseDto {
    const request = LoginRequestSchema.parse(body);
    return this.sessions.login(request.username, request.password);
  }

  @Get('me')
  @UseGuards(ApiAuthGuard)
  @Roles(...ANY_SIGNED_IN)
  me(@CurrentUser() user: SessionUser): SessionUser & { demoAccounts: boolean } {
    return { ...user, demoAccounts: this.sessions.usesDemoAccounts() };
  }
}
