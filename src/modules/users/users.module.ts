import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { User } from './entities/user.entity';
import { MeController } from './me.controller';
import { UsersRepository } from './users.repository';
import { UsersService } from './users.service';

@Module({
  // `AuthModule`: `PasswordService` (reauth), `SessionService.clear`, dan opsi throttler `AuthThrottle()`.
  imports: [TypeOrmModule.forFeature([User]), AuthModule],
  controllers: [MeController],
  providers: [UsersService, UsersRepository],
  exports: [UsersService, UsersRepository],
})
export class UsersModule {}
