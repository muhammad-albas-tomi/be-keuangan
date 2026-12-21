import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateUsers1797834267529 implements MigrationInterface {
  name = 'CreateUsers1797834267529';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // `uuid_generate_v4()` untuk PK; driver TypeORM biasanya sudah membuatnya saat connect.
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
    await queryRunner.query(
      `CREATE TABLE "users" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "createdBy" character varying, "updatedBy" character varying, "deletedBy" character varying, "email" character varying(254) NOT NULL, "username" character varying(30) NOT NULL, "passwordHash" character varying(255) NOT NULL, "name" character varying(100) NOT NULL, "timezone" character varying(64) NOT NULL DEFAULT 'Asia/Jakarta', "periodStartDay" smallint NOT NULL DEFAULT '1', CONSTRAINT "UQ_users_username" UNIQUE ("username"), CONSTRAINT "UQ_users_email" UNIQUE ("email"), CONSTRAINT "CHK_users_period_start_day" CHECK ("periodStartDay" BETWEEN 1 AND 31), CONSTRAINT "CHK_users_username_pattern" CHECK ("username" ~ '^[a-z0-9_.]{3,30}$'), CONSTRAINT "CHK_users_email_lowercase" CHECK ("email" = lower("email")), CONSTRAINT "PK_a3ffb1c0c8416b9fc6f907b7433" PRIMARY KEY ("id"))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "users"`);
  }
}
