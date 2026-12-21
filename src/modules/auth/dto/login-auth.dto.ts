import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class LoginAuthDto {
  @ApiProperty({
    example: 'budi_santoso',
    maxLength: 254,
    description:
      'Email (berisi `@`) atau username; keduanya dibandingkan lowercase.',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @MaxLength(254)
  @IsNotEmpty()
  @IsString()
  identifier: string;

  @ApiProperty({ maxLength: 128, example: 'rahasia-sekali' })
  @MaxLength(128)
  @IsNotEmpty()
  @IsString()
  password: string;
}
