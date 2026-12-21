import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import { BaseExceptionResponse } from '../../common/bases/base.response';
import {
  User,
  USERS_EMAIL_UNIQUE,
  USERS_USERNAME_UNIQUE,
} from '../users/entities/user.entity';
import {
  conflict,
  emailTaken,
  invalidCredentials,
  usernameTaken,
} from './auth.exceptions';
import { LoginAuthDto } from './dto/login-auth.dto';
import { RegisterAuthDto } from './dto/register-auth.dto';
import { resolveIdentifier } from './identifier';
import { PasswordService } from './password/password.service';

const UNIQUE_VIOLATION = '23505';
const CONFLICT_BY_CONSTRAINT: Record<string, () => BaseExceptionResponse> = {
  [USERS_EMAIL_UNIQUE]: emailTaken,
  [USERS_USERNAME_UNIQUE]: usernameTaken,
};

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly passwords: PasswordService,
  ) {}

  /**
   * `email`/`username` sudah dinormalisasi DTO. Bentrok dicek eksplisit (bisa keduanya sekaligus);
   * pelanggaran unik dari race (23505) dipetakan ke kode yang sama lewat nama constraint.
   * `timezone`/`periodStartDay` memakai default DB.
   */
  async register(dto: RegisterAuthDto): Promise<User> {
    const existing = await this.users.find({
      select: { email: true, username: true },
      where: [{ email: dto.email }, { username: dto.username }],
      withDeleted: true,
    });
    const conflicts: BaseExceptionResponse[] = [];
    if (existing.some((user) => user.email === dto.email)) {
      conflicts.push(emailTaken());
    }
    if (existing.some((user) => user.username === dto.username)) {
      conflicts.push(usernameTaken());
    }
    if (conflicts.length > 0) throw conflict(conflicts);

    const passwordHash = await this.passwords.hash(dto.password);
    try {
      return await this.users.save(
        this.users.create({
          email: dto.email,
          username: dto.username,
          name: dto.name,
          passwordHash,
        }),
      );
    } catch (error) {
      const taken = uniqueConflictOf(error);
      if (taken) throw conflict([taken]);
      throw error;
    }
  }

  /** Identifier tak dikenal dan sandi salah → `invalidCredentials` yang sama (body dan jalur argon2). */
  async login(dto: LoginAuthDto): Promise<User> {
    const user = await this.users.findOneBy(resolveIdentifier(dto.identifier));
    const valid = await this.passwords.verify(user?.passwordHash, dto.password);
    if (!user || !valid) throw invalidCredentials();
    return user;
  }
}

function uniqueConflictOf(error: unknown): BaseExceptionResponse | undefined {
  if (!(error instanceof QueryFailedError)) return undefined;
  const { code, constraint } = error.driverError as {
    code?: string;
    constraint?: string;
  };
  return code === UNIQUE_VIOLATION && constraint
    ? CONFLICT_BY_CONSTRAINT[constraint]?.()
    : undefined;
}
