import type { Env, Task, Project, Comment, EventRow, Reminder, TaskStatus } from './types';
import { nowUtc, toStorage, fromStorage, parseDuration, formatLocal, humanize } from './time';

export class OrdoError extends Error {}

export const STATUS_TODO: TaskStatus = 'todo';
export const STATUS_DOING: TaskStatus = 'doing';
export const STATUS_BLOCKED: TaskStatus = 'blocked';
export const STATUS_DONE: TaskStatus = 'done';
export const STATUS_CANCELLED: TaskStatus = 'cancelled';
export const ACTIVE_STATUSES: TaskStatus[] = [STATUS_TODO, STATUS_DOING, STATUS_BLOCKED];
export const TERMINAL_STATUSES: TaskStatus[] = [STATUS_DONE, STATUS_CANCELLED];
export const ALL_STATUSES: TaskStatus[] = [...ACTIVE_STATUSES, ...TERMINAL_STATUSES];

export const PRIORITY_NAMES: Record<number, string> = { 0: 'critical', 1: 'high', 2: 'normal', 3: 'low' };
export const PRIORITY_SHORT: Record<number, string> = { 0: 'P0', 1: 'P1', 2: 'P2', 3: 'P3' };
export const PRIORITY_LABELS_RU: Record<number, string> = {
  0: 'P0 · критический',
  1: 'P1 · высокий',
  2: 'P2 · обычный',
  3: 'P3 · низкий',
};

export const REMINDER_DUE_SOON = 'due_soon';
export const REMINDER_DUE = 'due';
export const REMINDER_OVERDUE = 'overdue';
export const REMINDER_POSTPONE = 'postpone_followup';

export const STATUS_LABELS_RU: Record<string, string> = {
  todo: 'к выполнению',
  doing: 'в работе',
  blocked: 'заблокирована',
  done: 'выполнена',
  cancelled: 'отменена',
};

export function isTerminal(status: string): boolean {
  return status === STATUS_DONE || status === STATUS_CANCELLED;
}

export function priorityLabel(p: number): string {
  return PRIORITY_SHORT[p] ?? `P${p}`;
}

export function dueDatetime(task: Task): Date | null {
  return fromStorage(task.due_at);
}

export function isOverdue(task: Task, now: Date = nowUtc()): boolean {
  const due = dueDatetime(task);
  if (!due || isTerminal(task.status)) return false;
  return due.getTime() <= now.getTime();
}

export class Store {
  readonly db: D1Database;
  readonly tz: string;
  readonly dueTime: string;
  readonly reminderBefore: string;
  readonly nagInterval: string;
  readonly postponeRecheck: string;

  constructor(env: Env) {
    this.db = env.DB;
    this.tz = env.ORDO_TZ || 'Europe/Moscow';
    this.dueTime = env.ORDO_DUE_TIME || '18:00';
    this.reminderBefore = env.REMINDER_BEFORE || '1d';
    this.nagInterval = env.REMINDER_NAG_INTERVAL || '12h';
    this.postponeRecheck = env.REMINDER_POSTPONE_RECHECK || '1d';
  }

  // ---------------------------------------------------------------- helpers
  async run(sql: string, ...args: unknown[]): Promise<D1Result> {
    return this.db.prepare(sql).bind(...args).run();
  }

  async first<T>(sql: string, ...args: unknown[]): Promise<T | null> {
    return this.db.prepare(sql).bind(...args).first<T>();
  }

  async all<T>(sql: string, ...args: unknown[]): Promise<T[]> {
    const res = await this.db.prepare(sql).bind(...args).all<T>();
    return res.results ?? [];
  }

  private now(): Date {
    return nowUtc();
  }

  private async log(
    kind: string,
    opts: {
      taskId?: number | null; projectId?: number | null; detail?: string;
      oldValue?: string | null; newValue?: string | null; now?: Date;
    } = {},
  ): Promise<void> {
    const now = opts.now ?? this.now();
    await this.run(
      'INSERT INTO events(task_id, project_id, kind, detail, old_value, new_value, created_at) VALUES (?,?,?,?,?,?,?)',
      opts.taskId ?? null, opts.projectId ?? null, kind, opts.detail ?? '',
      opts.oldValue ?? null, opts.newValue ?? null, toStorage(now),
    );
  }

  async recordEvent(
    kind: string,
    opts: { taskId?: number | null; projectId?: number | null; detail?: string; newValue?: string | null; now?: Date } = {},
  ): Promise<void> {
    await this.log(kind, opts);
  }

