import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateBy,
  ValidateIf,
} from 'class-validator';
import {
  RECURRING_RULE_NAME_MAX_LENGTH,
  RECURRING_RULE_NOTE_MAX_LENGTH,
} from '../entities/recurring-rule.entity';
import { RECURRING_FREQUENCIES } from '../enums/recurring-frequency.enum';
import { RECURRING_RULE_TYPES } from '../enums/recurring-rule-type.enum';

/*
 * Aturan validasi field aturan berulang (kontrak S3 §3, gaya §3.6 S2), dipakai DTO create dan
 * update. `BaseValidationPipe` hanya mengirim constraint pertama yang gagal; urutan di
 * `applyDecorators` = urutan pemeriksaan. Aturan lintas field (kombinasi jadwal, kategori per
 * tipe, `startOn` ≥ hari ini, kepemilikan akun/kategori) dicek `RecurringService`.
 */

/** Batas bawah `startOn`. Batas "tidak boleh lampau" butuh zona waktu: dicek service. */
export const MIN_START_ON = '2000-01-01';

const LOCAL_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Field opsional: dilewati hanya bila tidak dikirim. Berbeda dengan `@IsOptional()`, `null`
 * tetap divalidasi (dan ditolak) agar tidak sampai ke kolom NOT NULL.
 */
export const IsOmittable = (): PropertyDecorator =>
  ValidateIf((_object: object, value: unknown) => value !== undefined);

/** Field yang boleh `null` (atau tidak dikirim = `null`); nilai lain divalidasi. */
export const IsNullable = (): PropertyDecorator =>
  ValidateIf((_object: object, value: unknown) => value != null);

export const IsRuleName = (): PropertyDecorator =>
  applyDecorators(
    IsNotEmpty(),
    IsString(),
    MaxLength(RECURRING_RULE_NAME_MAX_LENGTH),
    Transform(({ value }: { value: unknown }) =>
      typeof value === 'string' ? value.trim() : value,
    ),
  );

export const IsRuleType = (): PropertyDecorator =>
  applyDecorators(IsNotEmpty(), IsIn(RECURRING_RULE_TYPES));

export const IsRuleFrequency = (): PropertyDecorator =>
  applyDecorators(IsNotEmpty(), IsIn(RECURRING_FREQUENCIES));

export const IsEntityId = (): PropertyDecorator =>
  applyDecorators(IsNotEmpty(), IsUUID());

/** Rupiah bulat 1..MAX_SAFE_INTEGER (D-13). */
export const IsRuleAmount = (): PropertyDecorator =>
  applyDecorators(IsNotEmpty(), IsInt(), Min(1), Max(Number.MAX_SAFE_INTEGER));

/** String ≤ 200 setelah trim; string kosong menjadi `null`. */
export const IsRuleNote = (): PropertyDecorator =>
  applyDecorators(
    Transform(({ value }: { value: unknown }) => {
      if (typeof value !== 'string') return value;
      const trimmed = value.trim();
      return trimmed === '' ? null : trimmed;
    }),
    IsNullable(),
    IsString(),
    MaxLength(RECURRING_RULE_NOTE_MAX_LENGTH),
  );

/** Bilangan bulat `min..max` atau `null` (kombinasi dengan `frequency` dicek service). */
export const IsScheduleDay = (min: number, max: number): PropertyDecorator =>
  applyDecorators(IsNullable(), IsInt(), Min(min), Max(max));

/** `YYYY-MM-DD` kalender valid, ≥ 2000-01-01. */
export const IsStartOn = (): PropertyDecorator =>
  applyDecorators(
    IsNotEmpty(),
    IsDateString({ strict: true, strictSeparator: true }),
    Matches(LOCAL_DATE_PATTERN, {
      message: 'startOn harus berformat YYYY-MM-DD',
    }),
    ValidateBy({
      name: 'minDate',
      validator: {
        validate: (value: unknown) =>
          typeof value === 'string' && value >= MIN_START_ON,
        defaultMessage: () => `tanggal tidak boleh sebelum ${MIN_START_ON}`,
      },
    }),
  );
