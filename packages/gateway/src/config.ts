import { link, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { agentModelSchema, profileSchema, type OpenCodeInstanceInput, type Profile, type SpeechProviderInput } from '@assistant/protocol';

const endpoint = z.strictObject({ url: z.url().refine((value) => /^https?:/.test(value)), model: z.string().min(1), token: z.string().optional() });
const provider = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('mock') }),
  z.strictObject({
    type: z.literal('gpt-live'), model: z.string().default('gpt-live-1.1'),
    apiKey: z.string().min(1), classifier: endpoint,
    voices: z.array(z.string().min(1)).min(1).default(['marin', 'cedar'])
  }),
  z.strictObject({
    type: z.literal('modular'), stt: endpoint, llm: endpoint.optional(), tts: endpoint,
    voices: z.array(z.string().min(1)).min(1).default(['af_heart']),
    voicesByModel: z.record(z.string(), z.array(z.string().min(1)).min(1)).optional(),
    endSilenceMs: z.int().min(200).max(3000).default(480),
    minSpeechMs: z.int().min(64).max(1000).default(160)
  })
]);
const agent = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('guardian'), url: z.url().refine((value) => /^https?:/.test(value)), token: z.string().min(1) }),
  z.strictObject({ type: z.literal('mock'), delayMs: z.int().nonnegative().default(250) }),
  z.strictObject({
    type: z.literal('opencode'), url: z.url().refine((value) => /^https?:/.test(value)),
    token: z.string().optional(), username: z.string().default('opencode'), passwordFile: z.string().optional(), password: z.string().optional()
  })
]);
const project = z.strictObject({
  adapter: z.string().optional(),
  directory: z.string().startsWith('/').optional(),
  agent: z.string().optional(),
  model: agentModelSchema.optional(),
  repository: z.string().regex(/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/).optional()
});
const schema = z.strictObject({
  voice: z.strictObject({ default: z.string(), providers: z.record(z.string(), provider) }),
  agents: z.record(z.string(), agent),
  projects: z.record(z.string(), project),
  session: z.strictObject({ silenceTimeoutSeconds: z.int().min(2).max(3600).default(120) }).default({ silenceTimeoutSeconds: 120 }),
  resultModel: endpoint.optional()
});
export type Config = z.infer<typeof schema>;
export type Endpoint = z.infer<typeof endpoint>;
export type ModularConfig = Extract<z.infer<typeof provider>, { type: 'modular' }>;
export type LiveConfig = Extract<z.infer<typeof provider>, { type: 'gpt-live' }>;
export type GuardianConfig = Extract<z.infer<typeof agent>, { type: 'guardian' }>;
export type OpenCodeConfig = Extract<z.infer<typeof agent>, { type: 'opencode' }>;
export type Project = z.infer<typeof project>;

function resolveEnvironment(value: unknown): unknown {
  if (typeof value === 'string') return value.replace(/\$\{([A-Z][A-Z0-9_]*)\}/g, (_, name: string) => {
    const assigned = Bun.env[name];
    if (!assigned) throw new Error(`Missing environment variable ${name}`);
    return assigned;
  });
  if (Array.isArray(value)) return value.map(resolveEnvironment);
  if (value && typeof value === 'object') return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [key, resolveEnvironment(inner)])
  );
  return value;
}

function validateConfig(input: unknown): Config {
  const result = schema.safeParse(input);
  if (!result.success) {
    const field = result.error.issues[0]?.path.join('.');
    throw new Error(field ? `Invalid gateway configuration at ${field}` : 'Invalid gateway configuration');
  }
  const data = result.data;
  if (!Object.hasOwn(data.voice.providers, data.voice.default)) throw new Error('Default voice provider is unknown');
  if (!Object.keys(data.projects).length) throw new Error('Configure at least one project');
  for (const [name, entry] of Object.entries(data.projects)) {
    if (entry.adapter && !Object.hasOwn(data.agents, entry.adapter)) throw new Error(`Project ${name} references an unknown adapter`);
  }
  return data;
}

export async function loadConfig(path: string): Promise<Config> {
  return validateConfig(resolveEnvironment(parse(await Bun.file(path).text())));
}

