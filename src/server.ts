import "dotenv/config";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { prisma } from "./prisma";
import { createBooking, expireOldReservations, getAvailability, listHouses } from "./booking";
import { notifyTelegram } from "./telegram";

const app = express();
app.use(helmet());
const origins = (process.env.CORS_ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean);
app.use(cors({ origin: origins.length ? origins : false }));
app.use(express.json({ limit: "32kb" }));
app.use("/api", rateLimit({ windowMs: 60_000, limit: 60 }));

function getRouteParam(value: string | string[] | undefined, name: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Некорректный параметр маршрута: ${name}`);
  }
  return value;
}

function adminOnly(req: express.Request, res: express.Response, next: express.NextFunction) {
  const expected = process.env.ADMIN_API_TOKEN;
  const supplied = req.header("authorization")?.replace(/^Bearer\s+/i, "");
  if (!expected || !supplied || supplied !== expected) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  next();
}

app.get("/health", (_req, res) => res.json({ ok: true }));
app.get("/api/health", (_req, res) => res.json({ ok: true }));

app.get("/api/houses", async (_req, res) => {
  try { res.json(await listHouses()); }
  catch { res.status(500).json({ error: "Не удалось загрузить домики" }); }
});

app.get("/api/availability", async (req, res) => {
  try {
    const schema = z.object({
      houseId: z.string().uuid(),
      checkIn: z.string(),
      checkOut: z.string()
    });
    const query = schema.parse(req.query);
    res.json(await getAvailability(query.houseId, query.checkIn, query.checkOut));
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Некорректный запрос" });
  }
});

app.post("/api/bookings", async (req, res) => {
  try {
    const body = z.object({
      houseId: z.string().uuid(),
      checkIn: z.string(),
      checkOut: z.string(),
      guestsCount: z.number().int().positive(),
      guestName: z.string().trim().min(2).max(100),
      guestPhone: z.string().trim().min(6).max(30),
      guestEmail: z.string().email().optional().or(z.literal("")),
      comment: z.string().max(1000).optional()
    }).parse(req.body);
    const booking = await createBooking(body);
    res.status(201).json(booking);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Не удалось создать заявку";
    const status = /занят|зарезервирован|вместимость|не задана|не найден|дата/i.test(message) ? 409 : 400;
    res.status(status).json({ error: message });
  }
});

app.get("/api/admin/bookings", adminOnly, async (req, res) => {
  await expireOldReservations();
  const bookings = await prisma.booking.findMany({
    include: { house: true, guest: true },
    orderBy: { createdAt: "desc" },
    take: 200
  });
  res.json(bookings);
});

app.post("/api/admin/bookings/:id/confirm", adminOnly, async (req, res) => {
  try {
    const bookingId = getRouteParam(req.params.id, "id");
    const now = new Date();
    const result = await prisma.booking.updateMany({
      where: { id: bookingId, status: "pending", expiresAt: { gt: now } },
      data: { status: "confirmed", expiresAt: null, confirmedAt: now }
    });
    if (result.count !== 1) {
      res.status(409).json({ error: "Заявка уже истекла, отменена или подтверждена" });
      return;
    }
    await prisma.adminAction.create({ data: { bookingId, action: "confirmed" } });
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: "Не удалось подтвердить заявку" });
  }
});

app.post("/api/admin/bookings/:id/cancel", adminOnly, async (req, res) => {
  let bookingId: string;
  try {
    bookingId = getRouteParam(req.params.id, "id");
  } catch {
    res.status(400).json({ error: "Некорректный ID бронирования" });
    return;
  }
  const result = await prisma.booking.updateMany({
    where: { id: bookingId, status: { in: ["pending", "confirmed"] } },
    data: { status: "cancelled", expiresAt: null }
  });
  if (!result.count) {
    res.status(404).json({ error: "Активная бронь не найдена" });
    return;
  }
  await prisma.adminAction.create({ data: { bookingId, action: "cancelled" } });
  res.json({ ok: true });
});

app.put("/api/admin/houses/:houseId/prices", adminOnly, async (req, res) => {
  try {
    const houseId = getRouteParam(req.params.houseId, "houseId");
    const body = z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      price: z.number().int().nonnegative()
    }).parse(req.body);
    const date = new Date(`${body.date}T00:00:00.000Z`);
    const result = await prisma.dailyPrice.upsert({
      where: { houseId_date: { houseId, date } },
      update: { price: body.price },
      create: { houseId, date, price: body.price }
    });
    res.json(result);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Некорректная цена" });
  }
});

app.post("/api/admin/expire-reservations", adminOnly, async (_req, res) => {
  const result = await expireOldReservations();
  res.json({ expired: result.count });
});

app.post("/api/admin/telegram-test", adminOnly, async (_req, res) => {
  await notifyTelegram("✅ Тестовое уведомление: бот бронирования «Петровские Паруса» подключён.");
  res.json({ ok: true });
});

export default app;
