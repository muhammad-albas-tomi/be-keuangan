import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Sprint 4 (kontrak S4 §7, §9): `advice_log`, `push_subscriptions`, `notification_log`; kolom
 * `users.notificationSettings` dan `users.trackingStartOn`; indeks `transactions(userId, updatedAt)`.
 * Pengisian `trackingStartOn` hanya menulis kolom baru; tidak ada baris yang dihapus, termasuk
 * snapshot lama hasil pengisian mundur S3 (D-47), sehingga `down` aman untuk data pengguna.
 */
export class CreateSprint41797919598669 implements MigrationInterface {
  name = 'CreateSprint41797919598669';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "push_subscriptions" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "createdBy" character varying, "updatedBy" character varying, "deletedBy" character varying, "userId" uuid NOT NULL, "endpoint" character varying(2048) NOT NULL, "p256dh" character varying(255) NOT NULL, "auth" character varying(64) NOT NULL, "userAgent" character varying(255), CONSTRAINT "PK_757fc8f00c34f66832668dc2e53" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_4cc061875e9eecc311a94b3e43" ON "push_subscriptions" ("userId") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_push_subscriptions_endpoint" ON "push_subscriptions" ("endpoint") `,
    );
    await queryRunner.query(
      `CREATE TABLE "notification_log" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "createdBy" character varying, "updatedBy" character varying, "deletedBy" character varying, "userId" uuid NOT NULL, "kind" character varying(16) NOT NULL, "refKey" character varying(100) NOT NULL, "sentOn" date NOT NULL, CONSTRAINT "CHK_notification_log_kind" CHECK ("kind" IN ('limit80', 'limit100', 'dailySummary', 'billReminder')), CONSTRAINT "PK_6f761cfbbd064e0f326960877d6" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_2f40110b0e8bd7f9e6ec23c930" ON "notification_log" ("userId") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_notification_log_sentOn" ON "notification_log" ("sentOn") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_notification_log_userId_kind_refKey" ON "notification_log" ("userId", "kind", "refKey") `,
    );
    await queryRunner.query(
      `CREATE TABLE "advice_log" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "createdBy" character varying, "updatedBy" character varying, "deletedBy" character varying, "userId" uuid NOT NULL, "ruleCode" character varying(3) NOT NULL, "message" character varying(300) NOT NULL, "amount" bigint, "shownOn" date NOT NULL, "feedback" character varying(12), "feedbackAt" TIMESTAMP WITH TIME ZONE, CONSTRAINT "CHK_advice_log_amount" CHECK ("amount" IS NULL OR "amount" >= 0), CONSTRAINT "CHK_advice_log_feedback" CHECK ("feedback" IS NULL OR "feedback" IN ('helpful', 'not_helpful')), CONSTRAINT "CHK_advice_log_rule_code" CHECK ("ruleCode" IN ('R01', 'R02', 'R03', 'R04', 'R05')), CONSTRAINT "PK_eb88b3d2fd0f80a950d81d4dadd" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_fd18111529e6b43aa57ffee4fe" ON "advice_log" ("userId") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_advice_log_userId_shownOn" ON "advice_log" ("userId", "shownOn") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_advice_log_userId_ruleCode_shownOn" ON "advice_log" ("userId", "ruleCode", "shownOn") `,
    );
    // Literal default = `DEFAULT_NOTIFICATION_SETTINGS` (kontrak S4 §9); pengguna lama ikut terisi.
    await queryRunner.query(
      `ALTER TABLE "users" ADD "notificationSettings" jsonb NOT NULL DEFAULT '{"limit80":true,"limit100":true,"dailySummary":true,"summaryHour":20,"billReminder":true}'`,
    );
    await queryRunner.query(`ALTER TABLE "users" ADD "trackingStartOn" date`);
    // Ditulis manual (migrasi data, kontrak S4 §7): pengguna yang sudah punya anggaran ber-income
    // mulai dilacak dari `periodStart` terawal anggaran itu. Pengguna lain tetap `null`.
    await queryRunner.query(
      `UPDATE "users" AS "u" SET "trackingStartOn" = "b"."firstStart" FROM (SELECT "userId", min("periodStart") AS "firstStart" FROM "budgets" WHERE "income" IS NOT NULL GROUP BY "userId") AS "b" WHERE "b"."userId" = "u"."id"`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_transactions_userId_updatedAt" ON "transactions" ("userId", "updatedAt") `,
    );
    await queryRunner.query(
      `ALTER TABLE "push_subscriptions" ADD CONSTRAINT "FK_4cc061875e9eecc311a94b3e431" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_log" ADD CONSTRAINT "FK_2f40110b0e8bd7f9e6ec23c930d" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "advice_log" ADD CONSTRAINT "FK_fd18111529e6b43aa57ffee4feb" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Hanya objek S4 yang di-drop; data S1–S3 (termasuk semua snapshot) tidak disentuh.
    await queryRunner.query(
      `ALTER TABLE "advice_log" DROP CONSTRAINT "FK_fd18111529e6b43aa57ffee4feb"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_log" DROP CONSTRAINT "FK_2f40110b0e8bd7f9e6ec23c930d"`,
    );
    await queryRunner.query(
      `ALTER TABLE "push_subscriptions" DROP CONSTRAINT "FK_4cc061875e9eecc311a94b3e431"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_transactions_userId_updatedAt"`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN "trackingStartOn"`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN "notificationSettings"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."UQ_advice_log_userId_ruleCode_shownOn"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_advice_log_userId_shownOn"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_fd18111529e6b43aa57ffee4fe"`,
    );
    await queryRunner.query(`DROP TABLE "advice_log"`);
    await queryRunner.query(
      `DROP INDEX "public"."UQ_notification_log_userId_kind_refKey"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_notification_log_sentOn"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_2f40110b0e8bd7f9e6ec23c930"`,
    );
    await queryRunner.query(`DROP TABLE "notification_log"`);
    await queryRunner.query(
      `DROP INDEX "public"."UQ_push_subscriptions_endpoint"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_4cc061875e9eecc311a94b3e43"`,
    );
    await queryRunner.query(`DROP TABLE "push_subscriptions"`);
  }
}