  // ------------------------------------------------------------------- meta
  async getMeta(key: string): Promise<string | null> {
    const row = await this.first<{ value: string }>('SELECT value FROM meta WHERE key = ?', key);
    return row?.value ?? null;
  }

  async setMeta(key: string, value: string): Promise<void> {
    await this.run('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)', key, String(value));
  }

  async deleteMeta(key: string): Promise<void> {
    await this.run('DELETE FROM meta WHERE key = ?', key);
  }

  // --------------------------------------------------------------- projects
  async addProject(name: string, description = ''): Promise<Project> {
    const clean = (name || '').trim();
    if (!clean) throw new OrdoError('Название проекта не может быть пустым');
    if (await this.getProject(clean)) throw new OrdoError(`Проект «${clean}» уже существует`);
    const now = toStorage(this.now());
    const res = await this.run(
      'INSERT INTO projects(name, description, status, created_at, updated_at) VALUES (?,?,?,?,?)',
      clean, description || '', 'active', now, now,
    );
    const id = Number(res.meta.last_row_id);
    return (await this.getProject(id))!;
  }

  async getProject(ref: string | number | null | undefined): Promise<Project | null> {
    if (ref === null || ref === undefined || ref === '') return null;
    if (typeof ref === 'number' || /^\d+$/.test(String(ref))) {
      return this.first<Project>('SELECT * FROM projects WHERE id = ?', Number(ref));
    }
    return this.first<Project>('SELECT * FROM projects WHERE name = ?', String(ref));
  }

  async requireProject(ref: string | number): Promise<Project> {
    const project = await this.getProject(ref);
    if (!project) throw new OrdoError(`Проект не найден: ${ref}`);
    return project;
  }

  async listProjects(includeArchived = false): Promise<Project[]> {
    const sql = includeArchived
      ? 'SELECT * FROM projects ORDER BY name COLLATE NOCASE'
      : "SELECT * FROM projects WHERE status != 'archived' ORDER BY name COLLATE NOCASE";
    return this.all<Project>(sql);
  }

  async projectOpenCounts(): Promise<Record<number, number>> {
    const rows = await this.all<{ project_id: number; n: number }>(
      "SELECT project_id, COUNT(*) AS n FROM tasks WHERE status NOT IN ('done','cancelled') GROUP BY project_id",
    );
    const out: Record<number, number> = {};
    for (const r of rows) if (r.project_id !== null) out[r.project_id] = r.n;
    return out;
  }

  // ------------------------------------------------------------------ tasks
  async addTask(
    title: string,
    opts: { project?: string | number | null; due?: Date | null; priority?: number; description?: string; comment?: string } = {},
  ): Promise<Task> {
    const clean = (title || '').trim();
    if (!clean) throw new OrdoError('Название задачи не может быть пустым');
    const priority = opts.priority ?? 2;
    if (!Number.isInteger(priority) || priority < 0 || priority > 3) {
      throw new OrdoError('Приоритет должен быть числом 0..3');
    }
    let projectId: number | null = null;
    if (opts.project) projectId = (await this.requireProject(opts.project)).id;
    const now = this.now();
    const dueStorage = toStorage(opts.due ?? null);
    const res = await this.run(
      'INSERT INTO tasks(project_id, title, description, status, priority, due_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)',
      projectId, clean, opts.description || '', STATUS_TODO, priority, dueStorage,
      toStorage(now), toStorage(now),
    );
    const taskId = Number(res.meta.last_row_id);
    await this.log('created', {
      taskId, projectId, detail: clean, newValue: dueStorage, now,
    });
    if (opts.comment) await this.insertComment(taskId, opts.comment, 'note', now);
    const task = (await this.getTask(taskId))!;
    await this.scheduleDueReminders(task);
    return (await this.getTask(taskId))!;
  }

  async getTask(taskId: number | string): Promise<Task | null> {
    const id = Number(taskId);
    if (!Number.isFinite(id)) return null;
    return this.first<Task>('SELECT * FROM tasks WHERE id = ?', id);
  }

  async requireTask(taskId: number | string): Promise<Task> {
    const task = await this.getTask(taskId);
    if (!task) throw new OrdoError(`Задача не найдена: #${taskId}`);
    return task;
  }

