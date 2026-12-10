-- AlterEnum
ALTER TYPE "VerificationTokenType" ADD VALUE 'EMAIL_CHANGE';

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "paymentMethod" TEXT,
ADD COLUMN     "receiptNumber" TEXT;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "phone" TEXT;

-- AlterTable
ALTER TABLE "VerificationToken" ADD COLUMN     "newEmail" TEXT;

-- CreateTable
CREATE TABLE "ReceiptCounter" (
    "period" TEXT NOT NULL,
    "last" INTEGER NOT NULL,

    CONSTRAINT "ReceiptCounter_pkey" PRIMARY KEY ("period")
);

-- CreateIndex
CREATE UNIQUE INDEX "Order_receiptNumber_key" ON "Order"("receiptNumber");


-- Back-fill: receipt numbers for orders already paid (PAID or REFUNDED), in
-- payment order within each Indian financial year (April to March, IST),
-- then start each year's counter after them. Payment methods of old orders
-- stay empty (they're fetched from Razorpay only for new payments).
WITH paid AS (
  SELECT "id", "paidAt",
         ("paidAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata' AS "ist"
  FROM "Order"
  WHERE "paidAt" IS NOT NULL AND "receiptNumber" IS NULL
), fy AS (
  SELECT "id", "paidAt",
         CASE WHEN EXTRACT(MONTH FROM "ist") >= 4
              THEN EXTRACT(YEAR FROM "ist")::int
              ELSE EXTRACT(YEAR FROM "ist")::int - 1 END AS "start"
  FROM paid
), numbered AS (
  SELECT "id",
         "start"::text || '-' || LPAD((("start" + 1) % 100)::text, 2, '0') AS "period",
         ROW_NUMBER() OVER (PARTITION BY "start" ORDER BY "paidAt", "id") AS "n"
  FROM fy
)
UPDATE "Order" AS o
SET "receiptNumber" = 'WC-' || numbered."period" || '-' || LPAD(numbered."n"::text, 6, '0')
FROM numbered
WHERE o."id" = numbered."id";

INSERT INTO "ReceiptCounter" ("period", "last")
SELECT SUBSTRING("receiptNumber" FROM 4 FOR 7), MAX(RIGHT("receiptNumber", 6)::int)
FROM "Order"
WHERE "receiptNumber" IS NOT NULL
GROUP BY 1
ON CONFLICT ("period") DO UPDATE SET "last" = GREATEST("ReceiptCounter"."last", EXCLUDED."last");
