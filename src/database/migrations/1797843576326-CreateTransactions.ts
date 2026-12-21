import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateTransactions1797843576326 implements MigrationInterface {
  name = 'CreateTransactions1797843576326';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Ditulis manual: sequence global kursor pull (K-2, D-27). Harus ada sebelum tabel yang memakainya sebagai default.
    await queryRunner.query(
      `CREATE SEQUENCE "transactions_sync_seq" AS bigint`,
    );
    await queryRunner.query(
      `CREATE TABLE "transactions" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "createdBy" character varying, "updatedBy" character varying, "deletedBy" character varying, "userId" uuid NOT NULL, "accountId" uuid NOT NULL, "toAccountId" uuid, "categoryId" uuid, "type" character varying(16) NOT NULL, "source" character varying(16) NOT NULL, "amount" bigint NOT NULL, "occurredOn" date NOT NULL, "occurredAt" TIMESTAMP WITH TIME ZONE NOT NULL, "note" character varying(200), "clientId" uuid NOT NULL, "version" integer NOT NULL DEFAULT '1', "syncSeq" bigint NOT NULL DEFAULT nextval('transactions_sync_seq'), CONSTRAINT "CHK_transactions_adjustment_shape" CHECK ("source" <> 'adjustment' OR ("type" IN ('income', 'expense') AND "categoryId" IS NULL AND "toAccountId" IS NULL)), CONSTRAINT "CHK_transactions_income_category" CHECK ("type" <> 'income' OR "categoryId" IS NULL), CONSTRAINT "CHK_transactions_expense_category" CHECK ("type" <> 'expense' OR "source" <> 'manual' OR "categoryId" IS NOT NULL), CONSTRAINT "CHK_transactions_transfer_shape" CHECK ("type" <> 'transfer' OR ("categoryId" IS NULL AND "source" = 'manual')), CONSTRAINT "CHK_transactions_transfer_distinct" CHECK ("toAccountId" IS NULL OR "toAccountId" <> "accountId"), CONSTRAINT "CHK_transactions_transfer_target" CHECK (("type" = 'transfer') = ("toAccountId" IS NOT NULL)), CONSTRAINT "CHK_transactions_source" CHECK ("source" IN ('manual', 'adjustment')), CONSTRAINT "CHK_transactions_type" CHECK ("type" IN ('expense', 'income', 'transfer')), CONSTRAINT "CHK_transactions_amount" CHECK ("amount" > 0), CONSTRAINT "PK_a219afd8dd77ed80f5a862f1db9" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_6bb58f2b6e30cb51a6504599f4" ON "transactions" ("userId") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_transactions_toAccountId" ON "transactions" ("toAccountId") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_transactions_accountId" ON "transactions" ("accountId") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_transactions_userId_syncSeq" ON "transactions" ("userId", "syncSeq") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_transactions_userId_categoryId_occurredOn" ON "transactions" ("userId", "categoryId", "occurredOn") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_transactions_userId_occurredOn" ON "transactions" ("userId", "occurredOn") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_transactions_userId_clientId" ON "transactions" ("userId", "clientId") `,
    );
    await queryRunner.query(
      `CREATE TABLE "sync_receipts" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "createdBy" character varying, "updatedBy" character varying, "deletedBy" character varying, "userId" uuid NOT NULL, "clientId" uuid NOT NULL, "transactionId" uuid, "status" character varying(16) NOT NULL, "errors" jsonb, CONSTRAINT "CHK_sync_receipts_status" CHECK ("status" IN ('created', 'updated', 'deleted', 'duplicate', 'conflict', 'rejected')), CONSTRAINT "PK_79fd723f8a33f146795b5d9af65" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_0881ddad0d3535084a6969f9c3" ON "sync_receipts" ("userId") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_sync_receipts_transactionId" ON "sync_receipts" ("transactionId") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_sync_receipts_userId_clientId" ON "sync_receipts" ("userId", "clientId") `,
    );
    await queryRunner.query(
      `ALTER TABLE "transactions" ADD CONSTRAINT "FK_6bb58f2b6e30cb51a6504599f41" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "transactions" ADD CONSTRAINT "FK_transactions_accountId" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "transactions" ADD CONSTRAINT "FK_transactions_toAccountId" FOREIGN KEY ("toAccountId") REFERENCES "accounts"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "transactions" ADD CONSTRAINT "FK_transactions_categoryId" FOREIGN KEY ("categoryId") REFERENCES "categories"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_receipts" ADD CONSTRAINT "FK_0881ddad0d3535084a6969f9c33" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_receipts" ADD CONSTRAINT "FK_420282902c10850c6fe5bbbe525" FOREIGN KEY ("transactionId") REFERENCES "transactions"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    // Sequence ikut terhapus bersama kolom `syncSeq`.
    await queryRunner.query(
      `ALTER SEQUENCE "transactions_sync_seq" OWNED BY "transactions"."syncSeq"`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "sync_receipts" DROP CONSTRAINT "FK_420282902c10850c6fe5bbbe525"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_receipts" DROP CONSTRAINT "FK_0881ddad0d3535084a6969f9c33"`,
    );
    await queryRunner.query(
      `ALTER TABLE "transactions" DROP CONSTRAINT "FK_transactions_categoryId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "transactions" DROP CONSTRAINT "FK_transactions_toAccountId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "transactions" DROP CONSTRAINT "FK_transactions_accountId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "transactions" DROP CONSTRAINT "FK_6bb58f2b6e30cb51a6504599f41"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."UQ_sync_receipts_userId_clientId"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_sync_receipts_transactionId"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_0881ddad0d3535084a6969f9c3"`,
    );
    await queryRunner.query(`DROP TABLE "sync_receipts"`);
    await queryRunner.query(
      `DROP INDEX "public"."UQ_transactions_userId_clientId"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_transactions_userId_occurredOn"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_transactions_userId_categoryId_occurredOn"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."UQ_transactions_userId_syncSeq"`,
    );
    await queryRunner.query(`DROP INDEX "public"."IDX_transactions_accountId"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_transactions_toAccountId"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_6bb58f2b6e30cb51a6504599f4"`,
    );
    await queryRunner.query(`DROP TABLE "transactions"`);
    await queryRunner.query(`DROP SEQUENCE IF EXISTS "transactions_sync_seq"`);
  }
}
