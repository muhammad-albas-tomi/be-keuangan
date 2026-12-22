import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Sprint 3 (kontrak S3 §6): `recurring_rules`, `daily_snapshots`, zona waktu tertunda di `users`,
 * dan CHECK `transactions` untuk sumber `recurring`. Aman untuk data lama: CHECK sumber hanya
 * melebar, dan CHECK kategori baru setara dengan yang lama untuk sumber `manual`/`adjustment`.
 */
export class CreateSprint31797912088221 implements MigrationInterface {
  name = 'CreateSprint31797912088221';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "recurring_rules" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "createdBy" character varying, "updatedBy" character varying, "deletedBy" character varying, "userId" uuid NOT NULL, "name" character varying(50) NOT NULL, "type" character varying(7) NOT NULL, "accountId" uuid NOT NULL, "categoryId" uuid, "amount" bigint NOT NULL, "note" character varying(200), "frequency" character varying(7) NOT NULL, "dayOfWeek" smallint, "dayOfMonth" smallint, "startOn" date NOT NULL, "nextRunOn" date, "lastRunOn" date, "pausedAt" TIMESTAMP WITH TIME ZONE, "lastError" character varying(64), CONSTRAINT "CHK_recurring_rules_category" CHECK (("type" = 'expense') = ("categoryId" IS NOT NULL)), CONSTRAINT "CHK_recurring_rules_schedule" CHECK (("frequency" = 'weekly') = ("dayOfWeek" IS NOT NULL) AND ("frequency" = 'monthly') = ("dayOfMonth" IS NOT NULL)), CONSTRAINT "CHK_recurring_rules_day_of_month" CHECK ("dayOfMonth" IS NULL OR "dayOfMonth" BETWEEN 1 AND 31), CONSTRAINT "CHK_recurring_rules_day_of_week" CHECK ("dayOfWeek" IS NULL OR "dayOfWeek" BETWEEN 1 AND 7), CONSTRAINT "CHK_recurring_rules_amount" CHECK ("amount" >= 1), CONSTRAINT "CHK_recurring_rules_frequency" CHECK ("frequency" IN ('daily', 'weekly', 'monthly')), CONSTRAINT "CHK_recurring_rules_type" CHECK ("type" IN ('expense', 'income')), CONSTRAINT "PK_22942a1b99033aea3a8bc8f9e8d" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_71df27ebc5aca170edbc2e84b4" ON "recurring_rules" ("userId") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_recurring_rules_accountId" ON "recurring_rules" ("accountId") `,
    );
    // Ditulis manual (indeks parsial, `synchronize: false` di entitas): pencarian jatuh tempo worker.
    await queryRunner.query(
      `CREATE INDEX "IDX_recurring_rules_nextRunOn_active" ON "recurring_rules" ("nextRunOn") WHERE "pausedAt" IS NULL`,
    );
    await queryRunner.query(
      `CREATE TABLE "daily_snapshots" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "createdBy" character varying, "updatedBy" character varying, "deletedBy" character varying, "userId" uuid NOT NULL, "date" date NOT NULL, "daysLeft" smallint NOT NULL, "totalDays" smallint NOT NULL, "flexibleFund" bigint NOT NULL, "spentBeforeToday" bigint NOT NULL, "spent" bigint NOT NULL, "plannedLimit" bigint NOT NULL, "carryOver" bigint NOT NULL, "initialPlan" bigint NOT NULL, "status" character varying(6) NOT NULL, CONSTRAINT "CHK_daily_snapshots_status" CHECK ("status" IN ('green', 'yellow', 'red')), CONSTRAINT "PK_a59fc9e71e699cbca1342111da6" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_342c54f471963e7e6a91bdc093" ON "daily_snapshots" ("userId") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_daily_snapshots_userId_date" ON "daily_snapshots" ("userId", "date") `,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD "pendingTimezone" character varying(64)`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD "pendingTimezoneEffectiveOn" date`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD CONSTRAINT "CHK_users_pending_timezone" CHECK (("pendingTimezone" IS NULL) = ("pendingTimezoneEffectiveOn" IS NULL))`,
    );
    await queryRunner.query(
      `ALTER TABLE "recurring_rules" ADD CONSTRAINT "FK_71df27ebc5aca170edbc2e84b4b" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "recurring_rules" ADD CONSTRAINT "FK_recurring_rules_accountId" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "recurring_rules" ADD CONSTRAINT "FK_recurring_rules_categoryId" FOREIGN KEY ("categoryId") REFERENCES "categories"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "daily_snapshots" ADD CONSTRAINT "FK_342c54f471963e7e6a91bdc093b" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    // Ditulis manual: TypeORM tidak mendeteksi perubahan ekspresi CHECK dengan nama yang sama.
    await queryRunner.query(
      `ALTER TABLE "transactions" DROP CONSTRAINT "CHK_transactions_source"`,
    );
    await queryRunner.query(
      `ALTER TABLE "transactions" ADD CONSTRAINT "CHK_transactions_source" CHECK ("source" IN ('manual', 'adjustment', 'recurring'))`,
    );
    await queryRunner.query(
      `ALTER TABLE "transactions" DROP CONSTRAINT "CHK_transactions_expense_category"`,
    );
    await queryRunner.query(
      `ALTER TABLE "transactions" ADD CONSTRAINT "CHK_transactions_expense_category" CHECK ("type" <> 'expense' OR "source" = 'adjustment' OR "categoryId" IS NOT NULL)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Dikerjakan pertama: bila sudah ada transaksi `source = 'recurring'`, CHECK lama gagal (23514)
    // dan seluruh down dibatalkan. Transaksi itu harus dihapus atau diubah manual dulu; migrasi
    // sengaja tidak menghapus data keuangan pengguna.
    await queryRunner.query(
      `ALTER TABLE "transactions" DROP CONSTRAINT "CHK_transactions_expense_category"`,
    );
    await queryRunner.query(
      `ALTER TABLE "transactions" ADD CONSTRAINT "CHK_transactions_expense_category" CHECK ("type" <> 'expense' OR "source" <> 'manual' OR "categoryId" IS NOT NULL)`,
    );
    await queryRunner.query(
      `ALTER TABLE "transactions" DROP CONSTRAINT "CHK_transactions_source"`,
    );
    await queryRunner.query(
      `ALTER TABLE "transactions" ADD CONSTRAINT "CHK_transactions_source" CHECK ("source" IN ('manual', 'adjustment'))`,
    );
    await queryRunner.query(
      `ALTER TABLE "daily_snapshots" DROP CONSTRAINT "FK_342c54f471963e7e6a91bdc093b"`,
    );
    await queryRunner.query(
      `ALTER TABLE "recurring_rules" DROP CONSTRAINT "FK_recurring_rules_categoryId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "recurring_rules" DROP CONSTRAINT "FK_recurring_rules_accountId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "recurring_rules" DROP CONSTRAINT "FK_71df27ebc5aca170edbc2e84b4b"`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" DROP CONSTRAINT "CHK_users_pending_timezone"`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN "pendingTimezoneEffectiveOn"`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN "pendingTimezone"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."UQ_daily_snapshots_userId_date"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_342c54f471963e7e6a91bdc093"`,
    );
    await queryRunner.query(`DROP TABLE "daily_snapshots"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_recurring_rules_nextRunOn_active"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_recurring_rules_accountId"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_71df27ebc5aca170edbc2e84b4"`,
    );
    await queryRunner.query(`DROP TABLE "recurring_rules"`);
  }
}
