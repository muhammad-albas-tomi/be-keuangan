import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';
import {
  IsUsername,
  USERNAME_PATTERN,
} from '../../../common/validators/username.validator';
import { normalizeEmail } from '../identifier';

type RawValue = { value: unknown };
const toEmail = ({ value }: RawValue): unknown =>
  typeof value === 'string' ? normalizeEmail(value) : value;
const trim = ({ value }: RawValue): unknown =>
  typeof value === 'string' ? value.trim() : value;

// Dekorator validasi dievaluasi dari yang terdekat ke properti: cek tipe paling bawah
// supaya error pertama untuk nilai bertipe salah adalah cek tipenya (§2.4).
export class RegisterAuthDto {
  @ApiProperty({ example: 'budi@example.com', maxLength: 254 })
  @Transform(toEmail)
  @MaxLength(254)
  @IsEmail()
  email: string;

  @ApiProperty({
    example: 'budi_santoso',
    pattern: USERNAME_PATTERN.source,
    description: 'Di-trim lalu di-lowercase sebelum divalidasi dan disimpan.',
  })
  @IsUsername()
  username: string;

  @ApiProperty({ minLength: 8, maxLength: 128, example: 'rahasia-sekali' })
  @MinLength(8)
  @MaxLength(128)
  @IsString()
  password: string;

  @ApiProperty({ minLength: 1, maxLength: 100, example: 'Budi Santoso' })
  @Transform(trim)
  @MinLength(1)
  @MaxLength(100)
  @IsString()
  name: string;
}
