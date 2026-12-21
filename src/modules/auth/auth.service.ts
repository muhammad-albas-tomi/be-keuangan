import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BaseExceptionResponse } from '../../common/bases/base.response';
import { User } from '../users/entities/user.entity';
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
import { UserProvisioningService } from './provisioning/user-provisioning.service';

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly passwords: PasswordService,
    private readonly provisioning: UserProvisioningService,
  ) {}

  /**
   * `email`/`username` sudah dinormalisasi DTO. Bentrok dicek eksplisit (bisa keduanya sekaligus);
   * pelanggaran unik dari race (23505) dipetakan ke kode yang sama oleh `UserProvisioningService`,
   * yang juga men-seed kategori bawaan dalam transaksi yang sama.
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
    return this.provisioning.provision({
      email: dto.email,
      username: dto.username,
      name: dto.name,
      passwordHash,
    });
  }

  /** Identifier tak dikenal dan sandi salah → `invalidCredentials` yang sama (body dan jalur argon2). */
  async login(dto: LoginAuthDto): Promise<User> {
    const user = await this.users.findOneBy(resolveIdentifier(dto.identifier));
    const valid = await this.passwords.verify(user?.passwordHash, dto.password);
    if (!user || !valid) throw invalidCredentials();
    return user;
  }
}
