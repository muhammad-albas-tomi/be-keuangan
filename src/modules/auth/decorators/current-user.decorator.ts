import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { Request } from 'express';
import { IJwtPayload } from '../../../common/interfaces/jwt-payload.interface';

/**
 * Mengambil `req.user` yang diisi `JwtAuthGuard`: `@CurrentUser() user` atau `@CurrentUser('id') userId`.
 * Fail-closed: tanpa guard, `req.user` kosong → error 500, bukan `undefined` yang bisa
 * membuat query tanpa filter `userId` (D-15).
 */
export const CurrentUser = createParamDecorator(
  (field: keyof IJwtPayload | undefined, context: ExecutionContext) => {
    const user = context.switchToHttp().getRequest<Request>().user;
    if (!user) {
      throw new Error(
        '@CurrentUser() dipakai pada rute tanpa JwtAuthGuard (req.user kosong).',
      );
    }
    return field ? user[field] : user;
  },
);
