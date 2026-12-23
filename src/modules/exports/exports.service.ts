import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { Writable } from 'node:stream';
import { UnauthorizedException } from 'src/common/bases/exceptions/templates/unauthorized.exception';
import {
  periodFor,
  toLocalDate,
  type LocalDate,
} from 'src/shared/budget-engine/budget-engine';
import {
  DataSource,
  LessThanOrEqual,
  MoreThanOrEqual,
  QueryRunner,
} from 'typeorm';
import { tooManyRequests } from '../auth/auth.exceptions';
import { Budget } from '../budgets/entities/budget.entity';
import { TransactionSource } from '../transactions/enums/transaction-source.enum';
import { TransactionType } from '../transactions/enums/transaction-type.enum';
import { addDays } from '../transactions/transaction-rules';
import { zonedIsoFormatter } from '../transactions/zoned-iso';
import { User } from '../users/entities/user.entity';
import { FilteringExportsDto } from './dto/filtering-exports.dto';
import { dateRangeInvalid, exportTooLarge } from './exports.exceptions';
import {
  DEFAULT_EXPORT_LIMITS,
  EXPORT_LIMITS,
  type ExportLimits,
} from './interfaces/export-limits.interface';
import { transactionCsvHeader, transactionCsvLine } from './transactions-csv';

/** Rentang ekspor yang sudah lolos validasi, inklusif. */
export interface ExportRange {
  from: LocalDate;
  to: LocalDate;
}

interface PageRow {
  id: string;
  occurredOn: string;
  occurredAt: Date;
  /** `occurredAt` sebagai teks Postgres (presisi mikrodetik) untuk kursor keyset. */
  occurredAtKey: string;
  type: TransactionType;
  source: TransactionSource;
  amount: string;
  note: string | null;
  accountName: string | null;
  toAccountName: string | null;
  categoryName: string | null;
}

const RANGE_FILTER = `t."userId" = $1
  AND t."deletedAt" IS NULL
  AND t."occurredOn" >= $2::date
  AND t."occurredOn" <= $3::date`;

/** Jumlah baris dibatasi `maxRows + 1`: cukup untuk memutuskan `exportTooLarge` tanpa menghitung semua. */
const COUNT_SQL = `SELECT count(*)::int AS "count"
  FROM (SELECT 1 FROM "transactions" t WHERE ${RANGE_FILTER} LIMIT $4) capped`;

/**
 * Satu halaman keyset urut `(occurredOn, occurredAt, id)`. Nama akun/kategori di-join dengan
 * `userId` yang sama (tidak pernah membaca nama milik pengguna lain); kategori/akun diarsip
 * tetap tampil. `occurredOn >= $5` redundan dengan kursor baris, hanya agar indeks
 * `(userId, occurredOn)` dipakai.
 */
const pageSql = (withCursor: boolean) => `SELECT
    t."id",
    t."occurredOn"::text AS "occurredOn",
    t."occurredAt",
    t."occurredAt"::text AS "occurredAtKey",
    t."type",
    t."source",
    t."amount"::text AS "amount",
    t."note",
    a."name" AS "accountName",
    ta."name" AS "toAccountName",
    c."name" AS "categoryName"
  FROM "transactions" t
  LEFT JOIN "accounts" a ON a."id" = t."accountId" AND a."userId" = t."userId"
  LEFT JOIN "accounts" ta ON ta."id" = t."toAccountId" AND ta."userId" = t."userId"
  LEFT JOIN "categories" c ON c."id" = t."categoryId" AND c."userId" = t."userId"
  WHERE ${RANGE_FILTER}
  ${
    withCursor
      ? `AND t."occurredOn" >= $5::date
  AND (t."occurredOn", t."occurredAt", t."id") > ($5::date, $6::timestamptz, $7::uuid)`
      : ''
  }
  ORDER BY t."occurredOn" ASC, t."occurredAt" ASC, t."id" ASC
  LIMIT $4`;

/**
 * Ekspor transaksi ke CSV (F10-6, kontrak S4 §6 #40). Semua baca berjalan di satu transaksi
 * `REPEATABLE READ READ ONLY` pada satu koneksi, jadi hitungan batas dan setiap halaman melihat
 * snapshot data yang sama walau pengguna menyinkronkan transaksi selama unduhan. Baris dialirkan
 * per halaman keyset dengan menghormati backpressure; klien putus → halaman berikutnya tidak dibaca;
 * klien yang berhenti membaca lebih dari `drainTimeoutMs` per potong → respons diputus. Koneksi
 * selalu dikembalikan ke pool.
 */
@Injectable()
export class ExportsService {
  private readonly logger = new Logger(ExportsService.name);
  private readonly limits: ExportLimits;
  /** Ekspor yang sedang memegang slot di proses ini: total dan per akun (entri dihapus saat 0). */
  private running = 0;
  private readonly runningByUser = new Map<string, number>();

