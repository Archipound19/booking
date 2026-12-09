# Бронирование домиков «Петровские Паруса» — Vercel-ready backend

Проект подготовлен для запуска как Vercel Serverless Function. В production Express не запускает собственный порт: Vercel импортирует приложение из `api/[...path].ts`. Локальный запуск сохранён.

## Деплой на Vercel

1. Распакуйте архив и загрузите **содержимое папки `petrovskie-parusa-booking`** в GitHub (сама папка должна стать корнем репозитория).
2. В Vercel выберите Add New → Project и импортируйте репозиторий.
3. Framework Preset: `Other`; Root Directory: корень проекта; Install Command: `npm install`; Build Command: `npm run build`; Output Directory оставить пустым.
4. В Settings → Environment Variables добавьте:
   - `DATABASE_URL` — строка подключения к PostgreSQL (для serverless предпочтительно pooled connection string).
   - `ADMIN_API_TOKEN` — длинный случайный секрет.
   - `TELEGRAM_BOT_TOKEN` — токен Telegram-бота.
   - `TELEGRAM_CHAT_ID` — ID чата администратора.
   - `CORS_ORIGINS` — адрес сайта Tilda, например `https://example.ru`.
   - `RESERVATION_TTL_MINUTES` — `30`.
   - `NODE_ENV` — `production`.
5. Нажмите Deploy. Проверка: `https://ВАШ-ПРОЕКТ.vercel.app/api/health` должна вернуть `{"ok":true}`.

## База данных — обязательный отдельный шаг

Vercel не предоставляет PostgreSQL автоматически. Нужна отдельная доступная из интернета PostgreSQL с TLS (например, Neon, Supabase или Yandex Managed PostgreSQL с настроенным сетевым доступом). После создания БД выполните в корне проекта локально:

```bash
npm install
npx prisma generate
npx prisma migrate deploy
npm run prisma:seed
```

Не помещайте пароль БД, Telegram-токен или `ADMIN_API_TOKEN` в GitHub и HTML-код Tilda.

## Что входит и чего пока нет

Это backend API, а не весь готовый интерфейс бронирования. Виджет для Tilda и полноценная админ-панель ещё не входят в архив. Админские API пока защищены общим `ADMIN_API_TOKEN`; перед реальной эксплуатацией потребуется полноценная авторизация. Оплата не подключена.

## API

### Публичные

- `GET /api/houses`
- `GET /api/availability?houseId=<uuid>&checkIn=YYYY-MM-DD&checkOut=YYYY-MM-DD`
- `POST /api/bookings`

Пример тела `POST /api/bookings`:

```json
{
  "houseId": "UUID_ДОМИКА_ИЗ_GET_HOUSES",
  "checkIn": "2027-06-10",
  "checkOut": "2027-06-12",
  "guestsCount": 2,
  "guestName": "Иван",
  "guestPhone": "+7 900 000-00-00",
  "comment": "Будем после 18:00"
}
```

Заявка создаётся со статусом `pending`; срок резерва — 30 минут. Цена рассчитывается по `daily_prices`, а если для даты нет индивидуальной цены — по `houses.basePrice`. Пока цена не задана, заявка не создаётся, чтобы гость не получил неверную стоимость.

### Административные

Передавать заголовок `Authorization: Bearer <ADMIN_API_TOKEN>`:

- `GET /api/admin/bookings`
- `POST /api/admin/bookings/:id/confirm`
- `POST /api/admin/bookings/:id/cancel`
- `PUT /api/admin/houses/:houseId/prices` с телом `{"date":"2027-06-10","price":12000}`
- `POST /api/admin/expire-reservations`
- `POST /api/admin/telegram-test`

## Правила резерва

- Интервал проживания — `[заезд, выезд)`: дата выезда не занимает ночь.
- При создании заявки проверяется вместимость и пересечения.
- Для одного домика заявки сериализуются advisory lock; дополнительно PostgreSQL запрещает пересекающиеся активные брони.
- Просроченные `pending` переводятся в `expired` при запросах доступности/создании заявки и при открытии списка администратором.
- Для гарантированного освобождения дат ровно по расписанию в production нужно подключить Yandex Cloud Timer/Trigger или cron к `POST /api/admin/expire-reservations`. Подтверждение после `expiresAt` запрещено даже если фоновая задача ещё не запускалась.

## Что ещё предстоит перед публичным запуском

1. Добавить полноценную админ-панель (React) с календарём, карточками объектов, редактированием цен и управлением бронями.
2. Добавить Telegram-команды/кнопки и повторные попытки доставки уведомлений.
3. Добавить аудит действий, резервное копирование, мониторинг и CAPTCHA/антиспам.
4. Сделать frontend-виджет для Tilda и настроить CORS на реальный домен.
5. Провести нагрузочные и сценарные тесты, проверить правила отмены и часовой пояс.
6. Добавить онлайн-оплату отдельным этапом.

## Безопасность

- `ADMIN_API_TOKEN` — временная простая защита admin API. Для реальной эксплуатации заменить на полноценную авторизацию с пользователями, хешированием паролей, сессиями и MFA.
- Токен Telegram и `DATABASE_URL` хранятся только в секретах серверного окружения.
- Не отправляйте секреты в браузер, Tilda HTML-блок или публичный репозиторий.


## Исправление Vercel build (Express 5)

В `src/server.ts` добавлена нормализация route params: Express 5 может типизировать `req.params.*` как `string | string[]`, а Prisma ожидает строку. Команда сборки явно запускает `prisma generate` перед TypeScript-компиляцией.
