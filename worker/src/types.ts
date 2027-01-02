export interface Env {
  DB: D1Database;
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_CHAT_ID: string;
  WEBHOOK_SECRET: string;
  DASHBOARD_KEY: string;
  ORDO_TZ?: string;
  ORDO_DUE_TIME?: string;
  REMINDER_BEFORE?: string;
  REMINDER_NAG_INTERVAL?: string;
  REMINDER_POSTPONE_RECHECK?: string;
}

export type TaskStatus = 'todo' | 'doing' | 'blocked' | 'done' | 'cancelled';

export interface Project {
  id: number;
  name: string;
  description: string;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface Task {
  id: number;
  project_id: number | null;
  title: string;
  description: string;
  status: TaskStatus;
  priority: number;
  due_at: string | null;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  done_at: string | null;
  postpone_count: number;
  last_postponed_at: string | null;
}

export interface Comment {
  id: number;
  task_id: number;
  body: string;
  kind: string;
  created_at: string;
}

export interface EventRow {
  id: number;
  task_id: number | null;
  project_id: number | null;
  kind: string;
  detail: string;
  old_value: string | null;
  new_value: string | null;
  created_at: string;
}

export interface Reminder {
  id: number;
  task_id: number;
  kind: string;
  scheduled_at: string;
  status: string;
  channel: string | null;
  attempts: number;
  sent_at: string | null;
  last_error: string | null;
  created_at: string;
}

export interface TgUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  username?: string;
}

export interface TgChat {
  id: number;
  type?: string;
  title?: string;
}

export interface TgMessage {
  message_id: number;
  from?: TgUser;
  chat: TgChat;
  date?: number;
  text?: string;
}

export interface TgCallbackQuery {
  id: string;
  from: TgUser;
  message?: TgMessage;
  data?: string;
}

export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  edited_message?: TgMessage;
  callback_query?: TgCallbackQuery;
}

export interface InlineKeyboardButton {
  text: string;
  callback_data?: string;
  url?: string;
}

export interface InlineKeyboardMarkup {
  inline_keyboard: InlineKeyboardButton[][];
}

export interface ReplyMarkup {
  reply_markup?: InlineKeyboardMarkup | { remove_keyboard: boolean };
}
