import type { Env, InlineKeyboardMarkup } from './types';

const API_BASE = 'https://api.telegram.org';
const MAX_LEN = 4000;

export function esc(text: unknown): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function chunkText(text: string, limit = MAX_LEN): string[] {
  if (text.length <= limit) return [text];
  const chunks: string[] = [];
  let current = '';
  for (let line of text.split(/(?<=\n)/)) {
    while (line.length > limit) {
      if (current) { chunks.push(current); current = ''; }
      chunks.push(line.slice(0, limit));
      line = line.slice(limit);
    }
    if (current.length + line.length > limit) {
      chunks.push(current);
      current = line;
    } else {
      current += line;
    }
  }
  if (current || !chunks.length) chunks.push(current);
  return chunks;
}

export async function tgCall(env: Env, method: string, payload: Record<string, unknown> = {}): Promise<any> {
  if (!env.TELEGRAM_BOT_TOKEN) throw new Error('TELEGRAM_BOT_TOKEN is not configured');
  const res = await fetch(`${API_BASE}/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body: any = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
  if (!body.ok) throw new Error(`telegram ${method}: ${body.description || 'unknown error'}`);
  return body.result;
}

export async function sendMessage(
  env: Env,
  chatId: number | string,
  text: string,
  markup?: InlineKeyboardMarkup,
  disableNotification = false,
): Promise<void> {
  const parts = chunkText(text);
  for (let i = 0; i < parts.length; i++) {
    const payload: Record<string, unknown> = {
      chat_id: chatId,
      text: parts[i],
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    };
    if (disableNotification) payload.disable_notification = true;
    if (markup && i === parts.length - 1) payload.reply_markup = markup;
    await tgCall(env, 'sendMessage', payload);
  }
}

export async function editMessage(
  env: Env,
  chatId: number | string,
  messageId: number,
  text: string,
  markup?: InlineKeyboardMarkup,
): Promise<void> {
  try {
    await tgCall(env, 'editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      ...(markup ? { reply_markup: markup } : {}),
    });
  } catch (err) {
    // "message is not modified" is harmless
    const msg = String((err as Error).message || '');
    if (!msg.includes('message is not modified')) throw err;
  }
}

export async function answerCallback(
  env: Env,
  callbackId: string,
  text?: string,
  alert = false,
): Promise<void> {
  try {
    await tgCall(env, 'answerCallbackQuery', {
      callback_query_id: callbackId,
      ...(text ? { text: text.slice(0, 200) } : {}),
      ...(alert ? { show_alert: true } : {}),
    });
  } catch {
    // never fail the update over a callback acknowledgement
  }
}

export async function setMyCommands(env: Env): Promise<void> {
  const commands = [
    { command: 'add', description: 'Добавить задачу' },
    { command: 'list', description: 'Список задач' },
    { command: 'show', description: 'Задача подробно' },
    { command: 'check', description: 'Что требует внимания' },
    { command: 'done', description: 'Закрыть задачу' },
    { command: 'cancel', description: 'Отменить задачу' },
    { command: 'postpone', description: 'Перенести срок' },
    { command: 'edit', description: 'Редактировать задачу' },
    { command: 'move', description: 'Перенести в другой проект' },
    { command: 'rm', description: 'Удалить задачу' },
    { command: 'projects', description: 'Проекты' },
    { command: 'history', description: 'История задачи' },
    { command: 'comment', description: 'Комментарий к задаче' },
    { command: 'help', description: 'Справка' },
  ];
  await tgCall(env, 'setMyCommands', { commands });
}