  constructor(
    private readonly dataSource: DataSource,
    @Optional() @Inject(EXPORT_LIMITS) limits?: ExportLimits,
  ) {
    this.limits = limits ?? DEFAULT_EXPORT_LIMITS;
  }

  /**
   * Validasi rentang dan batas baris SEBELUM `open` dipanggil (error = respons JSON 400 biasa).
   * `open` memasang header lalu mengembalikan tujuan tulis; setelah itu error apa pun (termasuk
   * rollback/release yang gagal) tidak bisa lagi menjadi JSON, jadi dicatat dan respons diputus
   * (unduhan terpotong, bukan berkas "lengkap"), tanpa diteruskan ke filter error.
   *
   * Batas serentak (kontrak §6, D-67): slot diambil sebelum koneksi DB dibuka; penuh → 429
   * `tooManyRequests` tanpa antre. Slot dilepas di `finally`, setelah koneksi kembali ke pool, pada
   * semua jalur (selesai, 400, `connect()` gagal, galat, klien putus atau macet). Respons yang
   * lengkap baru diakhiri sesudahnya, jadi klien yang menunggu akhir unduhan bisa langsung
   * mengekspor lagi tanpa 429.
   */
  async exportTransactions(
    userId: string,
    query: FilteringExportsDto,
    open: (range: ExportRange) => Writable,
  ): Promise<void> {
    const user = await this.loadUser(userId);
    const range = await this.resolveRange(userId, user, query);

    const opened: { out?: Writable } = {};
    let complete = false;
    this.takeSlot(userId);
    try {
      complete = await this.stream(userId, user.timezone, range, () => {
        opened.out = open(range);
        return opened.out;
      });
    } catch (error) {
      if (!opened.out) throw error;
      this.logger.error(
        `Ekspor CSV ${range.from}..${range.to} gagal setelah header terkirim; respons diputus`,
        error instanceof Error ? error.stack : String(error),
      );
      opened.out.destroy();
    } finally {
      this.freeSlot(userId);
    }
    // Klien bisa putus selama rollback/release; `end()` pada respons yang sudah diputus tidak perlu.
    if (complete && !opened.out!.destroyed) opened.out!.end();
  }

  /**
   * Cek dan ambil slot dalam satu langkah sinkron (tanpa `await`), sehingga dua permintaan
   * serentak tidak bisa sama-sama lolos.
   */
  private takeSlot(userId: string): void {
    const mine = this.runningByUser.get(userId) ?? 0;
    if (
      mine >= this.limits.maxConcurrentPerUser ||
      this.running >= this.limits.maxConcurrentTotal
    ) {
      throw tooManyRequests();
    }
    this.runningByUser.set(userId, mine + 1);
    this.running += 1;
  }

  private freeSlot(userId: string): void {
    this.running -= 1;
    // `takeSlot` yang berhasil selalu mendahului, jadi entrinya ada.
    const mine = this.runningByUser.get(userId)! - 1;
    if (mine > 0) this.runningByUser.set(userId, mine);
    else this.runningByUser.delete(userId);
  }

  /** `true` = semua baris tertulis; pemanggil mengakhiri respons setelah slot dilepas. */
  private async stream(
    userId: string,
    timeZone: string,
    range: ExportRange,
    open: () => Writable,
  ): Promise<boolean> {
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    try {
      await runner.startTransaction('REPEATABLE READ');
      await runner.query('SET TRANSACTION READ ONLY');
      const [{ count }] = (await runner.query(COUNT_SQL, [
        userId,
        range.from,
        range.to,
        this.limits.maxRows + 1,
      ])) as { count: number }[];
      if (count > this.limits.maxRows) {
        throw exportTooLarge(this.limits.maxRows);
      }

      return await this.writeRows(runner, userId, range, timeZone, open());
    } finally {
      await closeRunner(runner);
    }
  }

