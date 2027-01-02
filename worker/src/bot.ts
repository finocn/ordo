import type {
  Env, Task, TgUpdate, TgMessage, TgCallbackQuery, InlineKeyboardMarkup, InlineKeyboardButton,
} from './types';
import {
  Store, OrdoError, STATUS_DONE, STATUS_DOING, STATUS_TODO, STATUS_CANCELLED, STATUS_BLOCKED,
  STATUS_LABELS_RU, PRIORITY_LABELS_RU, priorityLabel, isTerminal, dueDatetime, isOverdue,
  describeDue,
} from './db';
import { parseWhen, formatLocal, humanize, nowUtc, TimeParseError, fromStorage } from './time';
import {
  sendMessage, editMessage, answerCallback, esc,
} from './telegram';
import { reminderText, taskButtons, allowedChats } from './reminders';

const HELP_TEXT = `📋 <b>Ordo — планировщик задач</b>

<b>Задачи</b>
/add Название -d 3d -P 1 -p проект — новая задача
/list — активные задачи (--all, --overdue, -p проект)
/show 12 — карточка задачи
/edit 12 --title "..."/-d 5d/-P 0/-p проект/--desc "..."
/done 12 [-c текст] — закрыть
/cancel 12 — отменить
/reopen 12 — вернуть в работу
/start 12 — взять в работу
/block 12 [-c текст] — заблокировать
/postpone 12 -d 5d -r причина — перенести срок
/move 12 проект — сменить проект (none — убрать)
/rm 12 — удалить
/comment 12 текст — комментарий

<b>Обзор</b>
/check — что требует внимания
/projects — проекты; /project add имя [--desc "..."]
/history 12 — история задачи
/log — последние события

Под задачей есть кнопки: готово, в работу, перенести, редактировать, удалить.

<i>Сроки: 3d, 12h, 2w, tomorrow 18:00, friday, 2027-01-10, 2027-01-10 18:00.</i>
<i>Часовой пояс: Europe/Moscow.</i>`;

const WELCOME = `Привет! Это <b>Ordo</b> — твои задачи, сроки и напоминания в Telegram.\n\n${HELP_TEXT}`;

const PAGE_SIZE = 8;

// ------------------------------------------------------------------ parsing

export function tokenize(input: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: string | null = null;
  let has = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) { quote = null; continue; }
      if (ch === '\\' && quote === '"' && i + 1 < input.length) { current += input[++i]; continue; }
      current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch; has = true;
    } else if (/\s/.test(ch)) {
      if (has || current) { tokens.push(current); current = ''; has = false; }
    } else {
      current += ch;
      has = true;
    }
  }
  if (has || current) tokens.push(current);
  return tokens;
}

function parseOptions(
  args: string[],
  valueFlags: string[],
  boolFlags: string[] = [],
): { opts: Record<string, string | boolean>; rest: string[] } {
  const opts: Record<string, string | boolean> = {};
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (valueFlags.includes(a)) {
      if (i + 1 >= args.length) throw new OrdoError(`Флаг ${a} требует значение`);
      opts[a] = args[++i];
    } else if (boolFlags.includes(a)) {
      opts[a] = true;
    } else if (a.startsWith('--') && a.includes('=')) {
      const idx = a.indexOf('=');
      const k = a.slice(0, idx);
      const v = a.slice(idx + 1);
      if (valueFlags.includes(k)) opts[k] = v;
      else if (boolFlags.includes(k)) opts[k] = v !== 'false' && v !== '0';
      else rest.push(a);
    } else {
      rest.push(a);
    }
  }
  return { opts, rest };
}

function pick(opts: Record<string, string | boolean>, ...names: string[]): string | undefined {
  for (const n of names) if (opts[n] !== undefined) return String(opts[n]);
  return undefined;
}

function has(opts: Record<string, string | boolean>, ...names: string[]): boolean {
  return names.some((n) => opts[n] === true || opts[n] === 'true');
}

export function parsePriority(text: string): number {
  const raw = text.trim().toLowerCase();
  const words: Record<string, number> = {
    critical: 0, crit: 0, 'критический': 0, p0: 0, '0': 0,
    high: 1, 'высокий': 1, p1: 1, '1': 1,
    normal: 2, medium: 2, 'обычный': 2, p2: 2, '2': 2,
    low: 3, 'низкий': 3, p3: 3, '3': 3,
  };
  if (raw in words) return words[raw];
  const n = Number(raw);
  if (Number.isInteger(n) && n >= 0 && n <= 3) return n;
  throw new OrdoError(`Не понимаю приоритет ${JSON.stringify(text)} (0..3 или critical/high/normal/low)`);
}

