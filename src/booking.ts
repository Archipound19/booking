import { BookingStatus, Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { notifyTelegram } from "./telegram";

const DAY_MS = 24 * 60 * 60 * 1000;

function parseDateOnly(value: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("Дата должна быть в формате YYYY-MM-DD");
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new Error("Некорректная дата");
  }
  return date;
}

function nightsBetween(checkIn: Date, checkOut: Date): Date[] {
  const nights: Date[] = [];
  for (let cursor = checkIn.getTime(); cursor < checkOut.getTime(); cursor += DAY_MS) {
    nights.push(new Date(cursor));
  }
  return nights;
}

export async function expireOldReservations() {
  const now = new Date();
  return prisma.booking.updateMany({
    where: { status: "pending", expiresAt: { lte: now } },
    data: { status: "expired" }
  });
}

export async function listHouses() {
  return prisma.house.findMany({
    where: { isActive: true },
    select: { id: true, slug: true, name: true, capacity: true, description: true, basePrice: true }
  });
}

export async function getAvailability(houseId: string, fromText: string, toText: string) {
  await expireOldReservations();
  const from = parseDateOnly(fromText);
  const to = parseDateOnly(toText);
  if (to <= from) throw new Error("Дата выезда должна быть позже даты заезда");

  const house = await prisma.house.findUnique({ where: { id: houseId } });
  if (!house || !house.isActive) throw new Error("Домик не найден");

  const bookings = await prisma.booking.findMany({
    where: {
      houseId,
      checkIn: { lt: to },
      checkOut: { gt: from },
      status: { in: ["pending", "confirmed"] }
    },
    select: { checkIn: true, checkOut: true, status: true, expiresAt: true }
  });

  const dailyPrices = await prisma.dailyPrice.findMany({
    where: { houseId, date: { gte: from, lt: to } },
    select: { date: true, price: true }
  });
  const priceByDate = new Map(dailyPrices.map(p => [p.date.toISOString().slice(0, 10), p.price]));
  const nights = nightsBetween(from, to);
  const missingPrices: string[] = [];
  let totalPrice = 0;

  for (const night of nights) {
    const key = night.toISOString().slice(0, 10);
    const price = priceByDate.get(key) ?? house.basePrice;
    if (price === null || price === undefined) missingPrices.push(key);
    else totalPrice += price;
  }

  return {
    available: bookings.length === 0,
    conflicts: bookings.map(b => ({
      checkIn: b.checkIn.toISOString().slice(0, 10),
      checkOut: b.checkOut.toISOString().slice(0, 10),
      status: b.status,
      expiresAt: b.expiresAt
    })),
    nights: nights.length,
    totalPrice: missingPrices.length ? null : totalPrice,
    missingPrices
  };
}

type CreateBookingInput = {
  houseId: string;
  checkIn: string;
  checkOut: string;
  guestsCount: number;
  guestName: string;
  guestPhone: string;
  guestEmail?: string;
  comment?: string;
};

export async function createBooking(input: CreateBookingInput) {
  const checkIn = parseDateOnly(input.checkIn);
  const checkOut = parseDateOnly(input.checkOut);
  if (checkOut <= checkIn) throw new Error("Дата выезда должна быть позже даты заезда");

  const ttlMinutes = Number(process.env.RESERVATION_TTL_MINUTES || 30);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlMinutes * 60 * 1000);

  const booking = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${input.houseId}))`;
    await tx.booking.updateMany({
      where: { status: "pending", expiresAt: { lte: now } },
      data: { status: "expired" }
    });

    const house = await tx.house.findUnique({ where: { id: input.houseId } });
    if (!house || !house.isActive) throw new Error("Домик не найден");
    if (input.guestsCount < 1 || input.guestsCount > house.capacity) {
      throw new Error(`Вместимость домика «${house.name}» — до ${house.capacity} человек`);
    }

    const conflict = await tx.booking.findFirst({
      where: {
        houseId: input.houseId,
        checkIn: { lt: checkOut },
        checkOut: { gt: checkIn },
        status: { in: ["pending", "confirmed"] }
      }
    });
    if (conflict) throw new Error("На выбранные даты домик уже занят или временно зарезервирован");

    const nights = nightsBetween(checkIn, checkOut);
    const prices = await tx.dailyPrice.findMany({
      where: { houseId: input.houseId, date: { in: nights } }
    });
    const priceByDate = new Map(prices.map(p => [p.date.toISOString().slice(0, 10), p.price]));
    let totalPrice = 0;
    for (const night of nights) {
      const price = priceByDate.get(night.toISOString().slice(0, 10)) ?? house.basePrice;
      if (price === null || price === undefined) {
        throw new Error(`Не задана стоимость проживания на ${night.toISOString().slice(0, 10)}`);
      }
      totalPrice += price;
    }

    const guest = await tx.guest.create({
      data: {
        name: input.guestName.trim(),
        phone: input.guestPhone.trim(),
        email: input.guestEmail?.trim() || null
      }
    });

    return tx.booking.create({
      data: {
        houseId: input.houseId,
        guestId: guest.id,
        checkIn,
        checkOut,
        guestsCount: input.guestsCount,
        comment: input.comment?.trim() || null,
        totalPrice,
        status: BookingStatus.pending,
        expiresAt
      },
      include: { house: true, guest: true }
    });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  const message = [
    "🛎 Новая заявка на бронирование",
    `Домик: ${booking.house.name}`,
    `Гость: ${booking.guest.name}`,
    `Телефон: ${booking.guest.phone}`,
    `Гостей: ${booking.guestsCount}`,
    `Заезд: ${fmt(booking.checkIn)}`,
    `Выезд: ${fmt(booking.checkOut)}`,
    `Стоимость: ${booking.totalPrice} ₽`,
    `Резерв до: ${booking.expiresAt?.toLocaleString("ru-RU", { timeZone: "Europe/Moscow" })}`,
    `ID: ${booking.id}`
  ].join("\n");
  await notifyTelegram(message);

  return {
    id: booking.id,
    status: booking.status,
    expiresAt: booking.expiresAt,
    totalPrice: booking.totalPrice
  };
}
