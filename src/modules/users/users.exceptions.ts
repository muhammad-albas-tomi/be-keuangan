import { UnauthorizedException } from 'src/common/bases/exceptions/templates/unauthorized.exception';

/**
 * Kode error profil/akun (katalog §2.5). Berbeda dari `tokenInvalid`: sesi pengguna sah,
 * hanya konfirmasi sandi yang salah, sehingga FE tidak boleh menjalankan alur refresh/logout.
 */
export const reauthFailed = (): UnauthorizedException =>
  new UnauthorizedException('reauthFailed', 'Password confirmation failed.');
