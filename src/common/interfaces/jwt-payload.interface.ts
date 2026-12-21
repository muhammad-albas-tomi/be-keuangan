/** Identitas pengguna terautentikasi di `req.user` (diisi `JwtAuthGuard`). */
export interface IJwtPayload {
  id: string;
  email: string;
}

/** Klaim access token (JWT HS256, kontrak §2.1): `sub` = id pengguna. */
export interface IAccessTokenClaims {
  sub: string;
  email: string;
  iat?: number;
  exp?: number;
}
