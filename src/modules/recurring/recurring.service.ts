import { Injectable, Logger } from '@nestjs/common';
import { BaseExceptionResponse } from 'src/common/bases/base.response';
import { BadRequestException } from 'src/common/bases/exceptions/templates/bad-request.exception';
import { NotFoundException } from 'src/common/bases/exceptions/templates/not-found.exception';
import { UnauthorizedException } from 'src/common/bases/exceptions/templates/unauthorized.exception';
import { UserScopedService } from 'src/common/bases/user-scoped.service';
import { lockUserWrites } from 'src/common/database/user-lock';
import { toLocalDate } from 'src/shared/budget-engine/budget-engine';
import { EntityManager, FindOptionsWhere, IsNull, Not } from 'typeorm';
import { Account } from '../accounts/entities/account.entity';
import { Categories } from '../categories/entities/categories.entity';
import { CategoryKind } from '../categories/enums/kind.enum';
import { TRANSACTION_NOTE_MAX_LENGTH } from '../transactions/entities/transaction.entity';
import { TransactionSource } from '../transactions/enums/transaction-source.enum';
import { TransactionType } from '../transactions/enums/transaction-type.enum';
import { SyncOperation } from '../transactions/interfaces/sync-operation.interface';
import { TransactionWriter } from '../transactions/transaction-writer.service';
import {
  ZonedIsoFormatter,
  zonedIsoFormatter,
} from '../transactions/zoned-iso';
import { User } from '../users/entities/user.entity';
import { CreateRecurringDto } from './dto/create-recurring.dto';
import {
  FilteringRecurringDto,
  RecurringStatusFilter,
} from './dto/filtering-recurring.dto';
import {
  ResponseRecurringRuleDto,
  ResponseRecurringUpcomingDto,
} from './dto/response-recurring.dto';
import { UpdateRecurringDto } from './dto/update-recurring.dto';
import { RecurringRule } from './entities/recurring-rule.entity';
import { RecurringFrequency } from './enums/recurring-frequency.enum';
import { RecurringRuleType } from './enums/recurring-rule-type.enum';
import { GenerateDueResult } from './interfaces/generate-due-result.interface';
import { occurrenceId, startOfLocalDay } from './occurrence';
import {
  accountNotFound,
  categoryNotAllowed,
  categoryNotFound,
  categoryRequired,
  MAX_RECURRING_RULES,
  recurringLimitReached,
  recurringTypeImmutable,
  scheduleFieldInvalid,
  startOnInPast,
} from './recurring.exceptions';
import { RecurringRepository } from './recurring.repository';
import {
  addDays,
  daysBetween,
  firstOccurrenceOnOrAfter,
  LocalDate,
  nextOccurrenceAfter,
  Schedule,
} from './schedule';

/** Kemunculan lebih tua dari hari ini − 31 hari dilewati tanpa dibuat (K-S3-5a). */
export const RECURRING_CATCH_UP_DAYS = 31;
/** Kemunculan yang ditulis maks per aturan per pemanggilan `generateDue` (K-S3-5a). */
export const RECURRING_MAX_OCCURRENCES_PER_RUN = 31;
/** Ukuran halaman aturan jatuh tempo (kursor `id`); aturan tidak dimuat sekaligus. */
const RULE_BATCH_SIZE = 100;
/** `remind` untuk tagihan tetap yang jatuh tempo dalam ≤ 2 hari (F08-3). */
const REMIND_WITHIN_DAYS = 2;

/**
 * `users u` ber-zona yang dikenal tzdata PostgreSQL. `@IsTimeZone()` memvalidasi dengan ICU Node,
 * jadi zona yang lolos API belum tentu bisa dipakai `AT TIME ZONE`. Tanpa beda huruf besar/kecil,
 * sama dengan pencarian zona PostgreSQL. Subquery tak berkorelasi: di-hash sekali per kueri.
 */
const PG_KNOWN_TIME_ZONE = `lower(u."timezone") IN (SELECT lower("name") FROM pg_timezone_names)`;

const STATUS_WHERE: Record<
  RecurringStatusFilter,
  FindOptionsWhere<RecurringRule>
> = {
  [RecurringStatusFilter.ACTIVE]: { pausedAt: IsNull() },
  [RecurringStatusFilter.PAUSED]: { pausedAt: Not(IsNull()) },
  [RecurringStatusFilter.ALL]: {},
};

