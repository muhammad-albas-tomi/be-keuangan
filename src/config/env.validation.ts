import { plainToInstance, Transform } from 'class-transformer';
import {
  IsBoolean,
  IsDefined,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  MinLength,
  validateSync,
} from 'class-validator';

/** Nilai `trust proxy` Express: boolean, jumlah hop, atau daftar IP/subnet. */
export type TrustProxy = boolean | number | string;

type RawValue = { value: unknown };

/** String kosong di `.env` (`KEY=`) dianggap tidak diisi agar nilai default berlaku. */
const blankToUndefined = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const toInt = ({ value }: RawValue): unknown => {
  const v = blankToUndefined(value);
  return typeof v === 'string' && /^-?\d+$/.test(v.trim()) ? Number(v) : v;
};

const toBoolean = ({ value }: RawValue): unknown => {
  const v = blankToUndefined(value);
  if (v === 'true') return true;
  if (v === 'false') return false;
  return v;
};

const toTrustProxy = ({ value }: RawValue): unknown => {
  const v = toBoolean({ value });
  if (typeof v === 'string' && /^\d+$/.test(v.trim())) return Number(v);
  return typeof v === 'string' ? v.trim() : v;
};

const toOriginList = ({ value }: RawValue): unknown =>
  typeof value === 'string'
    ? value
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean)
    : value;

/** `scheme://host[:port]` tanpa path/trailing slash, sesuai header `Origin`. */
const ORIGIN_PATTERN = /^https?:\/\/[^/\s]+$/;

/**
 * Variabel environment yang divalidasi saat boot (`ConfigModule.validate`).
 * Nilai hasil validasi (sudah bertipe) dibaca lewat
 * `ConfigService<EnvironmentVariables, true>.get(key, { infer: true })`.
 *
 * Dekorator dievaluasi dari yang terdekat ke properti; cek tipe diletakkan paling bawah
 * dan `stopAtFirstError` dipakai, jadi tiap variabel hanya melaporkan pesan pertama yang relevan.
 */
export class EnvironmentVariables {
  @Transform(toInt)
  @Min(1, { message: 'minimal 1' })
  @Max(65535, { message: 'maksimal 65535' })
  @IsInt({ message: 'harus bilangan bulat' })
  PORT: number = 3001;

  @Transform(toOriginList)
  @Matches(ORIGIN_PATTERN, {
    each: true,
    message:
      'setiap origin harus berbentuk scheme://host[:port] tanpa path/trailing slash, dipisah koma',
  })
  CORS_ORIGINS: string[] = [];

  @Transform(({ value }: RawValue) => blankToUndefined(value))
  @MinLength(32, {
    message:
      'minimal 32 karakter (string acak, mis. `openssl rand -base64 48`)',
  })
  @IsString({
    message:
      'wajib diisi (string acak minimal 32 karakter, mis. `openssl rand -base64 48`)',
  })
  JWT_ACCESS_SECRET!: string;

  @Transform(toInt)
  @Min(60, { message: 'minimal 60 detik' })
  @Max(86400, { message: 'maksimal 86400 detik' })
  @IsInt({ message: 'harus bilangan bulat (detik)' })
  JWT_ACCESS_TTL_SECONDS: number = 900;

  @Transform(toInt)
  @Min(1, { message: 'minimal 1 hari' })
  @Max(365, { message: 'maksimal 365 hari' })
  @IsInt({ message: 'harus bilangan bulat (hari)' })
  REFRESH_TOKEN_TTL_DAYS: number = 30;

  @Transform(toBoolean)
  @IsBoolean({ message: 'harus `true` atau `false`' })
  AUTH_COOKIE_SECURE: boolean = true;

  @Transform(toTrustProxy)
  @IsDefined({ message: 'harus `true`, `false`, jumlah hop, atau daftar IP' })
  TRUST_PROXY: TrustProxy = false;

  @Transform(toInt)
  @Min(1, { message: 'minimal 1' })
  @IsInt({ message: 'harus bilangan bulat' })
  THROTTLE_AUTH_LIMIT: number = 10;

  @Transform(toInt)
  @Min(1, { message: 'minimal 1 detik' })
  @IsInt({ message: 'harus bilangan bulat (detik)' })
  THROTTLE_AUTH_TTL_SECONDS: number = 60;

  @Transform(toInt)
  @IsOptional()
  @IsInt({ message: 'harus bilangan bulat' })
  DATABASE_PORT?: number;

  /** Worker terjadwal (`JobsModule`, K-S3-1a). `false` mematikan tick cron; `run(now)` tetap bisa dipanggil langsung. */
  @Transform(toBoolean)
  @IsBoolean({ message: 'harus `true` atau `false`' })
  SCHEDULER_ENABLED: boolean = true;
}

/**
 * Dipasang di `ConfigModule.forRoot({ validate })`. Melempar `Error` berisi daftar
 * variabel yang salah (tanpa menampilkan nilainya, karena bisa berupa secret).
 */
export function validateEnv(
  config: Record<string, unknown>,
): EnvironmentVariables {
  const env = plainToInstance(EnvironmentVariables, config, {
    exposeUnsetFields: false,
  });
  const errors = validateSync(env, {
    skipMissingProperties: false,
    stopAtFirstError: true,
  });

  if (errors.length > 0) {
    const lines = errors.map((error) => {
      const messages = Object.values(error.constraints ?? {}).join('; ');
      return `  - ${error.property}: ${messages}`;
    });
    throw new Error(
      [
        'Konfigurasi environment tidak valid (lihat .env.example):',
        ...lines,
      ].join('\n'),
    );
  }

  return env;
}
