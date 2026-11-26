import type { INestApplication } from '@nestjs/common';
import request from 'supertest';

export type Agent = ReturnType<typeof request.agent>;
export type FormBody = Record<string, string | string[] | undefined>;

/** URL-encode a form body. Keys like `include[<uuid>]` are passed through as-is. */
export function form(body: FormBody): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(body)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) v.forEach((x) => p.append(k, x));
    else p.append(k, v);
  }
  return p.toString();
}

export function csrfFrom(html: string): string {
  const m = /name="_csrf" value="([^"]+)"/.exec(html);
  if (!m) throw new Error('No CSRF token on page');
  return m[1];
}

/** GET a page, read its CSRF token, POST the form. */
export async function submit(agent: Agent, pagePath: string, action: string, body: FormBody) {
  const page = await agent.get(pagePath);
  const token = csrfFrom(page.text);
  return agent
    .post(action)
    .set('Content-Type', 'application/x-www-form-urlencoded')
    .send(form({ ...body, _csrf: token }));
}

export async function login(
  app: INestApplication,
  email: string,
  password: string,
): Promise<{ agent: Agent; res: request.Response }> {
  const agent = request.agent(app.getHttpServer());
  const res = await submit(agent, '/login', '/login', { email, password });
  return { agent, res };
}
