import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';

/** Console sign-in. SessionService and ApiAuthGuard live in the global CommonModule. */
@Module({ controllers: [AuthController] })
export class AuthModule {}
