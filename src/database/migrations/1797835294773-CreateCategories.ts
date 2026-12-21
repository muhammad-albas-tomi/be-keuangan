import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateCategories1797835294773 implements MigrationInterface {
  name = 'CreateCategories1797835294773';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."categories_kind" AS ENUM('flexible', 'fixed')`,
    );
    await queryRunner.query(
      `CREATE TABLE "categories" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "createdBy" character varying, "updatedBy" character varying, "deletedBy" character varying, "userId" uuid NOT NULL, "name" character varying(50) NOT NULL, "kind" "public"."categories_kind" NOT NULL, "monthlyLimit" bigint, "archivedAt" TIMESTAMP WITH TIME ZONE, CONSTRAINT "CHK_categories_monthly_limit" CHECK ("monthlyLimit" IS NULL OR "monthlyLimit" >= 1), CONSTRAINT "PK_24dbc6126a28ff948da33e97d3b" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_13e8b2a21988bec6fdcbb1fa74" ON "categories" ("userId") `,
    );
    await queryRunner.query(
      `ALTER TABLE "categories" ADD CONSTRAINT "FK_13e8b2a21988bec6fdcbb1fa741" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    // Ditulis manual: indeks ekspresi tidak bisa di-generate TypeORM (entity: `synchronize: false`). A-2.
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_categories_user_name" ON "categories" ("userId", lower("name"))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."UQ_categories_user_name"`);
    await queryRunner.query(
      `ALTER TABLE "categories" DROP CONSTRAINT "FK_13e8b2a21988bec6fdcbb1fa741"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_13e8b2a21988bec6fdcbb1fa74"`,
    );
    await queryRunner.query(`DROP TABLE "categories"`);
    await queryRunner.query(`DROP TYPE "public"."categories_kind"`);
  }
}
