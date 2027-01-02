# Ordo — статус проекта

Дата обновления: **2026-01-02** (переезд на Cloudflare Workers + D1 завершён).

## Что это

`Ordo` — планировщик задач со сроками, историей, комментариями и напоминаниями.
Работает как Telegram-бот + веб-дашборд на Cloudflare Worker с базой D1.

## Где что лежит

- Репозиторий: `/home/user/Documents/ordo` (origin `github.com/finocn/ordo`, ветка `main`)
- Worker-код: `worker/` (TypeScript, wrangler)
- Секреты локально: `worker/.dev.vars` (не коммитится), они же в Cloudflare Secrets
- D1: база `ordo`, id `b7ebadcb-2f3a-439e-9f95-41902db77150`, регион EEUR
- Worker: https://ordo.nvtgcbot.workers.dev
- Дашборд: https://ordo.nvtgcbot.workers.dev/dashboard (ключ `DASHBOARD_KEY` в `worker/.dev.vars`)
- Telegram-бот: `@DeepSeekRWbot` (id `9201766813`), владелец chat_id `8726975920`
- Часовой пояс: `Europe/Moscow`, срок по умолчанию `18:00`

## Что сделано

- D1-схема перенесена 1:1 из Python-версии (`projects`, `tasks`, `comments`, `events`,
  `reminders`, `meta`) — миграция `worker/migrations/0001_init.sql`.
- Worker на TypeScript: Telegram webhook (мгновенные ответы), inline-кнопки,
  полный CRUD задач, проекты, переносы с причиной, комментарии, история.
- Напоминания через Cron Trigger `* * * * *`: `due_soon`, `due`, `overdue` (раз в 12 ч),
  `postpone_followup`. В `meta` пишутся `cron.last_run` и `cron.last_result`.
- Веб-дашборд на том же Worker (вход по ключу, cookie), добавление/редактирование/
  закрытие/удаление/перенос задач; `GET /api/tasks` (по ключу) отдаёт JSON.
- GitHub Actions (`bot.yml`, `remind.yml`, `issueops.yml`, `dashboard.yml`) удалены.
  GitHub Pages больше не используется. Ветка `state` с `ordo.db` удалена.
- Python-версия (`ordo/`, `tests/`, `tools/`) оставлена в репозитории как legacy,
  в облаке не запускается.

## Проверено вживую

- Webhook установлен (`/setup`), `getWebhookInfo` показывает URL воркера.
- Через webhook добавлена тестовая задача → ответ пришёл в Telegram → задача появилась в D1.
- Cron отработал: напоминание `due` отправлено (`status=sent`), следующее `overdue` поставлено.
- Дашборд: вход по ключу, список/API, удаление задачи — работают.
- Тестовые задачи и напоминания удалены; база пустая.

## Что дальше (идеи)

- Повторяющиеся задачи (RRULE/интервалы).
- Экспорт/бэкап D1 (`wrangler d1 export`).
- Поиск по задачам в боте (`/find текст`).
- Теги и фильтры в дашборде.
