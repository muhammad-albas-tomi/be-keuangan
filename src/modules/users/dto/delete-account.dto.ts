import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

/**
 * Body `DELETE /me` (kontrak §2.3 #7, §2.4): konfirmasi ulang sandi (D-20, D-25).
 * Sandi tidak di-trim dan tidak diperiksa panjang minimumnya (sama seperti login).
 */
export class DeleteAccountDto {
  @ApiProperty({
    maxLength: 128,
    example: 'rahasia-sekali',
    description: 'Sandi akun saat ini, untuk konfirmasi penghapusan permanen.',
  })
  @MaxLength(128)
  @IsNotEmpty()
  @IsString()
  password: string;
}
