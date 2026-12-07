-- Repeatable upgrade: the org chart moved from departments to people.
-- Department."parentId" (department reports to department) is replaced by Employee."reportsToId".
-- Prisma db push refuses to drop a column that still holds values, which stops startup,
-- so the old column is removed here first. Its values are not used by the people-based chart.
-- Fresh installations have no Department table yet; Prisma creates it next.
DO $$
BEGIN
  IF to_regclass('public."Department"') IS NOT NULL THEN
    ALTER TABLE public."Department" DROP COLUMN IF EXISTS "parentId";
  END IF;
END $$;