function parseId(text: string | undefined): number {
  const n = Number(String(text ?? '').replace(/^#/, ''));
  if (!Number.isInteger(n) || n <= 0) throw new OrdoError('Укажи номер задачи, например: /show 12');
  return n;
}

function strftime(store: Store, d: Date | string | null | undefined): string {
  return formatLocal(d, store.tz);
}

// ------------------------------------------------------------------ state

interface BotState {
  action: 'edit' | 'postpone';
  taskId: number;
  field?: 'title' | 'due' | 'desc';
}

async function getState(store: Store, chatId: number | string): Promise<BotState | null> {
  const raw = await store.getMeta(`state:${chatId}`);
  if (!raw) return null;
  try { return JSON.parse(raw) as BotState; } catch { return null; }
}

async function setState(store: Store, chatId: number | string, state: BotState): Promise<void> {
  await store.setMeta(`state:${chatId}`, JSON.stringify(state));
}

async function clearState(store: Store, chatId: number | string): Promise<void> {
  await store.deleteMeta(`state:${chatId}`);
}

// ------------------------------------------------------------------ render

function statusRu(status: string): string {
  return STATUS_LABELS_RU[status] || status;
}

async function taskCard(store: Store, task: Task, opts: { full?: boolean } = {}): Promise<{ text: string; markup: InlineKeyboardMarkup }> {
  const now = nowUtc();
  const project = task.project_id ? await store.getProject(task.project_id) : null;
  const due = dueDatetime(task);
  const lines: string[] = [];
  lines.push(`<b>#${task.id} · ${esc(task.title)}</b>`);
  lines.push(`Статус: <b>${esc(statusRu(task.status))}</b>${isOverdue(task, now) ? ' ⚠️ просрочено' : ''}`);
  lines.push(`Приоритет: ${esc(PRIORITY_LABELS_RU[task.priority] || priorityLabel(task.priority))}`);
  lines.push(`Проект: ${project ? esc(project.name) : '—'}`);
  lines.push(`Срок: ${due ? `${esc(strftime(store, due))} (${esc(humanize(due, now))})` : '—'}`);
  if (task.postpone_count) lines.push(`Переносилась: ${task.postpone_count} раз(а)`);
  if (task.description) {
    lines.push('', `<b>Описание:</b>\n${esc(task.description)}`);
  }
  if (opts.full) {
    const comments = await store.listComments(task.id);
    if (comments.length) {
      lines.push('', '<b>Комментарии:</b>');
      for (const c of comments.slice(-5)) {
        lines.push(`• ${esc(strftime(store, c.created_at))} — ${esc(c.body)}`);
      }
    }
    const events = await store.history(task.id, 5);
    if (events.length) {
      lines.push('', '<b>История:</b>');
      for (const e of events) {
        lines.push(`• ${esc(strftime(store, e.created_at))} ${esc(e.kind)}${e.detail ? ` — ${esc(e.detail.slice(0, 80))}` : ''}`);
      }
    }
  }
  return { text: lines.join('\n'), markup: cardButtons(task) };
}

function cardButtons(task: Task): InlineKeyboardMarkup {
  const id = task.id;
  const rows: InlineKeyboardButton[][] = [];
  if (isTerminal(task.status)) {
    rows.push([{ text: '🔄 Вернуть в работу', callback_data: `reopen:${id}` }]);
  } else {
    rows.push([
      { text: '✅ Готово', callback_data: `done:${id}` },
      task.status === STATUS_DOING
        ? { text: '⏸ Блок', callback_data: `block:${id}` }
        : { text: '▶️ В работу', callback_data: `start:${id}` },
    ]);
    rows.push([
      { text: '⏭ Перенести', callback_data: `post:${id}` },
      { text: '📝 Изменить', callback_data: `edit:${id}` },
    ]);
    rows.push([
      { text: '📁 Проект', callback_data: `ef:${id}:proj` },
      { text: '❌ Отменить', callback_data: `cancel:${id}` },
    ]);
  }
  rows.push([{ text: '🗑 Удалить', callback_data: `del:${id}` }]);
  return { inline_keyboard: rows };
}

async function taskLine(store: Store, task: Task, now = nowUtc()): Promise<string> {
  const project = task.project_id ? await store.getProject(task.project_id) : null;
  const due = dueDatetime(task);
  const parts = [`<b>#${task.id}</b> [${esc(priorityLabel(task.priority))}] ${esc(task.title)}`];
  if (due) {
    parts.push(`📅 ${esc(strftime(store, due))}${isOverdue(task, now) ? ' ⚠️' : ` (${esc(humanize(due, now))})`}`);
  }
  if (project) parts.push(`📁 ${esc(project.name)}`);
  parts.push(`<i>${esc(statusRu(task.status))}</i>`);
  return parts.join(' · ');
}

async function renderList(
  store: Store,
  tasks: Task[],
  opts: { page?: number; paginate?: boolean; emptyText?: string } = {},
): Promise<{ text: string; markup?: InlineKeyboardMarkup }> {
  if (!tasks.length) {
    return { text: opts.emptyText || 'Задач нет 🎉' };
  }
  const pageSize = PAGE_SIZE;
  const paginate = opts.paginate ?? true;
  const page = Math.max(1, opts.page ?? 1);
  const pageTasks = paginate ? tasks.slice((page - 1) * pageSize, page * pageSize) : tasks;
  const lines: string[] = [];
  for (const task of pageTasks) lines.push(await taskLine(store, task));
  const totalPages = Math.max(1, Math.ceil(tasks.length / pageSize));
  if (paginate && totalPages > 1) lines.push('', `Страница ${page}/${totalPages} · всего ${tasks.length}`);

  const buttons: InlineKeyboardButton[][] = [];
  for (let i = 0; i < pageTasks.length; i += 2) {
    const row: InlineKeyboardButton[] = [];
    for (const task of pageTasks.slice(i, i + 2)) {
      row.push({ text: `Открыть #${task.id}`, callback_data: `show:${task.id}` });
    }
    buttons.push(row);
  }
  if (paginate && totalPages > 1) {
    const nav: InlineKeyboardButton[] = [];
    if (page > 1) nav.push({ text: '◀️', callback_data: `listp:${page - 1}` });
    nav.push({ text: `${page}/${totalPages}`, callback_data: 'nop' });
    if (page < totalPages) nav.push({ text: '▶️', callback_data: `listp:${page + 1}` });
    buttons.push(nav);
  }
  return { text: lines.join('\n'), markup: { inline_keyboard: buttons } };
}

async function renderCheck(store: Store): Promise<{ text: string; markup?: InlineKeyboardMarkup }> {
  const now = nowUtc();
  const b = await store.review(now);
  const sections: [string, Task[]][] = [
    ['🚨 Просрочено', b.overdue],
    ['📌 Сегодня', b.today],
    ['⏰ Скоро (7 дней)', b.soon],
    ['⏭ Переносились', b.postponed],
    ['⛔ Заблокированы', b.blocked],
    ['🕰 В работе давно', b.stale],
  ];
  const lines: string[] = [];
  const buttons: InlineKeyboardButton[][] = [];
  let total = 0;
  for (const [title, tasks] of sections) {
    if (!tasks.length) continue;
    lines.push(`<b>${title}</b> (${tasks.length})`);
    for (const task of tasks.slice(0, 10)) {
      lines.push(await taskLine(store, task, now));
      total++;
    }
    if (tasks.length > 10) lines.push(`…и ещё ${tasks.length - 10}`);
    lines.push('');
  }
  if (!total) return { text: 'Сейчас ничего срочного нет 🎉' };
  const all = [...b.overdue, ...b.today, ...b.soon, ...b.blocked].slice(0, 12);
  for (let i = 0; i < all.length; i += 2) {
    buttons.push(all.slice(i, i + 2).map((t) => ({ text: `#${t.id}`, callback_data: `show:${t.id}` })));
  }
  return { text: lines.join('\n').trim(), markup: { inline_keyboard: buttons } };
}

// ------------------------------------------------------------------ commands

interface Reply {
  text: string;
  markup?: InlineKeyboardMarkup;
}

async function cmdAdd(store: Store, args: string[]): Promise<Reply> {
  const { opts, rest } = parseOptions(
    args,
    ['-d', '--due', '-P', '--priority', '-p', '--project', '-c', '--comment', '--desc', '--description'],
  );
  const title = rest.join(' ').trim();
  if (!title) {
    return { text: 'Напиши так: <code>/add Починить парсер -d 3d -P 1 -p ordo</code>' };
  }
  const dueText = pick(opts, '-d', '--due');
  const due = dueText ? parseWhen(dueText, { tz: store.tz, dueTime: store.dueTime }) : null;
  const priority = pick(opts, '-P', '--priority');
  const project = pick(opts, '-p', '--project');
  const comment = pick(opts, '-c', '--comment');
  const description = pick(opts, '--desc', '--description');
  const task = await store.addTask(title, {
    due, priority: priority !== undefined ? parsePriority(priority) : 2,
    project: project || null, comment, description,
  });
  const card = await taskCard(store, task, { full: true });
  return { text: `✅ Задача добавлена\n\n${card.text}`, markup: card.markup };
}

async function cmdList(store: Store, args: string[]): Promise<Reply> {
  const { opts } = parseOptions(
    args,
    ['-p', '--project', '--status', '--limit', '-P', '--priority'],
    ['--all', '--overdue'],
  );
  const project = pick(opts, '-p', '--project');
  const status = pick(opts, '--status');
  const priority = pick(opts, '-P', '--priority');
  const limit = Number(pick(opts, '--limit') || 40);
  const tasks = await store.listTasks({
    project: project || null,
    status: status ? [status as Task['status']] : undefined,
    includeDone: has(opts, '--all') || Boolean(status),
    overdue: has(opts, '--overdue'),
    priority: priority !== undefined ? parsePriority(priority) : undefined,
    limit: Number.isFinite(limit) ? limit : 40,
  });
  const title = has(opts, '--overdue') ? '⚠️ Просроченные задачи'
    : has(opts, '--all') ? '📋 Все задачи'
    : status ? `📋 Задачи (${status})` : '📋 Активные задачи';
  const rendered = await renderList(store, tasks, {
    paginate: !project && !status && !priority && !has(opts, '--overdue') && !has(opts, '--all'),
    emptyText: has(opts, '--overdue') ? 'Просроченных задач нет 🎉' : 'Задач нет 🎉',
  });
  return { text: `<b>${title}</b>\n\n${rendered.text}`, markup: rendered.markup };
}

async function cmdShow(store: Store, args: string[]): Promise<Reply> {
  const id = parseId(args[0]);
  const task = await store.requireTask(id);
  const card = await taskCard(store, task, { full: true });
  return card;
}

async function cmdStatus(store: Store, args: string[], status: Task['status'], title: string): Promise<Reply> {
  const { opts, rest } = parseOptions(args, ['-c', '--comment']);
  const id = parseId(rest[0]);
  const comment = pick(opts, '-c', '--comment') ?? (rest.length > 1 ? rest.slice(1).join(' ') : undefined);
  let task: Task;
  if (status === STATUS_DONE) task = await store.completeTask(id, comment);
  else if (status === STATUS_CANCELLED) task = await store.cancelTask(id, comment);
  else if (status === STATUS_DOING) task = await store.startTask(id);
  else if (status === STATUS_BLOCKED) task = await store.blockTask(id, comment);
  else if (status === STATUS_TODO) task = await store.reopenTask(id, comment);
  else throw new OrdoError(`Неизвестный статус: ${status}`);
  const card = await taskCard(store, task, { full: true });
  return { text: `✅ ${title}\n\n${card.text}`, markup: card.markup };
}

async function cmdEdit(store: Store, args: string[]): Promise<Reply> {
  const { opts, rest } = parseOptions(
    args,
    ['--title', '-d', '--due', '-P', '--priority', '-p', '--project', '--desc', '--description'],
    ['--clear-due'],
  );
  const id = parseId(rest[0]);
  await store.requireTask(id);
  const patch: Parameters<Store['editTask']>[1] = {};
  let touched = false;
  const title = pick(opts, '--title');
  if (title !== undefined) { patch.title = title; touched = true; }
  const dueText = pick(opts, '-d', '--due');
  if (dueText !== undefined) { patch.due = parseWhen(dueText, { tz: store.tz, dueTime: store.dueTime }); touched = true; }
  if (has(opts, '--clear-due')) { patch.clearDue = true; touched = true; }
  const priority = pick(opts, '-P', '--priority');
  if (priority !== undefined) { patch.priority = parsePriority(priority); touched = true; }
  const project = pick(opts, '-p', '--project');
  if (project !== undefined) { patch.project = project === 'none' ? null : project; touched = true; }
  const desc = pick(opts, '--desc', '--description');
  if (desc !== undefined) { patch.description = desc; touched = true; }

  if (!touched) {
    return { text: `📝 Что изменить в задаче <b>#${id}</b>?`, markup: editMenu(id) };
  }
  const task = await store.editTask(id, patch);
  const card = await taskCard(store, task, { full: true });
  return { text: `✏️ Задача обновлена\n\n${card.text}`, markup: card.markup };
}

function editMenu(id: number): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [{ text: 'Название', callback_data: `ef:${id}:title` }, { text: 'Срок', callback_data: `ef:${id}:due` }],
      [{ text: 'Приоритет', callback_data: `ef:${id}:prio` }, { text: 'Проект', callback_data: `ef:${id}:proj` }],
      [{ text: 'Описание', callback_data: `ef:${id}:desc` }, { text: 'Убрать срок', callback_data: `ef:${id}:clear_due` }],
      [{ text: '⬅️ Назад к задаче', callback_data: `show:${id}` }],
    ],
  };
}

