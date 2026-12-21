import { Column, Index, JoinColumn, ManyToOne } from 'typeorm';
import { User } from '../../modules/users/entities/user.entity';
import { BaseEntity } from './base.entity';

/**
 * Basis entitas milik pengguna (D-15). `ON DELETE CASCADE` membuat hard delete D-20
 * cukup lewat `DELETE FROM users`. Akses data wajib lewat `UserScopedService`.
 */
export abstract class UserOwnedEntity extends BaseEntity {
  @Index()
  @Column('uuid')
  userId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user?: User;
}
