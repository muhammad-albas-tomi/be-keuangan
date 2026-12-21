import { Injectable } from '@nestjs/common';
import { BaseRepository } from 'src/common/bases/base.repository';
import { DataSource } from 'typeorm';
import { Categories } from './entities/categories.entity';

@Injectable()
export class CategoriesRepository extends BaseRepository<Categories> {
  constructor(private readonly dataSource: DataSource) {
    super(Categories, dataSource);
  }
}