/** Keadaan akhir field masukan aturan (create, atau nilai lama + patch). */
type RuleFields = Pick<
  RecurringRule,
  | 'name'
  | 'type'
  | 'accountId'
  | 'categoryId'
  | 'amount'
  | 'note'
  | 'frequency'
  | 'dayOfWeek'
  | 'dayOfMonth'
  | 'startOn'
>;

interface DueRule {
  id: string;
  userId: string;
}

interface UnsupportedTimezoneUser {
  id: string;
  timezone: string;
}

/**
 * Transaksi berulang (F08, kontrak S3 §3, §3.1). Penulisan aturan berjalan dalam satu transaksi
 * di bawah `lockUserWrites`, sehingga batas 50 aturan tidak lolos pada balapan dan perubahan
 * aturan tidak bertabrakan dengan worker (`generateDue` memegang kunci yang sama). Jadwal dihitung
 * `schedule.ts` (fungsi murni), bukan engine.
 */
@Injectable()
export class RecurringService extends UserScopedService<RecurringRule> {
  protected override readonly orderableFields: readonly string[] = [
    'createdAt',
    'name',
    'nextRunOn',
  ];

  private readonly logger = new Logger(RecurringService.name);

  constructor(
    private readonly rules: RecurringRepository,
    private readonly writer: TransactionWriter,
  ) {
    super(rules);
  }

  // ── CRUD (#24–#27) ───────────────────────────────────────────────────────────

  async findAll(
    userId: string,
    { status, ...query }: FilteringRecurringDto,
  ): Promise<[ResponseRecurringRuleDto[], number]> {
    const [rules, total] = await this.findAllForUser(
      userId,
      query,
      STATUS_WHERE[status],
    );
    return [rules.map(toDto), total];
  }

  /** `nextRunOn` = kemunculan pertama ≥ `startOn`. */
  async create(
    userId: string,
    dto: CreateRecurringDto,
  ): Promise<ResponseRecurringRuleDto> {
    const rule = await this.rules.manager.transaction(async (manager) => {
      await lockUserWrites(manager, userId);
      const today = await this.today(manager, userId);
      const fields: RuleFields = {
        name: dto.name,
        type: dto.type,
        accountId: dto.accountId,
        categoryId: dto.categoryId ?? null,
        amount: dto.amount,
        note: dto.note ?? null,
        frequency: dto.frequency,
        dayOfWeek: dto.dayOfWeek ?? null,
        dayOfMonth: dto.dayOfMonth ?? null,
        startOn: dto.startOn,
      };

      const errors = [...scheduleErrors(fields), ...categoryErrors(fields)];
      if (fields.startOn < today) errors.push(startOnInPast());
      if (errors.length > 0) throw new BadRequestException(errors);
      await this.assertOwned(manager, userId, fields);

      const count = await manager.countBy(RecurringRule, { userId });
      if (count >= MAX_RECURRING_RULES) throw recurringLimitReached();

      return this.createForUser(
        userId,
        {
          ...fields,
          nextRunOn: firstOccurrenceOnOrAfter(fields, fields.startOn),
          lastRunOn: null,
          pausedAt: null,
          lastError: null,
          createdBy: userId,
        },
        manager,
      );
    });
    return toDto(rule);
  }

