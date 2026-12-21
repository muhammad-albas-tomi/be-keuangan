import { ApiProperty } from '@nestjs/swagger';
import { ResponseUserDto } from '../../users/dto/response-user.dto';

/** `AuthSessionDto` kontrak §2.2. Refresh token tidak pernah ada di body (hanya cookie HttpOnly). */
export class ResponseAuthSessionDto {
  @ApiProperty({ description: 'JWT HS256 `{ sub, email, iat, exp }`' })
  accessToken: string;

  @ApiProperty({ example: 900, description: 'Umur access token (detik).' })
  expiresIn: number;

  @ApiProperty({ type: ResponseUserDto })
  user: ResponseUserDto;
}
