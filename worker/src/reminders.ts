import type { Env, InlineKeyboardMarkup, Reminder, Task } from './types';
import {
  Store, REMINDER_DUE, REMINDER_DUE_SOON, REMINDER_OVERDUE, REMINDER_POSTPONE,
  isTerminal, dueDatetime, priorityLabel, PRIORITY_NAMES, STATUS_LABELS_RU,
} from './db';
import { nowUtc, formatLocal, humanize, toStorage } from './time';
import { sendMessage, esc } from './telegram';

const KIND_TITLES: Record<string, string> = {
  [REMINDER_DUE_SOON]: '⏰ Скоро срок',
  [REMINDER_DUE]: '🔔 Срок наступил',
  [REMINDER_OVERDUE]: '🚨 Задача просрочена',
  [REMINDER_POSTPONE]: '📌 Проверка перенесённой задачи',
};

export function allowedChats(env: Env): string[] {
  return (env.TELEGRAM_CHAT_ID || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export async function reminderText(store: Store, task: Task, reminder: Reminder, now = nowUtc()): Promise<string> {
  const project = task.project_id ? await store.getProject(task.project_id) : null;
  const due = dueDatetime(task);
  const lines: string[] = [];
  lines.push(`<b>${esc(KIND_TITLES[reminder.kind] || reminder.kind)}</b>`);
  lines.push('');
  lines.push(`<b>#${task.id} ${esc(task.title)}</b>`);
  lines.push(`Статус: ${esc(STATUS_LABELS_RU[task.status] || task.status)}`);
  lines.push(`Приоритет: ${esc(priorityLabel(task.priority))} (${esc(PRIORITY_NAMES[task.priority] || '')})`);
  if (project) lines.push(`Проект: ${esc(project.name)}`);
  if (due) lines.push(`Срок: ${esc(formatLocal(due, store.tz))} (${esc(humanize(due, now))})`);
  if (task.postpone_count) lines.push(`Переносилась: ${task.postpone_count} раз(а)`);
  if (task.description) {
    lines.push('');
    lines.push(esc(task.description.trim()));
  }
  return lines.join('\n');
}

export function taskButtons(taskId: number): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        { text: '✅ Готово', callback_data: `done:${taskId}` },
        { text: '▶️ В работу', callback_data: `start:${taskId}` },
      ],
      [
        { text: '⏭ Перенести', callback_data: `post:${taskId}` },
        { text: '📝 Открыть', callback_data: `show:${taskId}` },
      ],
    ],
  };
}

export async function runReminders(env: Env, opts: { now?: Date } = {}): Promise<{ sent: number; failed: number }> {
  const store = new Store(env);
  const now = opts.now ?? nowUtc();
  const chats = allowedChats(env);
  await store.ensureOverdueNags(now);
  const pending = await store.pendingReminders(now);
  let sent = 0;
  let failed = 0;

  for (const reminder of pending) {
    const task = await store.getTask(reminder.task_id);
    if (!task || isTerminal(task.status)) {
      await store.markReminder(reminder.id, 'cancelled', 'telegram', 'task is closed');
      continue;
    }
    const text = await reminderText(store, task, reminder, now);
    if (!chats.length) {
      await store.markReminder(reminder.id, 'failed', 'telegram', 'TELEGRAM_CHAT_ID is empty');
      failed++;
      continue;
    }
    let ok = true;
    let lastError: string | null = null;
    for (const chat of chats) {
      try {
        await sendMessage(env, chat, text, taskButtons(task.id));
      } catch (err) {
        ok = false;
        lastError = String((err as Error).message || err);
      }
    }
    if (!ok) {
      await store.markReminder(reminder.id, 'failed', 'telegram', lastError);
      failed++;
      continue;
    }
    await store.markReminder(reminder.id, 'sent', 'telegram', null);
    await store.recordEvent('reminded', {
      taskId: task.id, projectId: task.project_id, detail: reminder.kind,
      newValue: KIND_TITLES[reminder.kind] || reminder.kind, now,
    });
    sent++;

    const due = dueDatetime(task);
    if (due && due.getTime() <= now.getTime() && (reminder.kind === REMINDER_DUE || reminder.kind === REMINDER_OVERDUE)) {
      await store.scheduleNextOverdue(task, now);
    }
  }
  return { sent, failed };
}

export function reminderDebug(store: Store, task: Task, reminder: Reminder, now = nowUtc()): string {
  const due = dueDatetime(task);
  return `${reminder.kind} @ ${formatLocal(reminder.scheduled_at, store.tz)} (due: ${due ? toStorage(due) : '—'}, now: ${toStorage(now)})`;
}