  /**
   * Hanya berlaku ke depan (F08-4): field nominal/akun/kategori/catatan tidak mengubah
   * `nextRunOn`; perubahan jadwal menghitungnya ulang dari max(hari ini, `startOn`) setelah
   * `lastRunOn`; jeda mengosongkannya; lanjut mulai hari ini tanpa kemunculan yang terlewat.
   */
  async update(
    userId: string,
    id: string,
    dto: UpdateRecurringDto,
  ): Promise<ResponseRecurringRuleDto> {
    const rule = await this.rules.manager.transaction(async (manager) => {
      await lockUserWrites(manager, userId);
      const rule = await this.findOwned(manager, userId, id);
      const today = await this.today(manager, userId);
      const next: RuleFields = {
        name: dto.name ?? rule.name,
        type: rule.type,
        accountId: dto.accountId ?? rule.accountId,
        categoryId:
          dto.categoryId === undefined ? rule.categoryId : dto.categoryId,
        amount: dto.amount ?? rule.amount,
        note: dto.note === undefined ? rule.note : dto.note,
        frequency: dto.frequency ?? rule.frequency,
        dayOfWeek: dto.dayOfWeek === undefined ? rule.dayOfWeek : dto.dayOfWeek,
        dayOfMonth:
          dto.dayOfMonth === undefined ? rule.dayOfMonth : dto.dayOfMonth,
        startOn: dto.startOn ?? rule.startOn,
      };

      const errors: BaseExceptionResponse[] = [];
      if (dto.type !== undefined && dto.type !== rule.type) {
        errors.push(recurringTypeImmutable());
      }
      errors.push(...scheduleErrors(next), ...categoryErrors(next));
      if (next.startOn !== rule.startOn && next.startOn < today) {
        errors.push(startOnInPast());
      }
      if (errors.length > 0) throw new BadRequestException(errors);
      await this.assertOwned(manager, userId, {
        accountId: next.accountId === rule.accountId ? null : next.accountId,
        categoryId:
          next.categoryId === rule.categoryId ? null : next.categoryId,
      });

      const changes: Partial<RecurringRule> = {
        name: next.name,
        accountId: next.accountId,
        categoryId: next.categoryId,
        amount: next.amount,
        note: next.note,
        frequency: next.frequency,
        dayOfWeek: next.dayOfWeek,
        dayOfMonth: next.dayOfMonth,
        startOn: next.startOn,
        updatedBy: userId,
      };
      const wasPaused = rule.pausedAt !== null;
      const paused = dto.paused ?? wasPaused;
      const scheduleChanged =
        next.frequency !== rule.frequency ||
        next.dayOfWeek !== rule.dayOfWeek ||
        next.dayOfMonth !== rule.dayOfMonth ||
        next.startOn !== rule.startOn;
      if (paused && !wasPaused) {
        changes.pausedAt = new Date();
        changes.nextRunOn = null;
      } else if (!paused && (wasPaused || scheduleChanged)) {
        changes.pausedAt = null;
        changes.nextRunOn = resumeOn(next, today, rule.lastRunOn);
      }

      await manager.update(RecurringRule, { id, userId }, changes);
      return this.findOwned(manager, userId, id);
    });
    return toDto(rule);
  }

  /** Hapus permanen; transaksi yang sudah dibuat worker tidak merujuk aturan dan tetap ada. */
  async remove(userId: string, id: string): Promise<void> {
    const { affected } = await this.rules.manager.delete(RecurringRule, {
      id,
      userId,
    });
    if (!affected) throw notFound();
  }

  // ── Pengingat (#28) ──────────────────────────────────────────────────────────

  /**
   * Satu butir per aturan aktif: kemunculan berikutnya mulai hari ini (atau `nextRunOn` bila
   * lebih lambat) yang jatuh dalam `days` hari (hari ini … hari ini + days − 1), urut `dueOn`
   * lalu `name`. `now` default jam proses (endpoint); langkah worker menyuntikkan jam tick.
   */
  async upcoming(
    userId: string,
    days: number,
    now: Date = new Date(),
  ): Promise<ResponseRecurringUpcomingDto[]> {
    const manager = this.rules.manager;
    const today = await this.today(manager, userId, now);
    const rules = await manager.find(RecurringRule, {
      where: { userId, pausedAt: IsNull() },
      relations: { category: true },
    });

    const items: ResponseRecurringUpcomingDto[] = [];
    for (const rule of rules) {
      const from =
        rule.nextRunOn !== null && rule.nextRunOn > today
          ? rule.nextRunOn
          : today;
      const dueOn = firstOccurrenceOnOrAfter(rule, from);
      const daysUntil = daysBetween(today, dueOn);
      if (daysUntil >= days) continue;

      const isFixedBill =
        rule.type === RecurringRuleType.EXPENSE &&
        rule.category?.kind === CategoryKind.FIXED;
      items.push({
        ruleId: rule.id,
        name: rule.name,
        type: rule.type,
        amount: rule.amount,
        accountId: rule.accountId,
        categoryId: rule.categoryId,
        dueOn,
        daysUntil,
        isFixedBill,
        remind: isFixedBill && daysUntil <= REMIND_WITHIN_DAYS,
      });
    }
    return items.sort((a, b) =>
      a.dueOn === b.dueOn
        ? a.name.localeCompare(b.name)
        : a.dueOn < b.dueOn
          ? -1
          : 1,
    );
  }

