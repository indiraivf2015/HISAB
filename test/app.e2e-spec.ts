/**
 * End-to-end tests against a real Postgres. Needs TEST_DATABASE_URL pointing at a database you
 * don't mind losing: every table in it is wiped before the run.
 *
 * The tests build on each other (admin creates people, people create a group, and so on), so
 * they run in order inside one describe block.
 */
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { desc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { join } from 'path';
import { Pool } from 'pg';
import request from 'supertest';
import type { Db } from '../src/db/db.module';
import * as schema from '../src/db/schema';
import type { BalancesService } from '../src/groups/balances.service';
import { Agent, form, login, submit } from './helpers';

const TEST_DB = process.env.TEST_DATABASE_URL;
const describeDb = TEST_DB ? describe : describe.skip;
if (!TEST_DB) console.warn('TEST_DATABASE_URL is not set: skipping e2e tests.');

const ADMIN = { email: 'admin@test.local', password: 'admin-pass-123' };
const PW = 'their-own-password';

describeDb('Hisaab (e2e)', () => {
  let app: INestApplication;
  let db: Db;
  let balances: BalancesService;
  const ids: Record<string, string> = {};
  const agents: Record<string, Agent> = {};

  const nets = async (groupId: string) => {
    const m = await balances.groupNetBalances(groupId);
    return Object.fromEntries([...m].filter(([, v]) => v !== 0));
  };

  const latestExpenseId = async (groupId: string) => {
    const [e] = await db
      .select({ id: schema.expenses.id })
      .from(schema.expenses)
      .where(eq(schema.expenses.groupId, groupId))
      .orderBy(desc(schema.expenses.createdAt))
      .limit(1);
    return e.id;
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    // Blank PG_HOST so the PG_* settings in .env (e.g. a real RDS) can never be picked up here.
    process.env.PG_HOST = '';
    process.env.NODE_ENV = 'test';
    process.env.SESSION_SECRET = 'e2e-session-secret-0123456789';
    process.env.LOGIN_RATE_LIMIT = '1000';

    const pool = new Pool({ connectionString: TEST_DB });
    const setupDb = drizzle({ client: pool, schema });
    await migrate(setupDb, { migrationsFolder: join(__dirname, '..', 'drizzle') });
    await setupDb.execute(
      sql`truncate table activity_log, comments, expense_splits, expenses, group_members, groups, session, users restart identity cascade`,
    );
    const argon2 = await import('argon2');
    await setupDb.insert(schema.users).values({
      name: 'Asha Admin',
      email: ADMIN.email,
      role: 'admin',
      passwordHash: await argon2.hash(ADMIN.password, { type: argon2.argon2id }),
      mustChangePassword: false,
    });
    await pool.end();

    // Import after the env is set, because ConfigModule reads it at import time.
    const { AppModule } = await import('../src/app.module');
    const { configureApp } = await import('../src/app.setup');
    const { DRIZZLE } = await import('../src/db/db.module');
    const { BalancesService } = await import('../src/groups/balances.service');

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const nest = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false });
    configureApp(nest);
    await nest.init();
    app = nest;
    db = app.get<Db>(DRIZZLE);
    balances = app.get(BalancesService);
  });

  afterAll(async () => {
    await app?.close();
  });

  // ---- Auth ----------------------------------------------------------------------------------

  it('sends anonymous visitors to the login page', async () => {
    const res = await request(app.getHttpServer()).get('/groups');
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe('/login?next=%2Fgroups');
  });

  it('rejects a POST without a CSRF token', async () => {
    const res = await request(app.getHttpServer())
      .post('/login')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send(form({ email: ADMIN.email, password: ADMIN.password }));
    expect(res.status).toBe(403);
    expect(res.text).toContain('This form has expired');
  });

  it('gives the same error for a wrong password and an unknown email', async () => {
    const wrong = await login(app, ADMIN.email, 'nope-nope-nope');
    const unknown = await login(app, 'nobody@test.local', 'whatever123');
    expect(wrong.res.status).toBe(401);
    expect(unknown.res.status).toBe(401);
    expect(wrong.res.text).toContain('Invalid email or password');
    expect(unknown.res.text).toContain('Invalid email or password');
  });

  it('logs the admin in and out', async () => {
    const { agent, res } = await login(app, ADMIN.email, ADMIN.password);
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe('/');
    expect((await agent.get('/')).status).toBe(200);

    const out = await submit(agent, '/', '/logout', {});
    expect(out.status).toBe(303);
    expect((await agent.get('/')).headers.location).toBe('/login');

    agents.admin = (await login(app, ADMIN.email, ADMIN.password)).agent;
  });

  // ---- Admin ---------------------------------------------------------------------------------

  it('lets the admin create people', async () => {
    for (const [key, name] of [
      ['ravi', 'Ravi'],
      ['priya', 'Priya'],
      ['sam', 'Sam'],
      ['outsider', 'Olu'],
    ]) {
      const res = await submit(agents.admin, '/admin/users/new', '/admin/users', {
        name,
        email: `${key}@test.local`,
        role: 'member',
        password: 'temporary-123',
      });
      expect(res.status).toBe(303);
      const [u] = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.email, `${key}@test.local`));
      expect(u.mustChangePassword).toBe(true);
      ids[key] = u.id;
    }
  });

  it('refuses a duplicate email and keeps the form input', async () => {
    const res = await submit(agents.admin, '/admin/users/new', '/admin/users', {
      name: 'Ravi Again',
      email: 'RAVI@test.local',
      role: 'member',
      password: 'temporary-123',
    });
    expect(res.status).toBe(422);
    expect(res.text).toContain('Someone already has this email');
    expect(res.text).toContain('value="Ravi Again"');
  });

  it('forces a password change on first login', async () => {
    for (const key of ['ravi', 'priya', 'sam', 'outsider']) {
      const { agent, res } = await login(app, `${key}@test.local`, 'temporary-123');
      expect(res.headers.location).toBe('/change-password');
      const blocked = await agent.get('/groups');
      expect(blocked.status).toBe(303);
      expect(blocked.headers.location).toBe('/change-password?next=%2Fgroups');

      const changed = await submit(agent, '/change-password', '/change-password', {
        current: 'temporary-123',
        password: PW,
        confirm: PW,
      });
      expect(changed.status).toBe(303);
      expect((await agent.get('/groups')).status).toBe(200);
      agents[key] = agent;
    }
  });

  it('blocks members from /admin', async () => {
    expect((await agents.ravi.get('/admin/users')).status).toBe(403);
    expect((await agents.ravi.get('/admin/groups')).status).toBe(403);
    const res = await submit(agents.ravi, '/', `/admin/users/${ids.sam}/deactivate`, {});
    expect(res.status).toBe(403);
  });

  // ---- Groups --------------------------------------------------------------------------------

  it('creates a group with members', async () => {
    const res = await submit(agents.ravi, '/groups/new', '/groups', {
      name: 'Goa trip',
      'members[]': [ids.priya, ids.sam],
    });
    expect(res.status).toBe(303);
    ids.group = res.headers.location.split('/').pop() as string;
    const page = await agents.priya.get(`/groups/${ids.group}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('Goa trip');
    expect(page.text).toContain('No expenses yet');
  });

  it('keeps non-members out of the group', async () => {
    expect((await agents.outsider.get(`/groups/${ids.group}`)).status).toBe(403);
    expect((await agents.outsider.get(`/groups/${ids.group}/expenses/new`)).status).toBe(403);
    expect((await agents.outsider.get(`/groups/${ids.group}/export.csv`)).status).toBe(403);
    expect((await agents.outsider.get('/groups/not-a-uuid')).status).toBe(404);
  });

  // ---- Expenses ------------------------------------------------------------------------------

  const expenseForm = (over: Record<string, string>) => ({
    description: 'Something',
    amount: '0',
    date: '2026-11-01',
    category: 'General',
    payer: ids.ravi,
    method: 'equal',
    notes: '',
    ...over,
  });
  const newExpensePage = () => `/groups/${ids.group}/expenses/new`;
  const addExpense = (agent: Agent, body: Record<string, string>) =>
    submit(agent, newExpensePage(), `/groups/${ids.group}/expenses`, body);

  it('splits equally, with the extra paisa going to the lowest id', async () => {
    const res = await addExpense(
      agents.ravi,
      expenseForm({
        description: 'Dinner',
        amount: '100',
        category: 'Food & drink',
        [`include[${ids.ravi}]`]: '1',
        [`include[${ids.priya}]`]: '1',
        [`include[${ids.sam}]`]: '1',
      }),
    );
    expect(res.status).toBe(303);
    const splits = await db
      .select()
      .from(schema.expenseSplits)
      .where(eq(schema.expenseSplits.expenseId, await latestExpenseId(ids.group)));
    const owed = splits.map((s) => s.owedMinor).sort((a, b) => b - a);
    expect(owed).toEqual([3334, 3333, 3333]);
    const n = await nets(ids.group);
    expect(n[ids.ravi]).toBe(10000 - splits.find((s) => s.userId === ids.ravi)!.owedMinor);
  });

  it('re-renders the form with errors and keeps what was typed', async () => {
    const res = await addExpense(
      agents.ravi,
      expenseForm({
        description: 'Cab',
        amount: '50',
        method: 'exact',
        [`include[${ids.ravi}]`]: '1',
        [`include[${ids.priya}]`]: '1',
        [`exact[${ids.ravi}]`]: '25',
        [`exact[${ids.priya}]`]: '12.50',
      }),
    );
    expect(res.status).toBe(422);
    expect(res.text).toContain('₹12.50 left to assign');
    expect(res.text).toContain('value="Cab"');
    expect(res.text).toContain('value="12.50"');
  });

  it('handles exact, percent and shares splits and multiple payers', async () => {
    const before = await nets(ids.group);

    // Exact: Priya pays 500; Ravi owes 300, Sam 200
    await addExpense(
      agents.priya,
      expenseForm({
        description: 'Tickets',
        amount: '500',
        payer: ids.priya,
        method: 'exact',
        [`include[${ids.ravi}]`]: '1',
        [`include[${ids.sam}]`]: '1',
        [`exact[${ids.ravi}]`]: '300',
        [`exact[${ids.sam}]`]: '200',
      }),
    );
    // Percent: Sam pays 1000; 50 / 25 / 25
    await addExpense(
      agents.sam,
      expenseForm({
        description: 'Hotel',
        amount: '1,000',
        payer: ids.sam,
        method: 'percent',
        [`include[${ids.ravi}]`]: '1',
        [`include[${ids.priya}]`]: '1',
        [`include[${ids.sam}]`]: '1',
        [`percent[${ids.ravi}]`]: '50',
        [`percent[${ids.priya}]`]: '25',
        [`percent[${ids.sam}]`]: '25',
      }),
    );
    // Shares 2:1:1, two payers: Ravi 600 + Priya 200 = 800
    const res = await addExpense(
      agents.ravi,
      expenseForm({
        description: 'Scooter rental',
        amount: '800',
        payer: 'multiple',
        [`paid[${ids.ravi}]`]: '600',
        [`paid[${ids.priya}]`]: '200',
        method: 'shares',
        [`include[${ids.ravi}]`]: '1',
        [`include[${ids.priya}]`]: '1',
        [`include[${ids.sam}]`]: '1',
        [`shares[${ids.ravi}]`]: '2',
        [`shares[${ids.priya}]`]: '1',
        [`shares[${ids.sam}]`]: '1',
      }),
    );
    expect(res.status).toBe(303);

    const after = await nets(ids.group);
    const delta = (k: string) => (after[ids[k]] ?? 0) - (before[ids[k]] ?? 0);
    // Ravi: -300 (tickets) -500 (hotel) +600-400 (scooter) = -600
    expect(delta('ravi')).toBe(-60000);
    // Priya: +500 (tickets) -250 (hotel) +200-200 (scooter) = +250
    expect(delta('priya')).toBe(25000);
    // Sam: -200 (tickets) +750 (hotel) -200 (scooter) = +350
    expect(delta('sam')).toBe(35000);
    expect(Object.values(after).reduce((s, v) => s + v, 0)).toBe(0);
  });

  it('updates balances when an expense is edited, deleted and restored', async () => {
    const start = await nets(ids.group);
    const id = await latestExpenseId(ids.group); // Scooter rental

    const edit = await submit(agents.sam, `/expenses/${id}/edit`, `/expenses/${id}`, {
      description: 'Scooter rental',
      amount: '800',
      date: '2026-11-01',
      category: 'Transport',
      payer: ids.ravi,
      method: 'equal',
      notes: 'Two scooters, two days',
      [`include[${ids.ravi}]`]: '1',
      [`include[${ids.sam}]`]: '1',
    });
    expect(edit.status).toBe(303);
    const edited = await nets(ids.group);
    expect(edited).not.toEqual(start);

    const [log] = await db
      .select()
      .from(schema.activityLog)
      .where(eq(schema.activityLog.expenseId, id))
      .orderBy(desc(schema.activityLog.createdAt))
      .limit(1);
    expect(log.action).toBe('expense_edited');
    expect(log.details).toHaveProperty('before');
    expect(log.details).toHaveProperty('after');

    const del = await submit(agents.priya, `/expenses/${id}/delete`, `/expenses/${id}/delete`, {});
    expect(del.status).toBe(303);
    const withoutIt = await nets(ids.group);
    expect(withoutIt[ids.ravi] ?? 0).toBe((edited[ids.ravi] ?? 0) - 40000);

    const restore = await submit(agents.priya, `/expenses/${id}`, `/expenses/${id}/restore`, {});
    expect(restore.status).toBe(303);
    expect(await nets(ids.group)).toEqual(edited);
  });

  it('keeps non-members away from expenses', async () => {
    const id = await latestExpenseId(ids.group);
    expect((await agents.outsider.get(`/expenses/${id}`)).status).toBe(403);
    const res = await submit(agents.outsider, '/', `/expenses/${id}/delete`, {});
    expect(res.status).toBe(403);
  });

  it('takes comments and shows them', async () => {
    const id = await latestExpenseId(ids.group);
    await submit(agents.priya, `/expenses/${id}`, `/expenses/${id}/comments`, {
      body: 'Mine had a flat tyre',
    });
    const page = await agents.ravi.get(`/expenses/${id}`);
    expect(page.text).toContain('Mine had a flat tyre');
  });

  it('shows the same totals in the CSV as on screen', async () => {
    const res = await agents.ravi.get(`/groups/${ids.group}/export.csv`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    const lines = res.text.replace(String.fromCharCode(0xfeff), '').trim().split('\r\n');
    const header = lines[0].split(',');
    const total = lines[lines.length - 1].split(',');
    expect(total[1]).toBe('Total balance');
    const n = await nets(ids.group);
    for (const [key, name] of [
      ['ravi', 'Ravi'],
      ['priya', 'Priya'],
      ['sam', 'Sam'],
    ]) {
      const col = header.indexOf(name);
      expect(Math.round(Number(total[col]) * 100)).toBe(n[ids[key]] ?? 0);
    }
  });

  it('toggles simplify debts without changing anyone’s net', async () => {
    const before = await nets(ids.group);
    const off = await submit(agents.ravi, `/groups/${ids.group}`, `/groups/${ids.group}/settings`, {
      name: 'Goa trip',
    });
    expect(off.status).toBe(303);
    const [g] = await db.select().from(schema.groups).where(eq(schema.groups.id, ids.group));
    expect(g.simplifyDebts).toBe(false);
    expect(await nets(ids.group)).toEqual(before);
    expect((await agents.ravi.get(`/groups/${ids.group}`)).text).toContain(
      '<span class="aside">per expense</span>',
    );

    await submit(agents.ravi, `/groups/${ids.group}`, `/groups/${ids.group}/settings`, {
      name: 'Goa trip',
      simplify: '1',
    });
  });

  it('refuses to remove someone with a balance', async () => {
    const res = await submit(
      agents.ravi,
      `/groups/${ids.group}`,
      `/groups/${ids.group}/members/${ids.sam}/remove`,
      {},
    );
    expect(res.status).toBe(303);
    const [m] = await db
      .select()
      .from(schema.groupMembers)
      .where(
        sql`${schema.groupMembers.groupId} = ${ids.group} and ${schema.groupMembers.userId} = ${ids.sam}`,
      );
    expect(m.leftAt).toBeNull();
  });

  it('settles everyone to zero using the suggested payments', async () => {
    const group = (await db.select().from(schema.groups).where(eq(schema.groups.id, ids.group)))[0];
    const { debts } = await balances.groupState(group);
    expect(debts.length).toBeGreaterThan(0);
    expect(debts.length).toBeLessThanOrEqual(2); // 3 people → at most 2 transfers

    for (const t of debts) {
      const amount = `${Math.floor(t.amountMinor / 100)}.${String(t.amountMinor % 100).padStart(2, '0')}`;
      const res = await submit(
        agents.ravi,
        `/groups/${ids.group}/settle?from=${t.from}&to=${t.to}&amount=${amount}`,
        `/groups/${ids.group}/settle`,
        { from: t.from, to: t.to, amount, date: '2026-11-20', notes: 'UPI' },
      );
      expect(res.status).toBe(303);
    }
    expect(await nets(ids.group)).toEqual({});
    expect((await agents.priya.get(`/groups/${ids.group}`)).text).toContain(
      'Everyone is settled up.',
    );
  });

  it('allows removing a member once they are settled', async () => {
    const res = await submit(
      agents.ravi,
      `/groups/${ids.group}`,
      `/groups/${ids.group}/members/${ids.sam}/remove`,
      {},
    );
    expect(res.status).toBe(303);
    expect((await agents.sam.get(`/groups/${ids.group}`)).status).toBe(403);
  });

  // ---- Deactivation --------------------------------------------------------------------------

  it('logs out and locks out a deactivated user', async () => {
    const res = await submit(
      agents.admin,
      `/admin/users/${ids.priya}/deactivate`,
      `/admin/users/${ids.priya}/deactivate`,
      {},
    );
    expect(res.status).toBe(303);

    const existing = await agents.priya.get('/');
    expect(existing.status).toBe(303);
    expect(existing.headers.location).toBe('/login');

    const again = await login(app, 'priya@test.local', PW);
    expect(again.res.status).toBe(401);
    expect(again.res.text).toContain('Invalid email or password');

    // History survives
    const page = await agents.ravi.get(`/groups/${ids.group}`);
    expect(page.text).toContain('Priya');
  });

  it('lets a reactivated user back in', async () => {
    await submit(agents.admin, '/admin/users', `/admin/users/${ids.priya}/reactivate`, {});
    const { res } = await login(app, 'priya@test.local', PW);
    expect(res.status).toBe(303);
  });

  // ---- Share links ---------------------------------------------------------------------------

  const tokenOf = async (groupId: string) =>
    (await db.select().from(schema.groups).where(eq(schema.groups.id, groupId)))[0]
      .inviteToken as string;

  it('shows the share link on the group page', async () => {
    const token = await tokenOf(ids.group);
    expect(token).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    expect((await agents.ravi.get(`/groups/${ids.group}`)).text).toContain(`/join/${token}`);
  });

  it('sends a logged-out visitor to log in, then back to the link', async () => {
    const token = await tokenOf(ids.group);
    const res = await request(app.getHttpServer()).get(`/join/${token}`);
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe(`/login?next=${encodeURIComponent(`/join/${token}`)}`);

    const page = await request(app.getHttpServer()).get(res.headers.location);
    expect(page.text).toContain('You’ve been invited to a group');

    // An account the admin never created still can't get in.
    const stranger = await login(app, 'stranger@test.local', 'whatever-123');
    expect(stranger.res.status).toBe(401);
  });

  it('keeps the link through a first-login password change', async () => {
    const token = await tokenOf(ids.group);
    await submit(agents.admin, '/admin/users/new', '/admin/users', {
      name: 'Neha',
      email: 'neha@test.local',
      role: 'member',
      password: 'temporary-123',
    });
    const agent = request.agent(app.getHttpServer());
    const loginRes = await submit(agent, `/login?next=/join/${token}`, '/login', {
      email: 'neha@test.local',
      password: 'temporary-123',
      next: `/join/${token}`,
    });
    expect(loginRes.headers.location).toBe(
      `/change-password?next=${encodeURIComponent(`/join/${token}`)}`,
    );
    const changed = await submit(agent, loginRes.headers.location, '/change-password', {
      current: 'temporary-123',
      password: PW,
      confirm: PW,
      next: `/join/${token}`,
    });
    expect(changed.headers.location).toBe(`/join/${token}`);
  });

  it('lets an existing account join with one click', async () => {
    const token = await tokenOf(ids.group);
    const page = await agents.outsider.get(`/join/${token}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('Join group');

    const res = await submit(agents.outsider, `/join/${token}`, `/join/${token}`, {});
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe(`/groups/${ids.group}`);
    expect((await agents.outsider.get(`/groups/${ids.group}`)).status).toBe(200);

    // Opening it again just goes to the group.
    const again = await agents.outsider.get(`/join/${token}`);
    expect(again.headers.location).toBe(`/groups/${ids.group}`);
  });

  it('kills the old link when a member resets it', async () => {
    const old = await tokenOf(ids.group);
    const res = await submit(
      agents.ravi,
      `/groups/${ids.group}`,
      `/groups/${ids.group}/invite/reset`,
      {},
    );
    expect(res.status).toBe(303);
    const fresh = await tokenOf(ids.group);
    expect(fresh).not.toBe(old);
    expect((await agents.sam.get(`/join/${old}`)).status).toBe(404);
    expect((await agents.sam.get(`/join/${fresh}`)).status).toBe(200);
    expect((await agents.sam.get('/join/not-a-real-token-at-all')).status).toBe(404);
  });

  it('does not let a non-member reset the link', async () => {
    const res = await submit(agents.sam, '/', `/groups/${ids.group}/invite/reset`, {});
    expect(res.status).toBe(403);
  });
});
