CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "btree_gist";

CREATE TYPE "BookingStatus" AS ENUM ('pending', 'confirmed', 'cancelled', 'expired', 'completed');

CREATE TABLE "houses" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "slug" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "capacity" INTEGER NOT NULL,
  "description" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "basePrice" INTEGER,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "houses_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "houses_capacity_positive" CHECK ("capacity" > 0),
  CONSTRAINT "houses_base_price_nonnegative" CHECK ("basePrice" IS NULL OR "basePrice" >= 0)
);
CREATE UNIQUE INDEX "houses_slug_key" ON "houses"("slug");

CREATE TABLE "guests" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "name" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "email" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "guests_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "bookings" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "houseId" UUID NOT NULL,
  "guestId" UUID NOT NULL,
  "checkIn" DATE NOT NULL,
  "checkOut" DATE NOT NULL,
  "guestsCount" INTEGER NOT NULL,
  "comment" TEXT,
  "totalPrice" INTEGER,
  "status" "BookingStatus" NOT NULL DEFAULT 'pending',
  "expiresAt" TIMESTAMP(3),
  "confirmedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "bookings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "bookings_dates_valid" CHECK ("checkOut" > "checkIn"),
  CONSTRAINT "bookings_guests_positive" CHECK ("guestsCount" > 0),
  CONSTRAINT "bookings_total_price_nonnegative" CHECK ("totalPrice" IS NULL OR "totalPrice" >= 0),
  CONSTRAINT "bookings_houseId_fkey" FOREIGN KEY ("houseId") REFERENCES "houses"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "bookings_guestId_fkey" FOREIGN KEY ("guestId") REFERENCES "guests"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "bookings_houseId_checkIn_checkOut_idx" ON "bookings"("houseId", "checkIn", "checkOut");
CREATE INDEX "bookings_status_expiresAt_idx" ON "bookings"("status", "expiresAt");

ALTER TABLE "bookings"
  ADD CONSTRAINT "bookings_no_overlapping_active"
  EXCLUDE USING gist (
    "houseId" WITH =,
    daterange("checkIn", "checkOut", '[)') WITH &&
  )
  WHERE ("status" IN ('pending', 'confirmed'));

CREATE TABLE "daily_prices" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "houseId" UUID NOT NULL,
  "date" DATE NOT NULL,
  "price" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "daily_prices_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "daily_prices_price_nonnegative" CHECK ("price" >= 0),
  CONSTRAINT "daily_prices_houseId_fkey" FOREIGN KEY ("houseId") REFERENCES "houses"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "daily_prices_houseId_date_key" ON "daily_prices"("houseId", "date");

CREATE TABLE "admin_actions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "bookingId" UUID,
  "action" TEXT NOT NULL,
  "details" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "admin_actions_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "admin_actions_bookingId_createdAt_idx" ON "admin_actions"("bookingId", "createdAt");
