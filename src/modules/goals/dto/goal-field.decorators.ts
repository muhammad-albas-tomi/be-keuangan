import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateBy,
  ValidateIf,
} from 'class-validator';
import { GOAL_NAME_MAX_LENGTH } from '../entities/goal.entity';
import { GOAL_TYPES } from '../enums/goal-type.enum';

/*
 * Aturan validasi field target (kontrak §3.6), dipakai DTO create dan update.
 * `BaseValidationPipe` hanya mengirim constraint pertama yang gagal; urutan di `applyDecorators`
 * = urutan pemeriksaan, jadi `isNotEmpty` (kosong/null) didahulukan, lalu tipe, lalu batas.
 */

/** Batas bawah `deadline` (§3.6). Batas "tidak boleh lampau" butuh zona waktu: dicek service. */
export const MIN_GOAL_DEADLINE = '2000-01-01';

const LOCAL_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export const IsGoalName = (): PropertyDecorator =>
  applyDecorators(
    IsNotEmpty(),
    IsString(),
    MaxLength(GOAL_NAME_MAX_LENGTH),
    Transform(({ value }: { value: unknown }) =>
      typeof value === 'string' ? value.trim() : value,
    ),
  );

export const IsGoalType = (): PropertyDecorator =>
  applyDecorators(IsNotEmpty(), IsIn(GOAL_TYPES));

/** Rupiah bulat 1..MAX_SAFE_INTEGER (D-13). */
export const IsTargetAmount = (): PropertyDecorator =>
  applyDecorators(IsNotEmpty(), IsInt(), Min(1), Max(Number.MAX_SAFE_INTEGER));

/** Rupiah bulat 0..MAX_SAFE_INTEGER. Aturan khusus `spending_cap` (harus 0) dicek service. */
export const IsSavedAmount = (): PropertyDecorator =>
  applyDecorators(IsNotEmpty(), IsInt(), Min(0), Max(Number.MAX_SAFE_INTEGER));

/** `YYYY-MM-DD` kalender valid, ≥ 2000-01-01; `null`/absen dilewati (aturan per tipe dicek service). */
export const IsGoalDeadline = (): PropertyDecorator =>
  applyDecorators(
    ValidateIf((_object: object, value: unknown) => value != null),
    IsDateString({ strict: true, strictSeparator: true }),
    Matches(LOCAL_DATE_PATTERN, {
      message: 'deadline harus berformat YYYY-MM-DD',
    }),
    ValidateBy({
      name: 'minDate',
      validator: {
        validate: (value: unknown) =>
          typeof value === 'string' && value >= MIN_GOAL_DEADLINE,
        defaultMessage: () =>
          `tanggal tidak boleh sebelum ${MIN_GOAL_DEADLINE}`,
      },
    }),
  );

/**
 * Field PATCH/POST opsional: dilewati hanya bila tidak dikirim. Berbeda dengan `@IsOptional()`,
 * `null` tetap divalidasi (dan ditolak) agar tidak sampai ke kolom NOT NULL.
 */
export const IsOmittable = (): PropertyDecorator =>
  ValidateIf((_object: object, value: unknown) => value !== undefined);
