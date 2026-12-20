import { Database } from 'bun:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import type { ApprovalReply, OpenCodeInstanceInput, OpenCodeSessionRef, SpeechProviderInput } from '@assistant/protocol';
import { closeSync, fchmodSync, mkdirSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Envelope, EventPayloads, EventType, Profile, Task } from '@assistant/protocol';

export interface Device { id: string; name: string; createdAt: number; revoked: number | null }
export interface TaskRow extends Task {
  adapter: string; directory?: string; remoteId?: string; promptId?: string; previousPromptId?: string; operation?: 'start' | 'amend' | 'cancel';
  requestKey: string; nativeDefaultAgent?: boolean; repository?: string; announced?: boolean; mockReply?: ApprovalReply;
}
type EventRow = { seq: number; body: string };
const digest = (secret: string) => createHash('sha256').update(secret).digest('hex');
const parse = <T>(source: string) => JSON.parse(source) as T;

export class Store {
  readonly db: Database;
  readonly instanceId: string;

  constructor(path: string) {
    if (path !== ':memory:') {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const file = openSync(path, 'a', 0o600);
      try { fchmodSync(file, 0o600); } finally { closeSync(file); }
    }
    this.db = new Database(path, { create: true, strict: true });
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 3500;
      CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, token TEXT NOT NULL UNIQUE, createdAt INTEGER NOT NULL, revoked INTEGER);
      CREATE TABLE IF NOT EXISTS pairing (code TEXT PRIMARY KEY, expires INTEGER NOT NULL, issuer TEXT);
      CREATE TABLE IF NOT EXISTS opencode_connections (id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS speech_connections (id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS profiles (id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, device TEXT NOT NULL, profile TEXT NOT NULL, started INTEGER NOT NULL, ended INTEGER, summary TEXT NOT NULL DEFAULT '');
      CREATE TABLE IF NOT EXISTS opencode_session_profiles (
        instance TEXT NOT NULL, session TEXT NOT NULL, profile TEXT NOT NULL, PRIMARY KEY (instance, session)
      );
      CREATE TABLE IF NOT EXISTS voice_sessions (
        device TEXT NOT NULL, profile TEXT NOT NULL, route TEXT NOT NULL, instance TEXT NOT NULL, session TEXT NOT NULL,
        PRIMARY KEY (device, profile)
      );
      CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, request_key TEXT NOT NULL UNIQUE, updated INTEGER NOT NULL, status TEXT NOT NULL, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, audience TEXT, body TEXT NOT NULL);
    `);
    this.db.run("INSERT OR IGNORE INTO metadata VALUES ('instance', ?)", [crypto.randomUUID()]);
    this.instanceId = this.db.query<{ value: string }, []>("SELECT value FROM metadata WHERE key='instance'").get()!.value;
  }

  issueCode(issuer: string | null = null) {
    const code = randomBytes(5).toString('hex').toUpperCase();
    const expires = Date.now() + 300_000;
    this.db.run('DELETE FROM pairing WHERE expires < ?', [Date.now()]);
    this.db.run('INSERT INTO pairing VALUES (?, ?, ?)', [digest(code), expires, issuer]);
    return { code, expires };
  }

  pair(code: string, name: string) {
    const id = crypto.randomUUID();
    const token = randomBytes(32).toString('base64url');
    return this.db.transaction(() => {
      const removed = this.db.run(`DELETE FROM pairing WHERE code=? AND expires > ?
        AND (issuer IS NULL OR EXISTS (SELECT 1 FROM devices WHERE id=issuer AND revoked IS NULL))`, [
        digest(code.trim().toUpperCase()), Date.now()
      ]);
      if (!removed.changes) return;
      this.db.run('INSERT INTO devices VALUES (?, ?, ?, ?, NULL)', [id, name, digest(token), Date.now()]);
      return { id, token };
    }).immediate();
  }

  authenticate(token: string) {
    return this.db.query<Device, [string]>(
      'SELECT id, name, createdAt, revoked FROM devices WHERE token=? AND revoked IS NULL'
    ).get(digest(token));
  }
  devices() {
    return this.db.query<Device, []>('SELECT id, name, createdAt, revoked FROM devices ORDER BY createdAt').all();
  }
  revoke(id: string) {
    return this.db.transaction(() => {
      this.db.run('DELETE FROM pairing WHERE issuer=?', [id]);
      return Boolean(this.db.run('UPDATE devices SET revoked=? WHERE id=? AND revoked IS NULL', [Date.now(), id]).changes);
    })();
  }

  connections() {
    return this.db.query<{ id: string; body: string }, []>('SELECT * FROM opencode_connections ORDER BY id').all()
      .map(({ id, body }) => ({ id, connection: parse<OpenCodeInstanceInput>(body) }));
  }
  saveConnection(id: string, connection: OpenCodeInstanceInput) {
    this.db.run('INSERT INTO opencode_connections VALUES (?, ?)', [id, JSON.stringify(connection)]);
  }
  speechConnections() {
    return this.db.query<{ id: string; body: string }, []>('SELECT * FROM speech_connections ORDER BY id').all()
      .map(({ id, body }) => ({ id, connection: parse<SpeechProviderInput>(body) }));
  }
  saveSpeechConnection(id: string, connection: SpeechProviderInput) {
    this.db.run('INSERT INTO speech_connections VALUES (?, ?)', [id, JSON.stringify(connection)]);
  }

  profiles() {
    return this.db.query<{ id: string; body: string }, []>('SELECT * FROM profiles ORDER BY id').all()
      .map(({ id, body }) => ({ id, profile: parse<Profile>(body) }));
  }
  profile(id: string) {
    const row = this.db.query<{ body: string }, [string]>('SELECT body FROM profiles WHERE id=?').get(id);
    return row && parse<Profile>(row.body);
  }
  saveProfile(id: string, profile: Profile) {
    this.db.run('INSERT INTO profiles VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body', [id, JSON.stringify(profile)]);
    return id;
  }

  startConversation(id: string, device: string, profile: string) {
    this.db.run('INSERT INTO conversations (id, device, profile, started) VALUES (?, ?, ?, ?)', [id, device, profile, Date.now()]);
  }
  transferConversation(id: string, device: string) {
    this.db.run('UPDATE conversations SET device=? WHERE id=? AND ended IS NULL', [device, id]);
  }
  conversationProfile(id: string) {
    return this.db.query<{ profile: string }, [string]>('SELECT profile FROM conversations WHERE id=?').get(id)?.profile;
  }
  sessionProfile(instance: string, session: string) {
    return this.db.query<{ profile: string }, [string, string]>(
      'SELECT profile FROM opencode_session_profiles WHERE instance=? AND session=?'
    ).get(instance, session)?.profile;
  }
  linkSessionProfile(instance: string, session: string, profile: string) {
    this.db.run('INSERT OR IGNORE INTO opencode_session_profiles VALUES (?, ?, ?)', [instance, session, profile]);
    return this.sessionProfile(instance, session);
  }
  rememberVoiceSession(device: string, profile: string, route: string, session: OpenCodeSessionRef) {
    this.db.run(`INSERT INTO voice_sessions VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(device, profile) DO UPDATE SET route=excluded.route, instance=excluded.instance, session=excluded.session`,
      [device, profile, route, session.instanceId, session.id]);
  }
  voiceSession(device: string, profile: string, route: string) {
    return this.db.query<OpenCodeSessionRef, [string, string, string]>(`
      SELECT instance AS instanceId, session AS id FROM voice_sessions WHERE device=? AND profile=? AND route=?`
    ).get(device, profile, route) ?? undefined;
  }
  previousVoiceSession(device: string, profile: string, instance: string) {
    // Older stores linked generated OpenCode IDs to each profile but did not record its route.
    return this.db.query<OpenCodeSessionRef, [string, string, string]>(`
      SELECT p.instance AS instanceId, p.session AS id FROM conversations c
      JOIN opencode_session_profiles p ON p.session='ses_' || replace(c.id, '-', '') AND p.profile=c.profile
      WHERE c.device=? AND c.profile=? AND p.instance=?
        AND NOT EXISTS (SELECT 1 FROM voice_sessions v WHERE v.device=c.device AND v.profile=c.profile)
      ORDER BY c.started DESC LIMIT 1
    `).get(device, profile, instance) ?? undefined;
  }
  endConversation(id: string) {
    this.db.run('UPDATE conversations SET ended=? WHERE id=? AND ended IS NULL', [Date.now(), id]);
  }
  staleConversations() {
    return this.db.query<{ id: string; device: string }, []>('SELECT id, device FROM conversations WHERE ended IS NULL').all();
  }
  saveSummary(id: string, summary: string) {
    this.db.run('UPDATE conversations SET summary=? WHERE id=?', [summary, id]);
  }

  task(id: string) {
    const row = this.db.query<{ body: string }, [string]>('SELECT body FROM tasks WHERE id=?').get(id);
    return row && parse<TaskRow>(row.body);
  }
  findRequest(key: string) {
    const row = this.db.query<{ body: string }, [string]>('SELECT body FROM tasks WHERE request_key=?').get(key);
    return row && parse<TaskRow>(row.body);
  }
  tasks(activeOnly = false) {
    const sql = activeOnly
      ? "SELECT body FROM tasks WHERE status IN ('starting', 'running', 'awaiting') ORDER BY updated DESC"
      : 'SELECT body FROM tasks ORDER BY updated DESC';
    return this.db.query<{ body: string }, []>(sql).all().map(({ body }) => parse<TaskRow>(body));
  }
  saveTask(task: TaskRow) {
    this.db.run(`INSERT INTO tasks VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET
      updated=excluded.updated, status=excluded.status, body=excluded.body`,
    [task.id, task.requestKey, task.updatedAt, task.status, JSON.stringify(task)]);
  }

  append<K extends EventType>(type: K, payload: EventPayloads[K], scope: { audience?: string; conversationId?: string; taskId?: string } = {}) {
    const { audience, ...publicScope } = scope;
    const body = { v: 1, type, id: crypto.randomUUID(), ts: Date.now(), payload, ...publicScope };
    const seq = Number(this.db.run('INSERT INTO events (audience, body) VALUES (?, ?)', [audience ?? null, JSON.stringify(body)]).lastInsertRowid);
    return { ...body, seq } as Envelope<K>;
  }
  highWater() {
    return this.db.query<{ seq: number }, []>('SELECT coalesce(max(seq),0) AS seq FROM events').get()!.seq;
  }
  replay(after: number, device: string) {
    return this.db.query<EventRow, [number, string]>(
      'SELECT seq,body FROM events WHERE seq>? AND (audience IS NULL OR audience=?) ORDER BY seq LIMIT 128'
    ).all(after, device).map((row) => ({ ...parse<Envelope>(row.body), seq: row.seq }));
  }
}
