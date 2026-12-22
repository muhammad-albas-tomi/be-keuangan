import { Injectable } from '@nestjs/common';
import { BaseRepository } from 'src/common/bases/base.repository';
import { DataSource } from 'typeorm';
import { RecurringRule } from './entities/recurring-rule.entity';

@Injectable()
export class RecurringRepository extends BaseRepository<RecurringRule> {
  constructor(dataSource: DataSource) {
    super(RecurringRule, dataSource);
  }
}