  async listTasks(opts: {
    project?: string | number | null;
    status?: TaskStatus | TaskStatus[];
    overdue?: boolean;
    includeDone?: boolean;
    priority?: number;
    now?: Date;
    limit?: number;
  } = {}): Promise<Task[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (opts.project) {
      const p = await this.requireProject(opts.project);
      clauses.push('t.project_id = ?');
      params.push(p.id);
    }
    if (opts.status) {
      const statuses = Array.isArray(opts.status) ? opts.status : [opts.status];
      clauses.push(`t.status IN (${statuses.map(() => '?').join(',')})`);
      params.push(...statuses);
    } else if (!opts.includeDone) {
      clauses.push("t.status NOT IN ('done','cancelled')");
    }
    if (opts.priority !== undefined) {
      clauses.push('t.priority = ?');
      params.push(opts.priority);
    }
    if (opts.overdue) {
      clauses.push("t.due_at IS NOT NULL AND t.due_at <= ? AND t.status NOT IN ('done','cancelled')");
      params.push(toStorage(opts.now ?? this.now()));
    }
    let sql = 'SELECT t.* FROM tasks t';
    if (clauses.length) sql += ' WHERE ' + clauses.join(' AND ');
    sql += ' ORDER BY t.priority ASC, (t.due_at IS NULL), t.due_at ASC, t.id ASC';
    if (opts.limit) sql += ` LIMIT ${Number(opts.limit)}`;
    return this.all<Task>(sql, ...params);
  }

  async editTask(
    taskId: number | string,
    patch: {
      title?: string;
      description?: string;
      priority?: number;
      project?: string | number | null;
      due?: Date | null;
      clearDue?: boolean;
    },
  ): Promise<Task> {
    const task = await this.requireTask(taskId);
    const now = this.now();
    const updates: string[] = [];
    const params: unknown[] = [];
    const changes: string[] = [];

    if (patch.title !== undefined) {
      const t = patch.title.trim();
      if (!t) throw new OrdoError('Название не может быть пустым');
      updates.push('title = ?');
      params.push(t);
      changes.push('title');
    }
    if (patch.description !== undefined) {
      updates.push('description = ?');
      params.push(patch.description);
      changes.push('description');
    }
    if (patch.priority !== undefined) {
      if (!Number.isInteger(patch.priority) || patch.priority < 0 || patch.priority > 3) {
        throw new OrdoError('Приоритет должен быть 0..3');
      }
      updates.push('priority = ?');
      params.push(patch.priority);
      changes.push('priority');
    }
    if (patch.project !== undefined) {
      const newId = patch.project === null || patch.project === '' || patch.project === 'none'
        ? null : (await this.requireProject(patch.project)).id;
      updates.push('project_id = ?');
      params.push(newId);
      changes.push('project');
    }
    let dueChanged = false;
    if (patch.clearDue) {
      updates.push('due_at = NULL');
      changes.push('due');
      dueChanged = true;
    } else if (patch.due !== undefined) {
      updates.push('due_at = ?');
      params.push(toStorage(patch.due));
      changes.push('due');
      dueChanged = true;
    }
    if (!updates.length) return task;
    updates.push('updated_at = ?');
    params.push(toStorage(now));
    params.push(task.id);
    await this.run(`UPDATE tasks SET ${updates.join(', ')} WHERE id = ?`, ...params);
    await this.log('edited', {
      taskId: task.id, projectId: task.project_id, detail: changes.join(', '),
      oldValue: task.due_at, newValue: patch.due !== undefined && !patch.clearDue ? toStorage(patch.due) : null, now,
    });
    const updated = (await this.getTask(task.id))!;
    if (dueChanged) await this.scheduleDueReminders(updated);
    return (await this.getTask(task.id))!;
  }

  async deleteTask(taskId: number | string): Promise<Task> {
    const task = await this.requireTask(taskId);
    await this.run('DELETE FROM tasks WHERE id = ?', task.id);
    return task;
  }

  async setStatus(taskId: number | string, status: TaskStatus, comment?: string): Promise<Task> {
    if (!ALL_STATUSES.includes(status)) throw new OrdoError(`Неизвестный статус: ${status}`);
    const task = await this.requireTask(taskId);
    const now = this.now();
    const updates = ['status = ?', 'updated_at = ?'];
    const params: unknown[] = [status, toStorage(now)];
    if (status === STATUS_DOING && !task.started_at) {
      updates.push('started_at = ?');
      params.push(toStorage(now));
    }
    if (isTerminal(status)) {
      updates.push('done_at = ?');
      params.push(toStorage(now));
    } else {
      updates.push('done_at = NULL');
    }
    params.push(task.id);
    await this.run(`UPDATE tasks SET ${updates.join(', ')} WHERE id = ?`, ...params);
    await this.log('status', {
      taskId: task.id, projectId: task.project_id, detail: comment || '',
      oldValue: task.status, newValue: status, now,
    });
    if (comment) await this.insertComment(task.id, comment, 'note', now);
    if (isTerminal(status)) await this.cancelReminders(task.id, 'cancelled');
    return (await this.getTask(task.id))!;
  }

