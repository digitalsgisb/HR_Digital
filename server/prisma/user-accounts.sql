-- Additive, repeatable upgrade for existing HR databases: username/password sign-in.
-- Prisma db push stops on its unique-index warning for "UserAccount.username" before the API starts,
-- so the new columns and index are applied here first and db push then finds nothing to change.
-- Fresh installations have no UserAccount table yet; Prisma creates it next.
-- The table was unused before sign-in existed. If it somehow has rows, adding the required
-- username/passwordHash columns fails here without changing data, so it can be reviewed.
DO $$
BEGIN
  IF to_regclass('public."UserAccount"') IS NOT NULL THEN
    ALTER TABLE public."UserAccount"
      ADD COLUMN IF NOT EXISTS "username" TEXT NOT NULL,
      ADD COLUMN IF NOT EXISTS "passwordHash" TEXT NOT NULL,
      ADD COLUMN IF NOT EXISTS "active" BOOLEAN NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS "lastLoginAt" TIMESTAMP(3);

    ALTER TABLE public."UserAccount" ALTER COLUMN "email" DROP NOT NULL;

    CREATE UNIQUE INDEX IF NOT EXISTS "UserAccount_username_key"
      ON public."UserAccount" ("username");
  END IF;
END $$;
