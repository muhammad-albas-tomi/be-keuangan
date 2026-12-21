import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreatePlanning1797843548122 implements MigrationInterface {
  name = 'CreatePlanning1797843548122';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "goals" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "createdBy" character varying, "updatedBy" character varying, "deletedBy" character varying, "userId" uuid NOT NULL, "type" character varying(16) NOT NULL, "name" character varying(50) NOT NULL, "targetAmount" bigint NOT NULL, "savedAmount" bigint NOT NULL DEFAULT '0', "startSavedAmount" bigint NOT NULL DEFAULT '0', "deadline" date, "isPrimary" boolean NOT NULL DEFAULT false, "archivedAt" TIMESTAMP WITH TIME ZONE, CONSTRAINT "CHK_goals_start_saved_amount" CHECK ("startSavedAmount" >= 0), CONSTRAINT "CHK_goals_cap_shape" CHECK ("type" <> 'spending_cap' OR ("deadline" IS NULL AND "savedAmount" = 0 AND "startSavedAmount" = 0)), CONSTRAINT "CHK_goals_savings_deadline" CHECK ("type" <> 'savings' OR "deadline" IS NOT NULL), CONSTRAINT "CHK_goals_saved_amount" CHECK ("savedAmount" >= 0), CONSTRAINT "CHK_goals_target_amount" CHECK ("targetAmount" >= 1), CONSTRAINT "CHK_goals_type" CHECK ("type" IN ('savings', 'spending_cap')), CONSTRAINT "PK_26e17b251afab35580dff769223" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_57dd8a3fc26eb760d076bf8840" ON "goals" ("userId") `,
    );
    await queryRunner.query(
      `CREATE TABLE "budget_fixed_items" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "createdBy" character varying, "updatedBy" character varying, "deletedBy" character varying, "userId" uuid NOT NULL, "budgetId" uuid NOT NULL, "name" character varying(50) NOT NULL, "amount" bigint NOT NULL, "categoryId" uuid, "dueDay" smallint, CONSTRAINT "CHK_budget_fixed_items_due_day" CHECK ("dueDay" IS NULL OR "dueDay" BETWEEN 1 AND 31), CONSTRAINT "CHK_budget_fixed_items_amount" CHECK ("amount" >= 1), CONSTRAINT "PK_5ac538ff3bc90a15cdf076d62b7" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_9d1ac8b3201b8c9c9125832276" ON "budget_fixed_items" ("userId") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_305ac5b6cd0031961184f2efd0" ON "budget_fixed_items" ("budgetId") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_19d0c739535e4a3d8ea677b42a" ON "budget_fixed_items" ("categoryId") `,
    );
    await queryRunner.query(
      `CREATE TABLE "budgets" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "createdBy" character varying, "updatedBy" character varying, "deletedBy" character varying, "userId" uuid NOT NULL, "periodStart" date NOT NULL, "periodEnd" date NOT NULL, "income" bigint, "fixedTotal" bigint NOT NULL DEFAULT '0', "savingsTarget" bigint NOT NULL DEFAULT '0', CONSTRAINT "UQ_budgets_id_user" UNIQUE ("id", "userId"), CONSTRAINT "UQ_budgets_user_period" UNIQUE ("userId", "periodStart"), CONSTRAINT "CHK_budgets_savings_target" CHECK ("savingsTarget" >= 0), CONSTRAINT "CHK_budgets_fixed_total" CHECK ("fixedTotal" >= 0), CONSTRAINT "CHK_budgets_income" CHECK ("income" IS NULL OR "income" >= 0), CONSTRAINT "CHK_budgets_period_order" CHECK ("periodEnd" >= "periodStart"), CONSTRAINT "PK_9c8a51748f82387644b773da482" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_27e688ddf1ff3893b43065899f" ON "budgets" ("userId") `,
    );
    await queryRunner.query(
      `CREATE TABLE "category_allocations" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "createdBy" character varying, "updatedBy" character varying, "deletedBy" character varying, "userId" uuid NOT NULL, "budgetId" uuid NOT NULL, "categoryId" uuid NOT NULL, "amount" bigint NOT NULL, CONSTRAINT "UQ_category_allocations_budget_category" UNIQUE ("budgetId", "categoryId"), CONSTRAINT "CHK_category_allocations_amount" CHECK ("amount" >= 1), CONSTRAINT "PK_c4fba9f095f575b990d9cc0cd3c" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_800a694255d984c6b7a83daedd" ON "category_allocations" ("userId") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_017ae366fe8750204c8774b64b" ON "category_allocations" ("budgetId") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_432fc37cb321286f9fd96feff7" ON "category_allocations" ("categoryId") `,
    );
    await queryRunner.query(
      `ALTER TABLE "goals" ADD CONSTRAINT "FK_57dd8a3fc26eb760d076bf8840e" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "budget_fixed_items" ADD CONSTRAINT "FK_9d1ac8b3201b8c9c9125832276f" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "budget_fixed_items" ADD CONSTRAINT "FK_357a7d2ff58303429fb2e8cbe75" FOREIGN KEY ("budgetId", "userId") REFERENCES "budgets"("id","userId") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "budget_fixed_items" ADD CONSTRAINT "FK_19d0c739535e4a3d8ea677b42a9" FOREIGN KEY ("categoryId") REFERENCES "categories"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "budgets" ADD CONSTRAINT "FK_27e688ddf1ff3893b43065899f9" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "category_allocations" ADD CONSTRAINT "FK_800a694255d984c6b7a83daedd3" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "category_allocations" ADD CONSTRAINT "FK_5c53f0f6a04a29c7e97a541fa16" FOREIGN KEY ("budgetId", "userId") REFERENCES "budgets"("id","userId") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "category_allocations" ADD CONSTRAINT "FK_432fc37cb321286f9fd96feff72" FOREIGN KEY ("categoryId") REFERENCES "categories"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    // Ditulis manual (indeks parsial, `synchronize: false` di entitas): paling banyak satu
    // target utama di antara target aktif per pengguna (D-12).
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_goals_user_primary" ON "goals" ("userId") WHERE "isPrimary" AND "archivedAt" IS NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."UQ_goals_user_primary"`);
    await queryRunner.query(
      `ALTER TABLE "category_allocations" DROP CONSTRAINT "FK_432fc37cb321286f9fd96feff72"`,
    );
    await queryRunner.query(
      `ALTER TABLE "category_allocations" DROP CONSTRAINT "FK_5c53f0f6a04a29c7e97a541fa16"`,
    );
    await queryRunner.query(
      `ALTER TABLE "category_allocations" DROP CONSTRAINT "FK_800a694255d984c6b7a83daedd3"`,
    );
    await queryRunner.query(
      `ALTER TABLE "budgets" DROP CONSTRAINT "FK_27e688ddf1ff3893b43065899f9"`,
    );
    await queryRunner.query(
      `ALTER TABLE "budget_fixed_items" DROP CONSTRAINT "FK_19d0c739535e4a3d8ea677b42a9"`,
    );
    await queryRunner.query(
      `ALTER TABLE "budget_fixed_items" DROP CONSTRAINT "FK_357a7d2ff58303429fb2e8cbe75"`,
    );
    await queryRunner.query(
      `ALTER TABLE "budget_fixed_items" DROP CONSTRAINT "FK_9d1ac8b3201b8c9c9125832276f"`,
    );
    await queryRunner.query(
      `ALTER TABLE "goals" DROP CONSTRAINT "FK_57dd8a3fc26eb760d076bf8840e"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_432fc37cb321286f9fd96feff7"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_017ae366fe8750204c8774b64b"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_800a694255d984c6b7a83daedd"`,
    );
    await queryRunner.query(`DROP TABLE "category_allocations"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_27e688ddf1ff3893b43065899f"`,
    );
    await queryRunner.query(`DROP TABLE "budgets"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_19d0c739535e4a3d8ea677b42a"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_305ac5b6cd0031961184f2efd0"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_9d1ac8b3201b8c9c9125832276"`,
    );
    await queryRunner.query(`DROP TABLE "budget_fixed_items"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_57dd8a3fc26eb760d076bf8840"`,
    );
    await queryRunner.query(`DROP TABLE "goals"`);
  }
}