  async startTask(id: number | string): Promise<Task> { return this.setStatus(id, STATUS_DOING); }
  async blockTask(id: number | string, comment?: string): Promise<Task> { return this.setStatus(id, STATUS_BLOCKED, comment); }
  async completeTask(id: number | string, comment?: string): Promise<Task> { return this.setStatus(id, STATUS_DONE, comment); }
  async cancelTask(id: number | string, comment?: string): Promise<Task> { return this.setStatus(id, STATUS_CANCELLED, comment); }

  async reopenTask(id: number | string, comment?: string): Promise<Task> {
    const task = await this.setStatus(id, STATUS_TODO, comment);
    await this.scheduleDueReminders(task);
    return (await this.getTask(id))!;
  }

  // --------------------------------------------------------------- comments
  private async insertComment(taskId: number, body: string, kind: string, now: Date): Promise<number> {
    const res = await this.run(
      'INSERT INTO comments(task_id, body, kind, created_at) VALUES (?,?,?,?)',
      taskId, body, kind || 'note', toStorage(now),
    );
    return Number(res.meta.last_row_id);
  }

  async addComment(taskId: number | string, body: string, kind = 'note'): Promise<Task> {
    const task = await this.requireTask(taskId);
    const clean = (body || '').trim();
    if (!clean) throw new OrdoError('Комментарий не может быть пустым');
    const now = this.now();
    await this.insertComment(task.id, clean, kind, now);
    await this.log('comment', { taskId: task.id, projectId: task.project_id, detail: clean.slice(0, 200), now });
    return (await this.getTask(task.id))!;
  }

  async listComments(taskId: number | string): Promise<Comment[]> {
    return this.all<Comment>('SELECT * FROM comments WHERE task_id = ? ORDER BY id', Number(taskId));
  }

  // --------------------------------------------------------------- postpone
  async postponeTask(taskId: number | string, newDue: Date, reason = ''): Promise<Task> {
    const task = await this.requireTask(taskId);
    if (isTerminal(task.status)) throw new OrdoError(`Нельзя перенести ${task.status} задачу #${task.id}`);
    const now = this.now();
    await this.run(
      'UPDATE tasks SET due_at = ?, updated_at = ?, postpone_count = postpone_count + 1, last_postponed_at = ? WHERE id = ?',
      toStorage(newDue), toStorage(now), toStorage(now), task.id,
    );
    await this.log('postponed', {
      taskId: task.id, projectId: task.project_id, detail: reason || '',
      oldValue: task.due_at, newValue: toStorage(newDue), now,
    });
    if (reason) await this.insertComment(task.id, `postponed: ${reason}`, 'postpone', now);
    const updated = (await this.getTask(task.id))!;
    await this.scheduleDueReminders(updated, true);
    return (await this.getTask(task.id))!;
  }

  // -------------------------------------------------------------- reminders
  private async insertReminder(taskId: number, kind: string, when: Date): Promise<void> {
    await this.run(
      "INSERT INTO reminders(task_id, kind, scheduled_at, status, created_at) VALUES (?,?,?,'pending',?)",
      taskId, kind, toStorage(when), toStorage(this.now()),
    );
  }

  async cancelReminders(taskId: number, status = 'cancelled', kinds?: string[]): Promise<void> {
    let sql = "UPDATE reminders SET status = ? WHERE task_id = ? AND status = 'pending'";
    const params: unknown[] = [status, Number(taskId)];
    if (kinds && kinds.length) {
      sql += ` AND kind IN (${kinds.map(() => '?').join(',')})`;
      params.push(...kinds);
    }
    await this.run(sql, ...params);
  }

  async scheduleDueReminders(task: Task, followup = false): Promise<void> {
    const now = this.now();
    await this.cancelReminders(task.id, 'cancelled', [REMINDER_DUE_SOON, REMINDER_DUE, REMINDER_OVERDUE]);
    if (isTerminal(task.status)) return;
    if (followup) {
      let when = new Date(now.getTime() + parseDuration(this.postponeRecheck) * 1000);
      const due = dueDatetime(task);
      if (due && when.getTime() > due.getTime()) when = due;
      await this.insertReminder(task.id, REMINDER_POSTPONE, when);
    }
    const due = dueDatetime(task);
    if (!due) return;
    const leadMs = parseDuration(this.reminderBefore) * 1000;
    const soon = new Date(due.getTime() - leadMs);
    if (soon.getTime() > now.getTime()) await this.insertReminder(task.id, REMINDER_DUE_SOON, soon);
    if (due.getTime() > now.getTime()) await this.insertReminder(task.id, REMINDER_DUE, due);
    else await this.insertReminder(task.id, REMINDER_OVERDUE, now);
  }

