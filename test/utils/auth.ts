import { JwtService } from '@nestjs/jwt';
import {
  IAccessTokenClaims,
  IJwtPayload,
} from 'src/common/interfaces/jwt-payload.interface';

export interface SignAccessTokenOptions {
  /** Detik sampai kedaluwarsa; negatif menghasilkan token yang sudah kedaluwarsa. Default 900. */
  expiresIn?: number;
  /** Override secret (mis. untuk menguji tanda tangan salah). Default `JWT_ACCESS_SECRET`. */
  secret?: string;
}

/**
 * Tanda tangani access token uji dengan klaim yang sama seperti produksi (`{ sub, email }`, HS256).
 * Tidak butuh baris `users`: guard hanya memverifikasi token.
 */
export function signAccessToken(
  user: IJwtPayload,
  options: SignAccessTokenOptions = {},
): string {
  const secret = options.secret ?? process.env.JWT_ACCESS_SECRET;
  if (!secret) {
    throw new Error(
      'JWT_ACCESS_SECRET belum di-set (lihat test/setup-e2e.ts).',
    );
  }
  const claims: IAccessTokenClaims = { sub: user.id, email: user.email };
  return new JwtService().sign(claims, {
    secret,
    algorithm: 'HS256',
    expiresIn: options.expiresIn ?? 900,
  });
}