async function cmdPostpone(store: Store, args: string[]): Promise<Reply> {
  const { opts, rest } = parseOptions(args, ['-d', '--due', '-r', '--reason']);
  const id = parseId(rest[0]);
  const dueText = pick(opts, '-d', '--due') ?? rest[1];
  if (!dueText) return { text: `Напиши так: <code>/postpone ${id} -d 5d -r "жду ответ"</code>` };
  const reason = pick(opts, '-r', '--reason') ?? rest.slice(2).join(' ');
  const newDue = parseWhen(dueText, { tz: store.tz, dueTime: store.dueTime })!;
  const task = await store.postponeTask(id, newDue, reason || '');
  const card = await taskCard(store, task, { full: true });
  return { text: `⏭ Срок перенесён на ${esc(strftime(store, newDue))}\n\n${card.text}`, markup: card.markup };
}

async function cmdMove(store: Store, args: string[]): Promise<Reply> {
  const id = parseId(args[0]);
  const name = args.slice(1).join(' ').trim();
  if (!name) return { text: `Напиши так: <code>/move ${id} ordo</code> (или <code>none</code>)` };
  const task = await store.editTask(id, { project: name === 'none' ? null : name });
  const card = await taskCard(store, task, { full: true });
  return { text: `📁 Проект изменён\n\n${card.text}`, markup: card.markup };
}

