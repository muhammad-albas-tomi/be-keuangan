import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { globalProviders } from './bootstrap/global-providers';
import { ConfigModule } from './config/config.module';
import { typeOrmConfig } from './database/database';
import { AuthCoreModule } from './modules/auth/auth-core.module';

@Module({
  imports: [
    ConfigModule,
    TypeOrmModule.forRootAsync({
      useFactory: async () => await typeOrmConfig(),
      inject: [],
    }),
    AuthCoreModule,
  ],
  controllers: [],
  providers: globalProviders,
})
export class AppModule {}
