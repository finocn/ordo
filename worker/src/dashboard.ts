import type { Env, Task, Project } from './types';
import {
  Store, OrdoError, STATUS_LABELS_RU, PRIORITY_LABELS_RU, priorityLabel,
  isTerminal, dueDatetime, isOverdue, ALL_STATUSES,
} from './db';
import { parseWhen, formatLocal, humanize, nowUtc, TimeParseError } from './time';

function h(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const PAGE_CSS = `
:root{color-scheme:light dark;--bg:#f5f6f8;--card:#fff;--fg:#1c1e21;--muted:#6b7280;--line:#e5e7eb;--accent:#2563eb;--red:#dc2626;--green:#16a34a;--amber:#d97706}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--card:#181b22;--fg:#e8eaed;--muted:#9aa0a6;--line:#2a2f3a;--accent:#60a5fa;--red:#f87171;--green:#4ade80;--amber:#fbbf24}}
*{box-sizing:border-box}
body{margin:0;padding:16px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--fg);line-height:1.45}
main{max-width:960px;margin:0 auto}
h1{font-size:22px;margin:0 0 4px}
h2{font-size:17px;margin:26px 0 10px;display:flex;align-items:center;gap:8px}
h2 .count{font-size:12px;background:var(--line);border-radius:999px;padding:1px 8px;color:var(--muted)}
.muted{color:var(--muted);font-size:13px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 14px;margin-bottom:10px}
.card.overdue{border-left:4px solid var(--red)}
.card.done{opacity:.72}
.top{display:flex;justify-content:space-between;gap:12px;align-items:flex-start;flex-wrap:wrap}
.title{font-weight:650;font-size:16px}
.title .id{color:var(--muted);font-weight:400;margin-right:4px}
.badges{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}
.badge{font-size:12px;padding:2px 8px;border-radius:999px;background:var(--line);color:var(--fg)}
.badge.red{background:rgba(220,38,38,.14);color:var(--red)}
.badge.green{background:rgba(22,163,74,.14);color:var(--green)}
.badge.amber{background:rgba(217,119,6,.14);color:var(--amber)}
.badge.blue{background:rgba(37,99,235,.14);color:var(--accent)}
.desc{margin-top:8px;white-space:pre-wrap;font-size:14px}
.actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px;align-items:center}
form.inline{display:inline-flex;gap:4px;align-items:center;margin:0}
button,.btn{font:inherit;font-size:13px;padding:5px 10px;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--fg);cursor:pointer}
button:hover{border-color:var(--accent);color:var(--accent)}
button.primary{background:var(--accent);border-color:var(--accent);color:#fff}
button.danger{color:var(--red)}
button.danger:hover{border-color:var(--red)}
input,select,textarea{font:inherit;font-size:14px;padding:6px 8px;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--fg)}
input[name=due]{width:170px}
input[name=title],textarea{width:100%}
select[name=priority]{width:auto}
details{margin-top:8px}
summary{cursor:pointer;font-size:13px;color:var(--muted)}
details form{margin-top:8px;display:grid;gap:6px}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.add-form{display:grid;gap:8px}
.add-form .row input[name=title]{flex:1;min-width:220px}
.login{max-width:360px;margin:12vh auto;text-align:center}
.login input{width:100%;margin:10px 0}
.flash{padding:8px 12px;border-radius:8px;margin-bottom:10px;background:rgba(37,99,235,.12);color:var(--accent)}
footer{margin:28px 0 8px;font-size:12px;color:var(--muted)}
`;

function shell(title: string, body: string): string {
  return `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${h(title)}</title><style>${PAGE_CSS}</style></head>
<body><main>${body}<footer>Ordo · Cloudflare Workers + D1</footer></main></body></html>`;
}

export function loginPage(error = ''): string {
  return shell('Ordo · вход', `
  <div class="login">
    <h1>Ordo</h1>
    <p class="muted">Введите ключ дашборда</p>
    ${error ? `<div class="flash">${h(error)}</div>` : ''}
    <form method="post" action="/dashboard/login">
      <input type="password" name="key" placeholder="DASHBOARD_KEY" autofocus required>
      <button class="primary" type="submit" style="width:100%">Войти</button>
    </form>
  </div>`);
}

function taskCardHtml(store: Store, task: Task, projects: Project[], now: Date): string {
  const project = task.project_id ? projects.find((p) => p.id === task.project_id) : undefined;
  const due = dueDatetime(task);
  const overdue = isOverdue(task, now);
  const terminal = isTerminal(task.status);
  const badges: string[] = [];
  badges.push(`<span class="badge">${h(STATUS_LABELS_RU[task.status] || task.status)}</span>`);
  badges.push(`<span class="badge">${h(priorityLabel(task.priority))} · ${h(PRIORITY_LABELS_RU[task.priority] || '')}</span>`);
  if (project) badges.push(`<span class="badge blue">📁 ${h(project.name)}</span>`);
  if (due) {
    badges.push(`<span class="badge ${overdue ? 'red' : ''}">📅 ${h(formatLocal(due, store.tz))} · ${h(humanize(due, now))}</span>`);
  } else {
    badges.push('<span class="badge">без срока</span>');
  }
  if (task.postpone_count) badges.push(`<span class="badge amber">переносилась ${task.postpone_count}×</span>`);

  const action = (name: string, label: string, cls = '') => `
    <form class="inline" method="post" action="/dashboard/action">
      <input type="hidden" name="action" value="${name}">
      <input type="hidden" name="id" value="${task.id}">
      <button type="submit" class="${cls}">${label}</button>
    </form>`;

  let actions = '';
  if (terminal) {
    actions += action('reopen', '🔄 Вернуть в работу');
  } else {
    actions += action('done', '✅ Готово', 'primary');
    if (task.status === 'doing') actions += action('block', '⏸ Блок');
    else actions += action('start', '▶️ В работу');
    actions += action('cancel', '❌ Отменить');
    actions += `
      <form class="inline" method="post" action="/dashboard/action">
        <input type="hidden" name="action" value="postpone">
        <input type="hidden" name="id" value="${task.id}">
        <input name="due" placeholder="новый срок: 3d">
        <input name="reason" placeholder="причина">
        <button type="submit">⏭ Перенести</button>
      </form>`;
  }
  actions += `
    <form class="inline" method="post" action="/dashboard/action" onsubmit="return confirm('Удалить задачу #${task.id}?')">
      <input type="hidden" name="action" value="delete">
      <input type="hidden" name="id" value="${task.id}">
      <button type="submit" class="danger">🗑 Удалить</button>
    </form>`;

  const projectOptions = ['<option value="0">— без проекта —</option>']
    .concat(projects.map((p) => `<option value="${p.id}" ${p.id === task.project_id ? 'selected' : ''}>${h(p.name)}</option>`))
    .join('');
  const priorityOptions = [0, 1, 2, 3]
    .map((p) => `<option value="${p}" ${p === task.priority ? 'selected' : ''}>${h(PRIORITY_LABELS_RU[p])}</option>`)
    .join('');

  return `
  <article class="card ${overdue ? 'overdue' : ''} ${terminal ? 'done' : ''}">
    <div class="title"><span class="id">#${task.id}</span>${h(task.title)}</div>
    <div class="badges">${badges.join('')}</div>
    ${task.description ? `<div class="desc">${h(task.description)}</div>` : ''}
    <div class="actions">${actions}</div>
    <details>
      <summary>Редактировать</summary>
      <form method="post" action="/dashboard/action">
        <input type="hidden" name="action" value="edit">
        <input type="hidden" name="id" value="${task.id}">
        <label class="muted">Название<input type="text" name="title" value="${h(task.title)}" required></label>
        <div class="row">
          <label class="muted">Срок<input type="text" name="due" value="${due ? h(formatLocal(due, store.tz)) : ''}" placeholder="3d / 2027-01-10 18:00 / пусто"></label>
          <label class="muted">Приоритет<select name="priority">${priorityOptions}</select></label>
          <label class="muted">Проект<select name="project">${projectOptions}</select></label>
        </div>
        <label class="muted">Описание<textarea name="description" rows="2">${h(task.description)}</textarea></label>
        <div><button class="primary" type="submit">Сохранить</button></div>
      </form>
    </details>
  </article>`;
}

export async function renderDashboard(store: Store, flash = ''): Promise<string> {
  const now = nowUtc();
  const projects = await store.listProjects();
  const open = await store.listTasks({ includeDone: false, limit: 500 });
  const recentDone = await store.listTasks({ status: ['done', 'cancelled'], limit: 30 });
  const b = await store.review(now);

  const overdue = open.filter((t) => isOverdue(t, now));
  const today = open.filter((t) => {
    const d = dueDatetime(t);
    return d && !isOverdue(t, now) && formatLocal(d, store.tz, false) === formatLocal(now, store.tz, false);
  });
  const soon = open.filter((t) => {
    const d = dueDatetime(t);
    if (!d || isOverdue(t, now)) return false;
    if (today.includes(t)) return false;
    return d.getTime() <= now.getTime() + 7 * 86400000;
  });
  const later = open.filter((t) => {
    const d = dueDatetime(t);
    if (!d) return false;
    if (overdue.includes(t) || today.includes(t) || soon.includes(t)) return false;
    return d.getTime() > now.getTime() + 7 * 86400000;
  });
  const noDue = open.filter((t) => !dueDatetime(t));

  const section = (title: string, tasks: Task[], extra = '') => {
    if (!tasks.length) return '';
    return `<h2>${title} <span class="count">${tasks.length}</span></h2>${extra}${tasks.map((t) => taskCardHtml(store, t, projects, now)).join('')}`;
  };

  const projectOptions = ['<option value="">— без проекта —</option>']
    .concat(projects.map((p) => `<option value="${p.id}">${h(p.name)}</option>`)).join('');
  const priorityOptions = [0, 1, 2, 3]
    .map((p) => `<option value="${p}" ${p === 2 ? 'selected' : ''}>${h(PRIORITY_LABELS_RU[p])}</option>`).join('');

  const body = `
  <div class="top">
    <div>
      <h1>Ordo</h1>
      <div class="muted">Открытых: ${open.length} · просрочено: ${overdue.length} · сегодня: ${today.length} · переносились: ${b.postponed.length}</div>
    </div>
    <div class="actions">
      <a class="btn" href="/dashboard">Обновить</a>
      <form class="inline" method="post" action="/dashboard/logout"><button type="submit">Выйти</button></form>
    </div>
  </div>
  ${flash ? `<div class="flash">${h(flash)}</div>` : ''}

  <h2>➕ Новая задача</h2>
  <form class="card add-form" method="post" action="/dashboard/action">
    <input type="hidden" name="action" value="add">
    <div class="row">
      <input type="text" name="title" placeholder="Название задачи" required>
      <input type="text" name="due" placeholder="срок: 3d / 2027-01-10 18:00">
    </div>
    <div class="row">
      <select name="priority">${priorityOptions}</select>
      <select name="project">${projectOptions}</select>
      <input type="text" name="description" placeholder="описание (необязательно)" style="flex:1;min-width:200px">
      <button class="primary" type="submit">Добавить</button>
    </div>
  </form>

  ${section('🚨 Просрочено', overdue)}
  ${section('📌 Сегодня', today)}
  ${section('⏰ Скоро (7 дней)', soon)}
  ${section('📅 Позже', later)}
  ${section('📋 Без срока', noDue)}
  ${!open.length ? '<div class="card muted">Открытых задач нет 🎉</div>' : ''}
  ${section('✅ Закрытые (последние 30)', recentDone)}
  `;
  return shell('Ordo', body);
}

export async function handleDashboardAction(env: Env, form: FormData): Promise<string> {
  const store = new Store(env);
  const action = String(form.get('action') || '');
  const idRaw = form.get('id');
  const id = idRaw ? Number(idRaw) : 0;

  if (action === 'add') {
    const title = String(form.get('title') || '').trim();
    if (!title) throw new OrdoError('Название задачи не может быть пустым');
    const dueText = String(form.get('due') || '').trim();
    const due = dueText ? parseWhen(dueText, { tz: store.tz, dueTime: store.dueTime }) : null;
    const priority = Number(form.get('priority') ?? 2);
    const projectId = Number(form.get('project') || 0);
    const description = String(form.get('description') || '');
    const task = await store.addTask(title, {
      due, priority: Number.isInteger(priority) ? priority : 2,
      project: projectId > 0 ? projectId : null, description,
    });
    return `Задача #${task.id} добавлена`;
  }
  if (!id) throw new OrdoError('Не указана задача');
  switch (action) {
    case 'done': await store.completeTask(id); return `Задача #${id} закрыта`;
    case 'start': await store.startTask(id); return `Задача #${id} в работе`;
    case 'block': await store.blockTask(id); return `Задача #${id} заблокирована`;
    case 'cancel': await store.cancelTask(id); return `Задача #${id} отменена`;
    case 'reopen': await store.reopenTask(id); return `Задача #${id} возвращена в работу`;
    case 'delete': await store.deleteTask(id); return `Задача #${id} удалена`;
    case 'postpone': {
      const dueText = String(form.get('due') || '').trim();
      if (!dueText) throw new OrdoError('Укажи новый срок');
      const due = parseWhen(dueText, { tz: store.tz, dueTime: store.dueTime })!;
      await store.postponeTask(id, due, String(form.get('reason') || '').trim());
      return `Срок задачи #${id} перенесён на ${formatLocal(due, store.tz)}`;
    }
    case 'edit': {
      const title = String(form.get('title') || '').trim();
      const dueText = String(form.get('due') || '').trim();
      const priority = Number(form.get('priority') ?? 2);
      const projectId = Number(form.get('project') || 0);
      const description = String(form.get('description') || '');
      const patch: Parameters<Store['editTask']>[1] = {
        title, priority: Number.isInteger(priority) ? priority : 2,
        project: projectId > 0 ? projectId : null, description,
      };
      if (dueText) patch.due = parseWhen(dueText, { tz: store.tz, dueTime: store.dueTime });
      else patch.clearDue = true;
      await store.editTask(id, patch);
      return `Задача #${id} обновлена`;
    }
    default:
      throw new OrdoError(`Неизвестное действие: ${action}`);
  }
}

export function cookieValue(request: Request, name: string): string | null {
  const cookie = request.headers.get('cookie') || '';
  for (const part of cookie.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

export function isAuthorized(request: Request, env: Env): boolean {
  if (!env.DASHBOARD_KEY) return false;
  const cookie = cookieValue(request, 'ordo_key');
  if (cookie && cookie === env.DASHBOARD_KEY) return true;
  const url = new URL(request.url);
  const key = url.searchParams.get('key');
  return key === env.DASHBOARD_KEY;
}
