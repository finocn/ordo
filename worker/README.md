# Ordo Worker (Cloudflare Workers + D1)

Telegram-бот и веб-дашборд Ordo. Один Worker обслуживает:

| Маршрут | Назначение |
|---|---|
| `POST /webhook` | приём апдейтов Telegram (секрет в заголовке `X-Telegram-Bot-Api-Secret-Token`) |
| `GET /setup?secret=WEBHOOK_SECRET` | однократная установка webhook и меню команд |
| `GET /health` | health-check |
| `GET /dashboard` | веб-дашборд (вход по `DASHBOARD_KEY`, cookie) |
| `POST /dashboard/login`, `/dashboard/logout`, `/dashboard/action` | вход/выход/действия дашборда |
| `GET /api/tasks` | JSON задач и проектов (нужен ключ или cookie) |
| Cron `* * * * *` | отправка напоминаний |

## Секреты

Задаются в Cloudflare (`wrangler secret put <NAME>`) и локально в `.dev.vars`
(не коммитится):

| Имя | Что это |
|---|---|
| `TELEGRAM_BOT_TOKEN` | токен бота от @BotFather |
| `TELEGRAM_CHAT_ID` | разрешённые chat_id через запятую (они же получатели напоминаний) |
| `WEBHOOK_SECRET` | секрет webhook и `/setup` |
| `DASHBOARD_KEY` | ключ входа в дашборд и API |

Настройки в `wrangler.toml` `[vars]`: `ORDO_TZ`, `ORDO_DUE_TIME`,
`REMINDER_BEFORE`, `REMINDER_NAG_INTERVAL`, `REMINDER_POSTPONE_RECHECK`.

## Команды

```bash
npm install
npm run typecheck
npm run dev                       # локально
npx wrangler d1 migrations apply ordo --remote
npx wrangler deploy
npx wrangler tail                 # логи
```

## Схема D1

`migrations/0001_init.sql` — таблицы `projects`, `tasks`, `comments`, `events`,
`reminders`, `meta` (совместимы с прежней Python/SQLite-версией).
В `meta` дополнительно хранятся `cron.last_run`, `cron.last_result` и
состояние диалога `state:<chat_id>`.
