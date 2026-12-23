import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { globalProviders } from './bootstrap/global-providers';
import { ConfigModule } from './config/config.module';
import { typeOrmConfig } from './database/database';
import { AccountsModule } from './modules/accounts/accounts.module';
import { AdviceModule } from './modules/advice/advice.module';
import { AllocationsModule } from './modules/allocations/allocations.module';
import { AuthCoreModule } from './modules/auth/auth-core.module';
import { AuthModule } from './modules/auth/auth.module';
import { BudgetsModule } from './modules/budgets/budgets.module';
import { CategoriesModule } from './modules/categories/categories.module';
import { DailyLimitModule } from './modules/daily-limit/daily-limit.module';
import { ExportsModule } from './modules/exports/exports.module';
import { GoalsModule } from './modules/goals/goals.module';
import { JobsModule } from './modules/jobs/jobs.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { RecurringModule } from './modules/recurring/recurring.module';
import { ReportsModule } from './modules/reports/reports.module';
import { SyncModule } from './modules/sync/sync.module';
import { TransactionsModule } from './modules/transactions/transactions.module';
import { UsersModule } from './modules/users/users.module';

@Module({
  imports: [
    ConfigModule,
    TypeOrmModule.forRootAsync({
      useFactory: async () => await typeOrmConfig(),
      inject: [],
    }),
    AuthCoreModule,
    AuthModule,
    UsersModule,
    AccountsModule,
    CategoriesModule,
    TransactionsModule,
    BudgetsModule,
    GoalsModule,
    AllocationsModule,
    SyncModule,
    DailyLimitModule,
    RecurringModule,
    NotificationsModule,
    AdviceModule,
    ReportsModule,
    ExportsModule,
    JobsModule,
  ],
  controllers: [],
  providers: globalProviders,
})
export class AppModule {}
