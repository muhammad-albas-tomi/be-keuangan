import { Module } from '@nestjs/common';
import { TransactionsModule } from '../transactions/transactions.module';
import { SyncController } from './sync.controller';
import { SyncService } from './sync.service';

/**
 * Sinkron transaksi offline-first (F05-6, S2-BE-5): `POST/GET /sync/transactions`. Penulisan
 * dan validasi per operasi dikerjakan `TransactionWriter` (`TransactionsModule`); modul ini
 * mengurus kunci, idempotensi (`sync_receipts`), dan kursor pull. `DataSource` dari TypeORM global.
 */
@Module({
  imports: [TransactionsModule],
  controllers: [SyncController],
  providers: [SyncService],
})
export class SyncModule {}
