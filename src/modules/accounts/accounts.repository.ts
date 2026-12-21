import { Injectable } from '@nestjs/common';
import { BaseRepository } from 'src/common/bases/base.repository';
import { DataSource } from 'typeorm';
import { Account } from './entities/account.entity';

@Injectable()
export class AccountsRepository extends BaseRepository<Account> {
  constructor(dataSource: DataSource) {
    super(Account, dataSource);
  }
}
