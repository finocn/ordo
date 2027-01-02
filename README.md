# Ordo

**Ordo** — планировщик задач со сроками, историей, комментариями и напоминаниями.
Основная версия работает в облаке: **Cloudflare Worker + D1 + Telegram-бот + веб-дашборд**.
Никаких GitHub Actions и GitHub Pages больше не требуется.

- Бот: [@DeepSeekRWbot](https://t.me/DeepSeekRWbot)
- Worker: https://ordo.nvtgcbot.workers.dev
- Дашборд: https://ordo.nvtgcbot.workers.dev/dashboard (вход по `DASHBOARD_KEY`)
- База: Cloudflare D1 `ordo` (`b7ebadcb-2f3a-439e-9f95-41902db77150`, регион EEUR)
- Часовой пояс: `Europe/Moscow`, срок по умолчанию — `18:00`

## Возможности

- Задачи: создание, просмотр, редактирование (название, срок, приоритет, проект, описание),
  удаление с подтверждением, закрытие/отмена/возврат, блокировка, перенос срока с причиной,
  смена проекта, комментарии, полная история событий.
- Проекты: создание, список, просмотр задач проекта.
- Telegram: команды + inline-кнопки под каждой задачей/напоминанием.
- Напоминания через Cron Trigger каждую минуту: `due_soon`, `due`, `overdue` (повтор раз в 12 ч),
  `postpone_followup` (проверка перенесённой задачи).
- Веб-дашборд: добавление/редактирование/закрытие/удаление/перенос задач, просмотр истории.
- Доступ только для разрешённых chat_id (`TELEGRAM_CHAT_ID`).

## Команды бота

| Команда | Что делает |
|---|---|
| `/start`, `/help` | приветствие и справка |
| `/add Название -d 3d -P 1 -p проект` | новая задача (`-d` срок, `-P` приоритет 0..3, `-p` проект, `-c` комментарий, `--desc` описание) |
| `/list [--all] [--overdue] [-p проект]` | список задач |
| `/show <id>` | карточка задачи + кнопки |
| `/edit <id> [--title ...] [-d ...] [-P ...] [-p ...] [--desc ...] [--clear-due]` | редактирование |
| `/done <id> [-c текст]` | закрыть задачу |
| `/cancel <id> [-c текст]` | отменить задачу |
| `/reopen <id>` | вернуть в работу |
| `/start <id>` | взять в работу |
| `/block <id> [-c текст]` | заблокировать |
| `/postpone <id> -d 5d -r причина` | перенести срок |
| `/move <id> проект` | сменить проект (`none` — убрать) |
| `/rm <id>` | удалить (с подтверждением кнопкой) |
| `/comment <id> текст` | комментарий |
| `/check` | что требует внимания (просрочено/сегодня/скоро/блок/старые) |
| `/projects`, `/project add имя [--desc ...]`, `/project show имя` | проекты |
| `/history <id>`, `/log` | история задачи / последние события |
| `/whoami` | показать свой chat_id |

Сроки: `3d`, `12h`, `2w`, `tomorrow 18:00`, `friday`, `2027-01-10`, `2027-01-10 18:00`, `now`.
Под задачей кнопки: ✅ Готово, ▶️ В работу, ⏸ Блок, ⏭ Перенести, 📝 Изменить, 📁 Проект, ❌ Отменить, 🗑 Удалить.
Кнопка «Изменить» позволяет ввести новое название/срок/описание, выбрать приоритет или проект.

## Структура

```
worker/                     Cloudflare Worker (TypeScript)
  src/index.ts              HTTP-роуты: webhook, /setup, dashboard, /api/tasks, scheduled
  src/bot.ts                команды и inline-кнопки Telegram
  src/db.ts                 Store поверх D1 (задачи, проекты, напоминания, история)
  src/reminders.ts          доставка напоминаний (Cron Trigger)
  src/dashboard.ts          серверный HTML-дашборд
  src/time.ts               разбор/форматирование сроков (Europe/Moscow)
  src/telegram.ts           Telegram Bot API
  migrations/0001_init.sql  схема D1
  wrangler.toml             конфиг Worker, D1, cron
ordo/, tests/, tools/       прежняя локальная Python/SQLite-версия (legacy, не используется в облаке)
HOSTING.md                  история выбора хостинга
```

## Развёртывание (на этой машине)

Секреты лежат в `worker/.dev.vars` (не коммитится) и загружены в Cloudflare
через `wrangler secret put`: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`,
`WEBHOOK_SECRET`, `DASHBOARD_KEY`.

```bash
cd worker
npx wrangler d1 migrations apply ordo --remote
npx wrangler deploy
# один раз: установить webhook и меню команд
curl "https://ordo.nvtgcbot.workers.dev/setup?secret=$WEBHOOK_SECRET"
```

Проверка: `curl https://ordo.nvtgcbot.workers.dev/health`.
Ключ дашборда: `grep DASHBOARD_KEY worker/.dev.vars`.

## Локальная разработка

```bash
cd worker
npm install
npm run typecheck
npm run dev
```
