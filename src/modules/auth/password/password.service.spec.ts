import { PasswordService } from './password.service';

describe('PasswordService', () => {
  const service = new PasswordService();

  it('hash argon2id (m=19456, t=2, p=1) dan verifikasi sandi yang benar', async () => {
    const passwordHash = await service.hash('rahasia-sekali');

    expect(passwordHash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    await expect(service.verify(passwordHash, 'rahasia-sekali')).resolves.toBe(
      true,
    );
    await expect(service.verify(passwordHash, 'Rahasia-sekali')).resolves.toBe(
      false,
    );
  });

  it('hash tidak ada (pengguna tak dikenal) atau rusak → false, bukan error', async () => {
    await expect(service.verify(undefined, 'apa saja')).resolves.toBe(false);
    await expect(service.verify(null, 'apa saja')).resolves.toBe(false);
    await expect(
      service.verify('!unusable-test-password-hash', 'apa saja'),
    ).resolves.toBe(false);
  });
});
