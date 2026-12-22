import { Module } from '@nestjs/common';
import { TransactionsModule } from '../transactions/transactions.module';
import { RecurringController } from './recurring.controller';
import { RecurringRepository } from './recurring.repository';
import { RecurringService } from './recurring.service';

/**
 * Transaksi berulang (F08): `/recurring` dan `RecurringService.generateDue` (diekspor untuk langkah
 * worker, S3-BE-7). Transaksi dibuat lewat `TransactionWriter` (`{ origin: 'system' }`).
 * Didaftarkan ke `AppModule` oleh S3-BE-7.
 */
@Module({
  imports: [TransactionsModule],
  controllers: [RecurringController],
  providers: [RecurringService, RecurringRepository],
  exports: [RecurringService],
})
export class RecurringModule {}