async function cmdComment(store: Store, args: string[]): Promise<Reply> {
  const id = parseId(args[0]);
  const body = args.slice(1).join(' ').trim();
  if (!body) return { text: `Напиши так: <code>/comment ${id} текст комментария</code>` };
  await store.addComment(id, body);
  const task = await store.requireTask(id);
  const card = await taskCard(store, task, { full: true });
  return { text: `💬 Комментарий добавлен\n\n${card.text}`, markup: card.markup };
}

async function cmdProjects(store: Store, args: string[]): Promise<Reply> {
  if (args[0]?.toLowerCase() === 'add') {
    const { opts, rest } = parseOptions(args.slice(1), ['--desc', '--description']);
    const name = rest.join(' ').trim();
    if (!name) return { text: 'Напиши так: <code>/project add ordo --desc "Планировщик"</code>' };
    const project = await store.addProject(name, pick(opts, '--desc', '--description') || '');
    return { text: `📁 Проект «${esc(project.name)}» создан (id ${project.id})` };
  }
  if (args[0]?.toLowerCase() === 'show') {
    const name = args.slice(1).join(' ').trim();
    const project = await store.requireProject(name);
    const tasks = await store.listTasks({ project: project.id });
    const rendered = await renderList(store, tasks, { emptyText: 'В проекте нет открытых задач.' });
    return {
      text: `<b>📁 ${esc(project.name)}</b>${project.description ? `\n${esc(project.description)}` : ''}\n\n${rendered.text}`,
      markup: rendered.markup,
    };
  }
  const projects = await store.listProjects();
  if (!projects.length) return { text: 'Проектов пока нет. Создай: <code>/project add ordo</code>' };
  const counts = await store.projectOpenCounts();
  const lines = ['<b>📁 Проекты</b>', ''];
  for (const p of projects) {
    lines.push(`• <b>${esc(p.name)}</b> (id ${p.id}) — открытых задач: ${counts[p.id] || 0}${p.description ? `\n  ${esc(p.description)}` : ''}`);
  }
  lines.push('', '<i>/project show имя — задачи проекта</i>');
  return { text: lines.join('\n') };
}