const setupConfigPath = (db: string) => join(dirname(db), 'setup.json');

export async function gatewayConfig(db: string, configPath?: string, installedConfig?: string): Promise<Config> {
  if (configPath) return loadConfig(configPath);
  const saved = Bun.file(installedConfig ?? setupConfigPath(db));
  return await saved.exists() ? validateConfig(await saved.json()) : standaloneConfig();
}

export async function configureGateway(db: string, input: string, configPath?: string) {
  if (configPath || await Bun.file(setupConfigPath(db)).exists()) return;
  let parsed: unknown;
  try { parsed = JSON.parse(input); }
  catch { throw new Error('Setup requires a valid JSON configuration'); }
  const config = validateConfig(parsed);
  const directory = dirname(db);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(join(directory, '.setup-'));
  try {
    const file = join(staging, 'config.json');
    await writeFile(file, JSON.stringify(config), { mode: 0o600 });
    await link(file, setupConfigPath(db));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export function standaloneConfig(): Config {
  return {
    voice: { default: 'unconfigured', providers: {} },
    agents: {}, projects: { default: {} }, session: { silenceTimeoutSeconds: 120 }
  };
}

export function speechProviderConfig(input: SpeechProviderInput): ModularConfig {
  return { type: 'modular', stt: input.stt, tts: input.tts, voices: [input.voice], endSilenceMs: 480, minSpeechMs: 160 };
}

export function instanceConfig(connection: OpenCodeInstanceInput): OpenCodeConfig {
  const auth = connection.auth;
  return {
    type: 'opencode', url: connection.url,
    username: auth.type === 'basic' ? auth.username : 'opencode',
    password: auth.type === 'basic' ? auth.password : undefined,
    token: auth.type === 'bearer' ? auth.token : undefined
  };
}

export function projectRoute(project: string, config: Config, delegation?: Partial<Profile['delegation']>) {
  if (!Object.hasOwn(config.projects, project)) return;
  const entry = config.projects[project];
  const instanceId = delegation?.instanceId ?? entry.adapter;
  if (!instanceId) return;
  const model = delegation?.models && Object.hasOwn(delegation.models, project) ? delegation.models[project] : undefined;
  const agent = delegation?.agents && Object.hasOwn(delegation.agents, project) ? delegation.agents[project] : undefined;
  const usesProjectInstance = instanceId === entry.adapter;
  return {
    project, adapter: instanceId,
    directory: delegation?.directory ?? (usesProjectInstance ? entry.directory : undefined),
    agent: agent ?? (usesProjectInstance ? entry.agent : undefined),
    model: model ?? (usesProjectInstance ? entry.model : undefined),
    repository: usesProjectInstance ? entry.repository : undefined
  };
}

export function modularDefaults(entry: ModularConfig) {
  return {
    transcriptionModel: entry.stt.model, speechModel: entry.tts.model,
    endSilenceMs: entry.endSilenceMs, minSpeechMs: entry.minSpeechMs
  };
}

export function profileIssues(profile: Profile, config: Config) {
  const issues: string[] = [];
  const entry = Object.hasOwn(config.voice.providers, profile.voice.provider) && config.voice.providers[profile.voice.provider];
  if (!entry) issues.push(`Unknown provider: ${profile.voice.provider}`);
  else if (entry.type !== 'modular' && profile.voice.voice !== 'default' && !(entry.type !== 'mock' && entry.voices.includes(profile.voice.voice))) {
    issues.push(`Unknown voice: ${profile.voice.voice}`);
  }
  if (!Object.hasOwn(config.projects, profile.delegation.defaultProject)) {
    issues.push(`Unknown project: ${profile.delegation.defaultProject}`);
  }
  return issues;
}
export function defaultProfile(config: Config): Profile {
  return profileSchema.parse({
    schemaVersion: 1, name: 'Personal Assistant', persona: { style: 'Warm and concise', language: 'en-US' },
    voice: { provider: config.voice.default, voice: 'default' },
    appearance: { visualization: 'dual-waveform', inputColor: '#43CBB4', outputColor: '#AE9CF5' },
    delegation: { defaultProject: Object.keys(config.projects)[0], progressUpdates: 'meaningful' }
  });
}
