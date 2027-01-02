import type { Env, TgUpdate } from './types';
import { Store } from './db';
import { handleUpdate } from './bot';
import { runReminders } from './reminders';
import { tgCall, setMyCommands } from './telegram';
import {
  renderDashboard, handleDashboardAction, loginPage, isAuthorized,
} from './dashboard';

const json = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });

const html = (body: string, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(body, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', ...headers },
  });

function redirect(location: string, headers: Record<string, string> = {}): Response {
  return new Response(null, { status: 303, headers: { location, ...headers } });
}

async function setupWebhook(env: Env, origin: string): Promise<Record<string, unknown>> {
  const webhookUrl = `${origin}/webhook`;
  const setWebhook = await tgCall(env, 'setWebhook', {
    url: webhookUrl,
    secret_token: env.WEBHOOK_SECRET || undefined,
    allowed_updates: ['message', 'edited_message', 'callback_query'],
    drop_pending_updates: false,
  });
  await setMyCommands(env);
  const info = await tgCall(env, 'getWebhookInfo');
  return { ok: true, webhook_url: webhookUrl, setWebhook, info };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (request.method === 'GET' && (path === '/health' || path === '/ping')) {
        return json({ ok: true, service: 'ordo' });
      }

      // Telegram webhook
      if (request.method === 'POST' && path === '/webhook') {
        if (env.WEBHOOK_SECRET) {
          const token = request.headers.get('x-telegram-bot-api-secret-token');
          if (token !== env.WEBHOOK_SECRET) return json({ ok: false, error: 'forbidden' }, 403);
        }
        const update = await request.json() as TgUpdate;
        // Always answer Telegram quickly; errors are logged, not retried forever.
        try {
          await handleUpdate(env, update);
        } catch (err) {
          console.error('update handling failed', err);
        }
        return json({ ok: true });
      }

      // One-time Telegram setup: GET /setup?secret=WEBHOOK_SECRET
      if (request.method === 'GET' && path === '/setup') {
        if (!env.WEBHOOK_SECRET || url.searchParams.get('secret') !== env.WEBHOOK_SECRET) {
          return json({ ok: false, error: 'forbidden' }, 403);
        }
        const result = await setupWebhook(env, url.origin);
        return json(result);
      }

      // Dashboard
      if ((request.method === 'GET' && (path === '/' || path === '/dashboard' || path === '/login'))) {
        if (!env.DASHBOARD_KEY) {
          return html('<!doctype html><meta charset="utf-8"><p>DASHBOARD_KEY не настроен. Задай секрет: <code>wrangler secret put DASHBOARD_KEY</code></p>', 503);
        }
        if (!isAuthorized(request, env)) return html(loginPage());
        const flash = url.searchParams.get('flash') || '';
        const store = new Store(env);
        return html(await renderDashboard(store, flash));
      }

      if (request.method === 'POST' && path === '/dashboard/login') {
        const form = await request.formData();
        const key = String(form.get('key') || '');
        if (!env.DASHBOARD_KEY || key !== env.DASHBOARD_KEY) {
          return html(loginPage('Неверный ключ'), 401);
        }
        return redirect('/dashboard', {
          'set-cookie': `ordo_key=${encodeURIComponent(key)}; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000; Path=/`,
        });
      }

      if (request.method === 'POST' && path === '/dashboard/logout') {
        return redirect('/dashboard', {
          'set-cookie': 'ordo_key=; HttpOnly; Secure; SameSite=Lax; Max-Age=0; Path=/',
        });
      }

      if (request.method === 'POST' && path === '/dashboard/action') {
        if (!isAuthorized(request, env)) return html(loginPage('Нужно войти'), 401);
        const form = await request.formData();
        const store = new Store(env);
        try {
          const flash = await handleDashboardAction(env, form);
          return redirect(`/dashboard?flash=${encodeURIComponent(flash)}`);
        } catch (err) {
          const message = String((err as Error)?.message || err);
          return html(await renderDashboard(store, `⚠️ ${message}`), 400);
        }
      }

      if (request.method === 'GET' && path === '/api/tasks') {
        if (!isAuthorized(request, env)) return json({ ok: false, error: 'forbidden' }, 403);
        const store = new Store(env);
        const tasks = await store.listTasks({ includeDone: true, limit: 1000 });
        const projects = await store.listProjects(true);
        return json({ ok: true, tasks, projects });
      }

      return json({ ok: false, error: 'not found' }, 404);
    } catch (err) {
      console.error('fetch error', err);
      return json({ ok: false, error: String((err as Error)?.message || err) }, 500);
    }
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      (async () => {
        const store = new Store(env);
        await store.setMeta('cron.last_run', new Date().toISOString());
        const res = await runReminders(env);
        await store.setMeta('cron.last_result', JSON.stringify(res));
        console.log('reminders done', res);
      })().catch((err) => console.error('reminders failed', err)),
    );
  },
} satisfies ExportedHandler<Env>;
