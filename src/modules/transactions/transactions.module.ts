import { Module } from '@nestjs/common';
import { TransactionWriter } from './transaction-writer.service';
import { TransactionsService } from './transactions.service';

/**
 * Inti transaksi (F05, S2-BE-4): `TransactionWriter` (dipakai `SyncModule`, S2-BE-5, dan worker
 * transaksi berulang lewat `{ origin: 'system' }`, S3) dan
 * `TransactionsService.flexibleSpent` (dipakai perencanaan). Tanpa controller: semua tulis lewat
 * `/sync/transactions` (K-11, D-36). `DataSource` berasal dari `TypeOrmModule.forRoot` (global).
 */
@Module({
  providers: [TransactionsService, TransactionWriter],
  exports: [TransactionsService, TransactionWriter],
})
export class TransactionsModule {}