  async ensureOverdueNags(now: Date = this.now()): Promise<number> {
    const nagMs = parseDuration(this.nagInterval) * 1000;
    const rows = await this.all<Task>(
      "SELECT * FROM tasks WHERE due_at IS NOT NULL AND due_at <= ? AND status NOT IN ('done','cancelled')",
      toStorage(now),
    );
    let created = 0;
    for (const task of rows) {
      const pending = await this.first<{ one: number }>(
        "SELECT 1 AS one FROM reminders WHERE task_id = ? AND status = 'pending' LIMIT 1", task.id,
      );
      if (pending) continue;
      const last = await this.first<{ ts: string | null }>(
        "SELECT MAX(sent_at) AS ts FROM reminders WHERE task_id = ? AND status = 'sent'", task.id,
      );
      const lastSent = fromStorage(last?.ts ?? null);
      if (lastSent && now.getTime() - lastSent.getTime() < nagMs) continue;
      await this.insertReminder(task.id, REMINDER_OVERDUE, now);
      created++;
    }
    return created;
  }

  async scheduleNextOverdue(task: Task, now: Date = this.now()): Promise<void> {
    const nagMs = parseDuration(this.nagInterval) * 1000;
    await this.insertReminder(task.id, REMINDER_OVERDUE, new Date(now.getTime() + nagMs));
  }

  async pendingReminders(now: Date = this.now()): Promise<Reminder[]> {
    return this.all<Reminder>(
      "SELECT * FROM reminders WHERE status = 'pending' AND scheduled_at <= ? ORDER BY scheduled_at ASC, id ASC",
      toStorage(now),
    );
  }

  async allReminders(taskId?: number, limit = 100): Promise<Reminder[]> {
    if (taskId !== undefined) {
      return this.all<Reminder>('SELECT * FROM reminders WHERE task_id = ? ORDER BY id DESC LIMIT ?', taskId, limit);
    }
    return this.all<Reminder>('SELECT * FROM reminders ORDER BY id DESC LIMIT ?', limit);
  }

  async markReminder(id: number, status: string, channel?: string, error?: string | null): Promise<void> {
    const now = toStorage(this.now());
    await this.run(
      'UPDATE reminders SET status = ?, channel = COALESCE(?, channel), attempts = attempts + 1, sent_at = ?, last_error = ? WHERE id = ?',
      status, channel ?? null, status === 'sent' ? now : null, error ?? null, id,
    );
  }

  // ------------------------------------------------------------ history/api
  async history(taskId: number | string, limit = 100): Promise<EventRow[]> {
    return this.all<EventRow>('SELECT * FROM events WHERE task_id = ? ORDER BY id DESC LIMIT ?', Number(taskId), limit);
  }

  async recentEvents(limit = 50): Promise<EventRow[]> {
    return this.all<EventRow>('SELECT * FROM events ORDER BY id DESC LIMIT ?', limit);
  }

  async review(now: Date = this.now(), soonDays = 7, staleDays = 3) {
    const today = formatLocal(now, this.tz, false);
    const tasks = await this.listTasks({ includeDone: false, now });
    const buckets: Record<'overdue' | 'today' | 'soon' | 'postponed' | 'blocked' | 'stale', Task[]> = {
      overdue: [], today: [], soon: [], postponed: [], blocked: [], stale: [],
    };
    for (const task of tasks) {
      const due = dueDatetime(task);
      if (due) {
        if (due.getTime() <= now.getTime()) buckets.overdue.push(task);
        else if (formatLocal(due, this.tz, false) === today) buckets.today.push(task);
        else if (due.getTime() <= now.getTime() + soonDays * 86400000) buckets.soon.push(task);
      }
      if (task.status === STATUS_BLOCKED) buckets.blocked.push(task);
      if (task.status === STATUS_DOING && task.started_at) {
        const started = fromStorage(task.started_at);
        if (started && now.getTime() - started.getTime() >= staleDays * 86400000) buckets.stale.push(task);
      }
      if (task.postpone_count > 0) buckets.postponed.push(task);
    }
    buckets.postponed.sort((a, b) => (b.postpone_count - a.postpone_count) || (a.id - b.id));
    return buckets;
  }
}

export function describeDue(task: Task, tz: string, now: Date = nowUtc()): string {
  const due = dueDatetime(task);
  if (!due) return 'без срока';
  return `${formatLocal(due, tz)} (${humanize(due, now)})`;
}