  // ── Worker (kontrak S3 §3.1, §7.2) ───────────────────────────────────────────

  /**
   * Langkah worker "transaksi berulang": aturan tidak dijeda dengan `nextRunOn` ≤ tanggal lokal
   * pengguna pada `now` (zona efektif `users.timezone`), berhalaman kursor `id`. Per aturan satu
   * transaksi DB di bawah `lockUserWrites`; kegagalan tak terduga satu aturan di-rollback, dicatat,
   * dan tidak menghentikan aturan lain. Idempoten: id transaksi deterministik (`duplicate`).
   * Pengguna ber-aturan aktif yang zonanya tidak dikenal PostgreSQL dilewati tanpa mengubah
   * aturannya, dicatat `warn` sekali per pemanggilan, dan dihitung di `unsupportedTimezone`.
   */
  async generateDue(now: Date): Promise<GenerateDueResult> {
    const unsupported = await this.unsupportedTimezoneUsers();
    for (const { id, timezone } of unsupported) {
      this.logger.warn(
        `Transaksi berulang dilewati untuk userId=${id}: zona waktu "${timezone}" tidak dikenal PostgreSQL; aturannya tetap tersimpan`,
      );
    }
    const total: GenerateDueResult = {
      rules: 0,
      created: 0,
      skipped: 0,
      failed: 0,
      unsupportedTimezone: unsupported.length,
    };
    let cursor: string | null = null;

    for (;;) {
      const page = await this.dueRules(now, cursor);
      for (const { id, userId } of page) {
        total.rules += 1;
        try {
          const { created, skipped } = await this.runRule(id, userId, now);
          total.created += created;
          total.skipped += skipped;
        } catch (error) {
          total.failed += 1;
          this.logger.error(
            `Transaksi berulang gagal untuk ruleId=${id} userId=${userId}`,
            error instanceof Error ? error.stack : String(error),
          );
        }
      }
      if (page.length < RULE_BATCH_SIZE) return total;
      cursor = page[page.length - 1].id;
    }
  }

  /**
   * Batas atas konstan (tanggal UTC + 14 jam, zona paling timur) membuat indeks parsial
   * `IDX_recurring_rules_nextRunOn_active` terpakai; perbandingan per zona pengguna menyaring sisanya.
   * `CASE` (bukan `AND`, yang urutan evaluasinya tidak dijamin) memastikan `AT TIME ZONE` hanya
   * dievaluasi untuk zona yang dikenal PostgreSQL; zona lain akan menggagalkan seluruh kueri.
   */
  private dueRules(now: Date, cursor: string | null): Promise<DueRule[]> {
    return this.rules.manager.query<DueRule[]>(
      `SELECT r."id", r."userId"
       FROM "recurring_rules" r
       JOIN "users" u ON u."id" = r."userId"
       WHERE r."pausedAt" IS NULL
         AND r."nextRunOn" <= (($1::timestamptz AT TIME ZONE 'UTC') + interval '14 hours')::date
         AND CASE
               WHEN ${PG_KNOWN_TIME_ZONE}
               THEN r."nextRunOn" <= ($1::timestamptz AT TIME ZONE u."timezone")::date
               ELSE false
             END
         AND ($2::uuid IS NULL OR r."id" > $2::uuid)
       ORDER BY r."id"
       LIMIT $3`,
      [now.toISOString(), cursor, RULE_BATCH_SIZE],
    );
  }

  /** Pengguna ber-aturan aktif (tidak dijeda) yang zonanya tidak dikenal PostgreSQL. */
  private unsupportedTimezoneUsers(): Promise<UnsupportedTimezoneUser[]> {
    return this.rules.manager.query<UnsupportedTimezoneUser[]>(
      `SELECT u."id", u."timezone"
       FROM "users" u
       WHERE NOT (${PG_KNOWN_TIME_ZONE})
         AND EXISTS (
           SELECT 1 FROM "recurring_rules" r
           WHERE r."userId" = u."id" AND r."pausedAt" IS NULL
         )
       ORDER BY u."id"`,
    );
  }

