import { applyDecorators } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsDefined, IsInt, Max, Min } from 'class-validator';
import { NotificationSettings } from '../interfaces/notification-settings.interface';

/*
 * `BaseValidationPipe` tidak memakai konversi implisit, jadi `"false"`, `0`, atau `"20"` tetap
 * string/angka mentah dan ditolak `isBoolean`/`isInt`. Urutan di `applyDecorators` = urutan
 * pemeriksaan; hanya constraint pertama yang gagal yang dilaporkan.
 */
const IsSettingFlag = (): PropertyDecorator =>
  applyDecorators(IsDefined(), IsBoolean());

/**
 * Body `PUT /me/notification-settings` (kontrak S4 §2 #32): `NotificationSettings` lengkap, semua
 * field wajib. Properti lain → 400 `whitelistValidation`.
 */
export class UpdateNotificationSettingsDto implements NotificationSettings {
  @ApiProperty({ description: 'Peringatan saat pemakaian hari ini ≥ 80%' })
  @IsSettingFlag()
  limit80: boolean;

  @ApiProperty({ description: 'Peringatan saat pemakaian hari ini > 100%' })
  @IsSettingFlag()
  limit100: boolean;

  @ApiProperty({ description: 'Ringkasan malam' })
  @IsSettingFlag()
  dailySummary: boolean;

  @ApiProperty({
    description: 'Jam lokal ringkasan malam, bilangan bulat',
    minimum: 0,
    maximum: 23,
    example: 20,
  })
  @applyDecorators(IsDefined(), IsInt(), Min(0), Max(23))
  summaryHour: number;

  @ApiProperty({ description: 'Pengingat tagihan tetap ≤ 2 hari' })
  @IsSettingFlag()
  billReminder: boolean;
}
