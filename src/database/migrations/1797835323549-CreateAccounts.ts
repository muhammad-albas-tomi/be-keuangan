import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateAccounts1797835323549 implements MigrationInterface {
  name = 'CreateAccounts1797835323549';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "accounts" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "createdBy" character varying, "updatedBy" character varying, "deletedBy" character varying, "userId" uuid NOT NULL, "name" character varying(50) NOT NULL, "type" character varying(16) NOT NULL, "icon" character varying(32) NOT NULL, "openingBalance" bigint NOT NULL, "archivedAt" TIMESTAMP WITH TIME ZONE, CONSTRAINT "CHK_accounts_opening_balance" CHECK ("openingBalance" >= 0), CONSTRAINT "CHK_accounts_icon_pattern" CHECK ("icon" ~ '^[a-z0-9-]{1,32}$'), CONSTRAINT "CHK_accounts_type" CHECK ("type" IN ('cash', 'bank', 'ewallet')), CONSTRAINT "PK_5a7a02c20412299d198e097a8fe" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_3aa23c0a6d107393e8b40e3e2a" ON "accounts" ("userId") `,
    );
    await queryRunner.query(
      `ALTER TABLE "accounts" ADD CONSTRAINT "FK_3aa23c0a6d107393e8b40e3e2a6" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    // Ditulis manual (indeks ekspresi, `synchronize: false` di entitas): nama akun unik per
    // pengguna secara case-insensitive, termasuk yang diarsip (A-2). Dipetakan ke 409 `accountNameTaken`.
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_accounts_userId_lower_name" ON "accounts" ("userId", lower("name"))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "public"."UQ_accounts_userId_lower_name"`,
    );
    await queryRunner.query(
      `ALTER TABLE "accounts" DROP CONSTRAINT "FK_3aa23c0a6d107393e8b40e3e2a6"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_3aa23c0a6d107393e8b40e3e2a"`,
    );
    await queryRunner.query(`DROP TABLE "accounts"`);
  }
}