  /**
   * Kemunculan jatuh tempo satu aturan, dari `nextRunOn` maju sampai hari ini: yang lebih tua
   * dari hari ini − 31 hari dilewati, sisanya ditulis lewat `TransactionWriter` (maks 31).
   * `created`/`duplicate` → `lastError = null`; `rejected`/`conflict` → `lastError = kode`,
   * kemunculan tidak diulang. Aturan dibaca ulang setelah kunci (bisa dijeda/diubah/dihapus).
   */
  private runRule(
    id: string,
    userId: string,
    now: Date,
  ): Promise<{ created: number; skipped: number }> {
    return this.rules.manager.transaction(async (manager) => {
      await lockUserWrites(manager, userId);
      const rule = await manager.findOneBy(RecurringRule, { id, userId });
      if (!rule || rule.pausedAt !== null || rule.nextRunOn === null) {
        return { created: 0, skipped: 0 };
      }
      const { timezone } = await manager.findOneOrFail(User, {
        select: { id: true, timezone: true },
        where: { id: userId },
      });
      const today = toLocalDate({
        instant: now.toISOString(),
        timeZone: timezone,
      });
      const oldest = addDays(today, -RECURRING_CATCH_UP_DAYS);
      const formatInstant = zonedIsoFormatter(timezone);

      let dueOn = rule.nextRunOn;
      let { lastRunOn, lastError } = rule;
      let created = 0;
      let skipped = 0;
      let written = 0;
      while (dueOn <= today && written < RECURRING_MAX_OCCURRENCES_PER_RUN) {
        if (dueOn >= oldest) {
          const result = await this.writer.apply(
            manager,
            userId,
            occurrenceOperation(rule, dueOn, timezone, formatInstant),
            { origin: 'system' },
          );
          written += 1;
          if (result.status === 'created' || result.status === 'duplicate') {
            if (result.status === 'created') created += 1;
            lastError = null;
          } else {
            skipped += 1;
            lastError = result.errors?.[0]?.code ?? 'conflict';
          }
          lastRunOn = dueOn;
        } else {
          skipped += 1;
        }
        dueOn = nextOccurrenceAfter(rule, dueOn);
      }

      // Setiap kemunculan yang dilewati atau ditulis memajukan `dueOn`; tanpa itu tidak ada perubahan.
      if (dueOn !== rule.nextRunOn) {
        await manager.update(
          RecurringRule,
          { id, userId },
          { nextRunOn: dueOn, lastRunOn, lastError },
        );
      }
      return { created, skipped };
    });
  }

  // ── Bantuan ──────────────────────────────────────────────────────────────────

  private async findOwned(
    manager: EntityManager,
    userId: string,
    id: string,
  ): Promise<RecurringRule> {
    const rule = await manager.findOneBy(RecurringRule, { id, userId });
    if (!rule) throw notFound();
    return rule;
  }

  /**
   * Akun/kategori milik pengguna (anti-IDOR); yang diarsip diterima (A-16). `null` = tidak
   * diperiksa. Berurutan: satu koneksi transaksi.
   */
  private async assertOwned(
    manager: EntityManager,
    userId: string,
    {
      accountId,
      categoryId,
    }: { accountId: string | null; categoryId: string | null },
  ): Promise<void> {
    const errors: BaseExceptionResponse[] = [];
    if (
      accountId !== null &&
      !(await manager.existsBy(Account, { id: accountId, userId }))
    ) {
      errors.push(accountNotFound());
    }
    if (
      categoryId !== null &&
      !(await manager.existsBy(Categories, { id: categoryId, userId }))
    ) {
      errors.push(categoryNotFound());
    }
    if (errors.length > 0) throw new BadRequestException(errors);
  }

  /** Hari ini menurut zona waktu efektif pengguna (D-06) pada `now` (default jam proses). */
  private async today(
    manager: EntityManager,
    userId: string,
    now: Date = new Date(),
  ): Promise<LocalDate> {
    const user = await manager.findOne(User, {
      select: { id: true, timezone: true },
      where: { id: userId },
    });
    if (!user) {
      // Token stateless milik akun yang sudah dihapus (D-20), seperti `GET /me`.
      throw new UnauthorizedException(
        'tokenInvalid',
        'Access token is invalid or expired.',
      );
    }
    return toLocalDate({
      instant: now.toISOString(),
      timeZone: user.timezone,
    });
  }
}

