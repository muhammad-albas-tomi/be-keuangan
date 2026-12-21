import { Injectable } from '@nestjs/common';
import { BaseRepository } from 'src/common/bases/base.repository';
import { DataSource } from 'typeorm';
import { Goal } from './entities/goal.entity';

@Injectable()
export class GoalsRepository extends BaseRepository<Goal> {
  constructor(dataSource: DataSource) {
    super(Goal, dataSource);
  }
}
