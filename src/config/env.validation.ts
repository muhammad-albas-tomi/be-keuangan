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
  ValidateIf,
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

const toTrimmedString = ({ value }: RawValue): unknown => {
  const v = blankToUndefined(value);
  return typeof v === 'string' ? v.trim() : v;
};

/** Kunci VAPID base64url keluaran `web-push generate-vapid-keys`: titik P-256 65 byte, skalar 32 byte. */
const VAPID_PUBLIC_KEY_PATTERN = /^[A-Za-z0-9_-]{87}=?$/;
const VAPID_PRIVATE_KEY_PATTERN = /^[A-Za-z0-9_-]{43}=?$/;
/** Kontak VAPID (RFC 8292 §2.1): `mailto:` atau URL `https:`. */
const VAPID_SUBJECT_PATTERN = /^(mailto:|https:\/\/)\S+$/;

/**
 * Web Push (kontrak S4 §10): ketiga `VAPID_*` diisi bersama atau dikosongkan bersama. Begitu salah
 * satu terisi, ketiganya divalidasi (yang kosong → "wajib diisi"); semuanya kosong = Web Push mati.
 */
const vapidConfigured = (env: EnvironmentVariables): boolean =>
  env.VAPID_PUBLIC_KEY !== undefined ||
  env.VAPID_PRIVATE_KEY !== undefined ||
  env.VAPID_SUBJECT !== undefined;

const VAPID_REQUIRED_MESSAGE =
  'wajib diisi bila salah satu VAPID_* diisi (ketiganya diisi bersama atau dikosongkan bersama)';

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

  /** Kunci publik VAPID (base64url); diberikan ke klien lewat `GET /push/config`. */
  @Transform(toTrimmedString)
  @ValidateIf(vapidConfigured)
  @Matches(VAPID_PUBLIC_KEY_PATTERN, {
    message:
      'harus kunci publik base64url 87 karakter (`web-push generate-vapid-keys`)',
  })
  @IsString({ message: VAPID_REQUIRED_MESSAGE })
  VAPID_PUBLIC_KEY?: string;

  /** RAHASIA: kunci privat VAPID. Pesan validasi tidak pernah memuat nilainya. */
  @Transform(toTrimmedString)
  @ValidateIf(vapidConfigured)
  @Matches(VAPID_PRIVATE_KEY_PATTERN, {
    message:
      'harus kunci privat base64url 43 karakter (`web-push generate-vapid-keys`)',
  })
  @IsString({ message: VAPID_REQUIRED_MESSAGE })
  VAPID_PRIVATE_KEY?: string;

  /** Kontak pemilik server untuk layanan push: `mailto:` atau `https:`. */
  @Transform(toTrimmedString)
  @ValidateIf(vapidConfigured)
  @Matches(VAPID_SUBJECT_PATTERN, {
    message: 'harus diawali `mailto:` atau `https://`',
  })
  @IsString({ message: VAPID_REQUIRED_MESSAGE })
  VAPID_SUBJECT?: string;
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
