import { Injectable } from '@nestjs/common';
import { hash, verify, type Options } from '@node-rs/argon2';
import { randomBytes } from 'node:crypto';

/**
 * argon2id, parameter minimum OWASP (m = 19 MiB, t = 2, p = 1).
 * `Algorithm` adalah `const enum` (tidak bisa dipakai sebagai nilai dengan `isolatedModules`): 2 = Argon2id.
 */
const ARGON2_OPTIONS: Options = {
  algorithm: 2,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
};

@Injectable()
export class PasswordService {
  private dummyHash?: Promise<string>;

  hash(password: string): Promise<string> {
    return hash(password, ARGON2_OPTIONS);
  }

  /**
   * `true` hanya bila `password` cocok dengan `passwordHash`. Tanpa hash (pengguna tidak ditemukan)
   * tetap menjalankan satu verifikasi argon2 terhadap hash tiruan, supaya waktu respons tidak
   * membedakan identifier tak dikenal dari sandi salah. Hash rusak → `false`, bukan error.
   */
  async verify(
    passwordHash: string | null | undefined,
    password: string,
  ): Promise<boolean> {
    if (!passwordHash) {
      await this.safeVerify(await this.getDummyHash(), password);
      return false;
    }
    return this.safeVerify(passwordHash, password);
  }

  private async safeVerify(
    passwordHash: string,
    password: string,
  ): Promise<boolean> {
    try {
      return await verify(passwordHash, password);
    } catch {
      return false;
    }
  }

  private getDummyHash(): Promise<string> {
    this.dummyHash ??= this.hash(randomBytes(32).toString('base64url'));
    return this.dummyHash;
  }
}