const notFound = () =>
  new NotFoundException('Aturan berulang tidak ditemukan', 'id');

/** weekly ⇔ `dayOfWeek`, monthly ⇔ `dayOfMonth`, daily ⇒ keduanya null (CHECK skema). */
function scheduleErrors({
  frequency,
  dayOfWeek,
  dayOfMonth,
}: Schedule): BaseExceptionResponse[] {
  const errors: BaseExceptionResponse[] = [];
  const weekly = frequency === RecurringFrequency.WEEKLY;
  const monthly = frequency === RecurringFrequency.MONTHLY;
  if (weekly !== (dayOfWeek !== null)) {
    errors.push(
      scheduleFieldInvalid(
        'dayOfWeek',
        weekly
          ? 'Aturan mingguan wajib punya dayOfWeek.'
          : 'dayOfWeek hanya untuk aturan mingguan.',
      ),
    );
  }
  if (monthly !== (dayOfMonth !== null)) {
    errors.push(
      scheduleFieldInvalid(
        'dayOfMonth',
        monthly
          ? 'Aturan bulanan wajib punya dayOfMonth.'
          : 'dayOfMonth hanya untuk aturan bulanan.',
      ),
    );
  }
  return errors;
}

/** expense ⇒ kategori wajib, income ⇒ tanpa kategori (D-29). */
function categoryErrors({
  type,
  categoryId,
}: Pick<RuleFields, 'type' | 'categoryId'>): BaseExceptionResponse[] {
  if (type === RecurringRuleType.EXPENSE && categoryId === null) {
    return [categoryRequired()];
  }
  if (type === RecurringRuleType.INCOME && categoryId !== null) {
    return [categoryNotAllowed()];
  }
  return [];
}

/**
 * `nextRunOn` setelah lanjut atau perubahan jadwal: kemunculan pertama ≥ max(hari ini, `startOn`)
 * yang sudah lewat dari `lastRunOn` (kemunculan yang sudah diproses tidak diulang).
 */
function resumeOn(
  rule: RuleFields,
  today: LocalDate,
  lastRunOn: LocalDate | null,
): LocalDate {
  let from = rule.startOn > today ? rule.startOn : today;
  if (lastRunOn !== null && from <= lastRunOn) from = addDays(lastRunOn, 1);
  return firstOccurrenceOnOrAfter(rule, from);
}

/** Operasi create jalur internal untuk kemunculan `dueOn` (tabel kontrak S3 §3.1). */
function occurrenceOperation(
  rule: RecurringRule,
  dueOn: LocalDate,
  timeZone: string,
  formatInstant: ZonedIsoFormatter,
): SyncOperation {
  const id = occurrenceId(rule.id, dueOn);
  return {
    id,
    clientId: id,
    baseVersion: null,
    data: {
      type:
        rule.type === RecurringRuleType.EXPENSE
          ? TransactionType.EXPENSE
          : TransactionType.INCOME,
      source: TransactionSource.RECURRING,
      accountId: rule.accountId,
      toAccountId: null,
      categoryId: rule.categoryId,
      amount: rule.amount,
      occurredOn: dueOn,
      occurredAt: formatInstant(startOfLocalDay(dueOn, timeZone)),
      note: (rule.note ?? rule.name).slice(0, TRANSACTION_NOTE_MAX_LENGTH),
    },
  };
}

function toDto(rule: RecurringRule): ResponseRecurringRuleDto {
  return {
    id: rule.id,
    name: rule.name,
    type: rule.type,
    accountId: rule.accountId,
    categoryId: rule.categoryId,
    amount: rule.amount,
    note: rule.note,
    frequency: rule.frequency,
    dayOfWeek: rule.dayOfWeek,
    dayOfMonth: rule.dayOfMonth,
    startOn: rule.startOn,
    nextRunOn: rule.nextRunOn,
    lastRunOn: rule.lastRunOn,
    pausedAt: rule.pausedAt,
    lastError: rule.lastError,
    createdAt: rule.createdAt,
    updatedAt: rule.updatedAt,
  };
}
