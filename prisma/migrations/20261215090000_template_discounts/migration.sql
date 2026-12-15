-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "discountPercent" INTEGER,
ADD COLUMN     "listPriceInPaise" INTEGER;

-- AlterTable
ALTER TABLE "Template" ADD COLUMN     "discountEndsAt" TIMESTAMP(3),
ADD COLUMN     "discountPercent" INTEGER,
ADD COLUMN     "discountStartsAt" TIMESTAMP(3);


-- A discount is 1–90% off; the API validates this too (Prisma doesn't model CHECK constraints).
ALTER TABLE "Template" ADD CONSTRAINT "Template_discountPercent_range"
  CHECK ("discountPercent" IS NULL OR ("discountPercent" BETWEEN 1 AND 90));