async function cmdHistory(store: Store, args: string[]): Promise<Reply> {
  const id = parseId(args[0]);
  const task = await store.requireTask(id);
  const events = await store.history(id, 20);
  const comments = await store.listComments(id);
  const lines = [`<b>#${id} · ${esc(task.title)}</b>`, '', '<b>История:</b>'];
  if (!events.length) lines.push('— пусто');
  for (const e of events) {
    lines.push(`• ${esc(strftime(store, e.created_at))} <b>${esc(e.kind)}</b>${e.detail ? ` — ${esc(e.detail)}` : ''}${e.old_value || e.new_value ? ` (${esc(e.old_value || '—')} → ${esc(e.new_value || '—')})` : ''}`);
  }
  lines.push('', '<b>Комментарии:</b>');
  if (!comments.length) lines.push('— пусто');
  for (const c of comments) lines.push(`• ${esc(strftime(store, c.created_at))} ${esc(c.body)}`);
  return { text: lines.join('\n') };
}

async function cmdLog(store: Store): Promise<Reply> {
  const events = await store.recentEvents(30);
  if (!events.length) return { text: 'Событий пока нет.' };
  const lines = ['<b>🕘 Последние события</b>', ''];
  for (const e of events) {
    lines.push(`• ${esc(strftime(store, e.created_at))} ${e.task_id ? `#${e.task_id} ` : ''}<b>${esc(e.kind)}</b>${e.detail ? ` — ${esc(e.detail.slice(0, 100))}` : ''}`);
  }
  return { text: lines.join('\n') };
}

async function handleCommand(store: Store, env: Env, text: string, chatId: number): Promise<Reply> {
  const tokens = tokenize(text.trim());
  const first = tokens.shift() || '';
  const cmd = first.replace(/^\//, '').split('@')[0].toLowerCase();
  const args = tokens;

  switch (cmd) {
    case 'start':
      if (args.length) return cmdStatus(store, args, STATUS_DOING, '▶️ Задача взята в работу');
      return { text: WELCOME };
    case 'help':
      return { text: HELP_TEXT };
    case 'whoami':
      return { text: `Твой chat_id: <code>${chatId}</code>` };
    case 'add':
    case 'new':
      return cmdAdd(store, args);
    case 'list':
    case 'ls':
      return cmdList(store, args);
    case 'show':
      return cmdShow(store, args);
    case 'done':
      return cmdStatus(store, args, STATUS_DONE, '✅ Задача закрыта');
    case 'cancel':
      return cmdStatus(store, args, STATUS_CANCELLED, '❌ Задача отменена');
    case 'reopen':
      return cmdStatus(store, args, STATUS_TODO, '🔄 Задача возвращена в работу');
    case 'block':
      return cmdStatus(store, args, STATUS_BLOCKED, '⏸ Задача заблокирована');
    case 'edit':
      return cmdEdit(store, args);
    case 'postpone':
      return cmdPostpone(store, args);
    case 'move':
      return cmdMove(store, args);
    case 'comment':
    case 'note':
      return cmdComment(store, args);
    case 'rm':
    case 'delete': {
      const id = parseId(args[0]);
      const task = await store.requireTask(id);
      return {
        text: `Удалить задачу <b>#${task.id} ${esc(task.title)}</b>? Это действие необратимо.`,
        markup: {
          inline_keyboard: [[
            { text: '🗑 Да, удалить', callback_data: `delok:${task.id}` },
            { text: 'Отмена', callback_data: `show:${task.id}` },
          ]],
        },
      };
    }
    case 'check':
    case 'review':
      return renderCheck(store);
    case 'projects':
      return cmdProjects(store, args);
    case 'project':
      return cmdProjects(store, args);
    case 'history':
    case 'log-task':
      return cmdHistory(store, args);
    case 'log':
      return cmdLog(store);
    case 'cancelstate':
    case 'stop':
      await clearState(store, chatId);
      return { text: 'Ок, отменил ожидание ввода.' };
    default:
      return {
        text: `Не знаю команду <code>/${esc(cmd)}</code>.\n\n${HELP_TEXT}`,
      };
  }
}

// ------------------------------------------------------------------ state input

async function handleStateInput(store: Store, chatId: number, text: string, state: BotState): Promise<Reply> {
  if (state.action === 'postpone') {
    const [duePartRaw, ...reasonParts] = text.split('|');
    const duePart = duePartRaw.trim();
    const reason = reasonParts.join('|').trim();
    const newDue = parseWhen(duePart, { tz: store.tz, dueTime: store.dueTime })!;
    const task = await store.postponeTask(state.taskId, newDue, reason);
    await clearState(store, chatId);
    const card = await taskCard(store, task, { full: true });
    return { text: `⏭ Срок перенесён на ${esc(strftime(store, newDue))}\n\n${card.text}`, markup: card.markup };
  }
  if (state.action === 'edit') {
    let task: Task;
    if (state.field === 'title') {
      task = await store.editTask(state.taskId, { title: text.trim() });
    } else if (state.field === 'due') {
      const due = parseWhen(text, { tz: store.tz, dueTime: store.dueTime });
      task = await store.editTask(state.taskId, { due });
    } else if (state.field === 'desc') {
      task = await store.editTask(state.taskId, { description: text });
    } else {
      await clearState(store, chatId);
      return { text: 'Неизвестное поле. Открой /show задачи заново.' };
    }
    await clearState(store, chatId);
    const card = await taskCard(store, task, { full: true });
    return { text: `✏️ Задача обновлена\n\n${card.text}`, markup: card.markup };
  }
  await clearState(store, chatId);
  return { text: 'Не понял ожидаемое действие. Открой /help.' };
}

// ------------------------------------------------------------------ callbacks

async function handleCallback(env: Env, store: Store, cq: TgCallbackQuery): Promise<void> {
  const chatId = cq.message?.chat?.id;
  const messageId = cq.message?.message_id;
  if (chatId === undefined) { await answerCallback(env, cq.id); return; }
  const data = cq.data || '';
  const parts = data.split(':');
  const kind = parts[0];

  const finish = async (reply: Reply, answerText?: string) => {
    await answerCallback(env, cq.id, answerText);
    if (messageId !== undefined && reply.markup) {
      await editMessage(env, chatId, messageId, reply.text, reply.markup);
    } else if (messageId !== undefined && !reply.text) {
      // nothing
    } else if (messageId !== undefined) {
      await editMessage(env, chatId, messageId, reply.text);
    } else {
      await sendMessage(env, chatId, reply.text, reply.markup);
    }
  };

  try {
    switch (kind) {
      case 'nop':
        await answerCallback(env, cq.id);
        return;
      case 'show': {
        const task = await store.requireTask(parseId(parts[1]));
        await finish(await taskCard(store, task, { full: true }));
        return;
      }
      case 'done': {
        const task = await store.completeTask(parseId(parts[1]));
        await finish(await taskCard(store, task, { full: true }), 'Готово ✅');
        return;
      }
      case 'start': {
        const task = await store.startTask(parseId(parts[1]));
        await finish(await taskCard(store, task, { full: true }), 'В работе ▶️');
        return;
      }
      case 'block': {
        const task = await store.blockTask(parseId(parts[1]));
        await finish(await taskCard(store, task, { full: true }), 'Заблокирована ⏸');
        return;
      }
      case 'cancel': {
        const task = await store.cancelTask(parseId(parts[1]));
        await finish(await taskCard(store, task, { full: true }), 'Отменена ❌');
        return;
      }
      case 'reopen': {
        const task = await store.reopenTask(parseId(parts[1]));
        await finish(await taskCard(store, task, { full: true }), 'Возвращена в работу 🔄');
        return;
      }
      case 'del': {
        const task = await store.requireTask(parseId(parts[1]));
        await finish({
          text: `Удалить задачу <b>#${task.id} ${esc(task.title)}</b>? Это действие необратимо.`,
          markup: {
            inline_keyboard: [[
              { text: '🗑 Да, удалить', callback_data: `delok:${task.id}` },
              { text: 'Отмена', callback_data: `show:${task.id}` },
            ]],
          },
        });
        return;
      }
      case 'delok': {
        const id = parseId(parts[1]);
        const task = await store.deleteTask(id);
        await answerCallback(env, cq.id, 'Удалено 🗑');
        if (messageId !== undefined) {
          await editMessage(env, chatId, messageId, `🗑 Задача <b>#${task.id} ${esc(task.title)}</b> удалена.`);
        } else {
          await sendMessage(env, chatId, `🗑 Задача #${task.id} удалена.`);
        }
        return;
      }
      case 'post': {
        const id = parseId(parts[1]);
        const task = await store.requireTask(id);
        await setState(store, chatId, { action: 'postpone', taskId: id });
        await finish({
          text: `⏭ Перенос задачи <b>#${id} ${esc(task.title)}</b>.\n\nОтправь новый срок, например: <code>3d</code>, <code>tomorrow 18:00</code>, <code>2027-01-10</code>.\nМожно добавить причину через <code>|</code>: <code>5d | жду ответ</code>`,
          markup: { inline_keyboard: [[{ text: 'Отмена', callback_data: 'st:cancel' }]] },
        });
        return;
      }
      case 'edit': {
        const id = parseId(parts[1]);
        await store.requireTask(id);
        await finish({ text: `📝 Что изменить в задаче <b>#${id}</b>?`, markup: editMenu(id) });
        return;
      }
      case 'ef': {
        const id = parseId(parts[1]);
        const field = parts[2] || '';
        const task = await store.requireTask(id);
        if (field === 'prio') {
          const row: InlineKeyboardButton[] = [0, 1, 2, 3].map((p) => ({
            text: PRIORITY_LABELS_RU[p],
            callback_data: `prio:${id}:${p}`,
          }));
          await finish({
            text: `Приоритет задачи <b>#${id}</b> (сейчас ${esc(priorityLabel(task.priority))}):`,
            markup: { inline_keyboard: [row.slice(0, 2), row.slice(2), [{ text: '⬅️ Назад', callback_data: `edit:${id}` }]] },
          });
          return;
        }
        if (field === 'proj') {
          const projects = await store.listProjects();
          const rows: InlineKeyboardButton[][] = [];
          let row: InlineKeyboardButton[] = [];
          for (const p of projects.slice(0, 16)) {
            row.push({ text: p.name, callback_data: `mv:${id}:${p.id}` });
            if (row.length === 2) { rows.push(row); row = []; }
          }
          if (row.length) rows.push(row);
          rows.push([{ text: 'Без проекта', callback_data: `mv:${id}:0` }]);
          rows.push([{ text: '⬅️ Назад', callback_data: `edit:${id}` }]);
          await finish({
            text: `📁 Выбери проект для задачи <b>#${id}</b>${projects.length ? '' : ' (проектов пока нет — создай /project add имя)'}:`,
            markup: { inline_keyboard: rows },
          });
          return;
        }
        if (field === 'clear_due') {
          const updated = await store.editTask(id, { clearDue: true });
          await finish(await taskCard(store, updated, { full: true }), 'Срок убран');
          return;
        }
        if (field === 'title' || field === 'due' || field === 'desc') {
          await setState(store, chatId, { action: 'edit', taskId: id, field });
          const prompts: Record<string, string> = {
            title: 'Отправь новое название задачи.',
            due: 'Отправь новый срок: <code>3d</code>, <code>tomorrow 18:00</code>, <code>2027-01-10</code>.',
            desc: 'Отправь новое описание задачи (можно пустое — просто «-»).',
          };
          await finish({
            text: `✏️ ${prompts[field]}`,
            markup: { inline_keyboard: [[{ text: 'Отмена', callback_data: 'st:cancel' }]] },
          });
          return;
        }
        await answerCallback(env, cq.id, 'Неизвестное действие');
        return;
      }
      case 'prio': {
        const id = parseId(parts[1]);
        const p = Number(parts[2]);
        if (!Number.isInteger(p) || p < 0 || p > 3) throw new OrdoError('Приоритет 0..3');
        const task = await store.editTask(id, { priority: p });
        await finish(await taskCard(store, task, { full: true }), `Приоритет ${priorityLabel(p)}`);
        return;
      }
      case 'mv': {
        const id = parseId(parts[1]);
        const pid = Number(parts[2]);
        const task = await store.editTask(id, { project: pid === 0 ? null : pid });
        await finish(await taskCard(store, task, { full: true }), 'Проект изменён');
        return;
      }
      case 'listp': {
        const page = Math.max(1, Number(parts[1]) || 1);
        const tasks = await store.listTasks({ limit: 200 });
        const rendered = await renderList(store, tasks, { page, paginate: true });
        await finish({ text: `<b>📋 Активные задачи</b>\n\n${rendered.text}`, markup: rendered.markup });
        return;
      }
      case 'st': {
        if (parts[1] === 'cancel') {
          await clearState(store, chatId);
          await answerCallback(env, cq.id, 'Отменено');
          if (messageId !== undefined) {
            await editMessage(env, chatId, messageId, 'Отменено.');
          }
        }
        return;
      }
      default:
        await answerCallback(env, cq.id);
        return;
    }
  } catch (err) {
    const msg = err instanceof OrdoError || err instanceof TimeParseError
      ? (err as Error).message
      : `Ошибка: ${String((err as Error)?.message || err)}`;
    if (!(err instanceof OrdoError || err instanceof TimeParseError)) console.error('callback error', err);
    await answerCallback(env, cq.id, `⚠️ ${msg}`.slice(0, 200), true);
  }
}

// ------------------------------------------------------------------ entry

async function handleMessage(env: Env, store: Store, message: TgMessage): Promise<void> {
  const chatId = message.chat.id;
  const text = (message.text || '').trim();
  if (!text) return;

  const state = await getState(store, chatId);
  const isCommand = text.startsWith('/');

  if (state && !isCommand && text !== '-') {
    try {
      const reply = await handleStateInput(store, chatId, text, state);
      await sendMessage(env, String(chatId), reply.text, reply.markup);
    } catch (err) {
      const msg = err instanceof OrdoError || err instanceof TimeParseError
        ? (err as Error).message
        : `Ошибка: ${String((err as Error)?.message || err)}`;
      if (!(err instanceof OrdoError || err instanceof TimeParseError)) console.error('state error', err);
      await sendMessage(env, String(chatId), `⚠️ ${esc(msg)}\n\nПопробуй ещё раз или нажми «Отмена».`, {
        inline_keyboard: [[{ text: 'Отмена', callback_data: 'st:cancel' }]],
      });
    }
    return;
  }

  if (state && !isCommand && text === '-') {
    if (state.action === 'edit' && state.field === 'desc') {
      const reply = await handleStateInput(store, chatId, '', state);
      await sendMessage(env, String(chatId), reply.text, reply.markup);
    }
    return;
  }

  if (!isCommand) {
    await sendMessage(env, String(chatId), 'Я понимаю команды. Нажми /help, чтобы увидеть список.');
    return;
  }

  let reply: Reply;
  try {
    reply = await handleCommand(store, env, text, chatId);
  } catch (err) {
    const known = err instanceof OrdoError || err instanceof TimeParseError;
    const msg = known ? (err as Error).message : `Ошибка: ${String((err as Error)?.message || err)}`;
    if (!known) console.error('command error', err);
    reply = { text: `⚠️ ${esc(msg)}` };
  }
  await sendMessage(env, String(chatId), reply.text, reply.markup);
}

export async function handleUpdate(env: Env, update: TgUpdate): Promise<void> {
  const store = new Store(env);
  const allowed = new Set(allowedChats(env));

  if (update.callback_query) {
    const cq = update.callback_query;
    const chatId = cq.message?.chat?.id;
    if (chatId === undefined || !allowed.has(String(chatId))) {
      await answerCallback(env, cq.id, 'Доступ запрещён', true);
      return;
    }
    await handleCallback(env, store, cq);
    return;
  }

  const message = update.message || update.edited_message;
  if (!message) return;
  const chatId = message.chat.id;
  if (!allowed.has(String(chatId))) {
    // Answer with the chat id so the owner can add it to TELEGRAM_CHAT_ID.
    try {
      await sendMessage(env, String(chatId), `⛔ Доступ запрещён.\nТвой chat_id: <code>${chatId}</code>`);
    } catch { /* ignore */ }
    return;
  }
  await handleMessage(env, store, message);
}