  private async writeRows(
    runner: QueryRunner,
    userId: string,
    range: ExportRange,
    timeZone: string,
    out: Writable,
  ): Promise<boolean> {
    let closed = false;
    out.once('close', () => {
      closed = true;
    });
    const formatInstant = zonedIsoFormatter(timeZone);
    /** `false` = berhenti: klien putus, atau macet melewati `drainTimeoutMs` (respons diputus). */
    const send = async (chunk: string): Promise<boolean> => {
      const { drainTimeoutMs } = this.limits;
      const outcome = await writeChunk(out, chunk, drainTimeoutMs);
      if (outcome === 'stalled') {
        this.logger.warn(
          `Ekspor CSV ${range.from}..${range.to} diputus: klien tidak membaca selama ${drainTimeoutMs} ms`,
        );
        out.destroy();
      }
      return outcome === 'written';
    };

    if (!(await send(transactionCsvHeader()))) return false;

    let cursor: PageRow | null = null;
    for (;;) {
      // `close` dipancarkan di tick berikutnya; `destroyed` menangkap pemutusan yang baru terjadi.
      if (closed || out.destroyed) return false;
      const params: unknown[] = [
        userId,
        range.from,
        range.to,
        this.limits.pageSize,
      ];
      if (cursor) {
        params.push(cursor.occurredOn, cursor.occurredAtKey, cursor.id);
      }
      const rows = (await runner.query(
        pageSql(cursor !== null),
        params,
      )) as PageRow[];
      if (rows.length === 0) break;

      const chunk = rows
        .map((row) =>
          transactionCsvLine({
            id: row.id,
            occurredOn: row.occurredOn,
            occurredAt: formatInstant(row.occurredAt),
            type: row.type,
            source: row.source,
            accountName: row.accountName ?? '',
            toAccountName: row.toAccountName,
            categoryName: row.categoryName,
            amount: row.amount,
            note: row.note,
          }),
        )
        .join('');
      if (!(await send(chunk))) return false;
      if (rows.length < this.limits.pageSize) break;
      cursor = rows[rows.length - 1];
    }
    return true;
  }

  /**
   * Batas yang tidak diisi = periode anggaran yang memuat hari ini (tanpa membuat anggaran), atau
   * periode alami `periodFor` bila belum ada. `to < from` atau > `maxDays` hari → `dateRangeInvalid`.
   */
  private async resolveRange(
    userId: string,
    user: Pick<User, 'timezone' | 'periodStartDay'>,
    { from, to }: FilteringExportsDto,
  ): Promise<ExportRange> {
    let range: ExportRange;
    if (from !== undefined && to !== undefined) {
      range = { from, to };
    } else {
      const today = toLocalDate({
        instant: new Date().toISOString(),
        timeZone: user.timezone,
      });
      const budget = await this.dataSource.manager.findOne(Budget, {
        select: { id: true, periodStart: true, periodEnd: true },
        where: {
          userId,
          periodStart: LessThanOrEqual(today),
          periodEnd: MoreThanOrEqual(today),
        },
        order: { periodStart: 'DESC' },
      });
      const period = budget
        ? { start: budget.periodStart, end: budget.periodEnd }
        : periodFor({ today, periodStartDay: user.periodStartDay });
      range = { from: from ?? period.start, to: to ?? period.end };
    }

    const { maxDays } = this.limits;
    if (range.to < range.from || range.to > addDays(range.from, maxDays - 1)) {
      throw dateRangeInvalid(maxDays);
    }
    return range;
  }

  private async loadUser(
    userId: string,
  ): Promise<Pick<User, 'timezone' | 'periodStartDay'>> {
    const user = await this.dataSource.manager.findOne(User, {
      select: { id: true, timezone: true, periodStartDay: true },
      where: { id: userId },
    });
    if (!user) {
      // Token stateless milik akun yang sudah dihapus (D-20), seperti `GET /me`.
      throw new UnauthorizedException(
        'tokenInvalid',
        'Access token is invalid or expired.',
      );
    }
    return user;
  }
}

/** `closed` = tujuan sudah ditutup (klien putus); `stalled` = `drain` tidak datang dalam batas waktu. */
type WriteOutcome = 'written' | 'closed' | 'stalled';

/**
 * Tulis satu potong dengan menghormati backpressure: bila buffer penuh, tunggu `drain`, paling
 * lama `drainTimeoutMs` untuk potong ini. Listener dan timer selalu dilepas saat selesai.
 */
function writeChunk(
  out: Writable,
  chunk: string,
  drainTimeoutMs: number,
): Promise<WriteOutcome> {
  if (out.destroyed || out.writableEnded) return Promise.resolve('closed');
  if (out.write(chunk)) return Promise.resolve('written');
  return new Promise((resolve) => {
    const settle = (outcome: WriteOutcome) => () => {
      clearTimeout(timer);
      out.off('drain', onDrain);
      out.off('close', onClose);
      resolve(outcome);
    };
    const onDrain = settle('written');
    const onClose = settle('closed');
    out.on('drain', onDrain);
    out.on('close', onClose);
    // Dipakai `settle` hanya setelah salah satu event/timer berjalan, jadi sudah terisi.
    const timer = setTimeout(settle('stalled'), drainTimeoutMs);
  });
}

/** Transaksi baca saja: selalu rollback, koneksi selalu dikembalikan ke pool. */
async function closeRunner(runner: QueryRunner): Promise<void> {
  try {
    if (runner.isTransactionActive) await runner.rollbackTransaction();
  } finally {
    await runner.release();
  }
}
