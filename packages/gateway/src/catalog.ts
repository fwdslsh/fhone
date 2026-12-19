import type { SpeechCatalog, Profile, ProjectAgents } from '@assistant/protocol';
import { profileIssues, projectRoute, type Config, type Endpoint, type ModularConfig } from './config';
import type { AgentAdapter } from './contracts';
import { setupCatalog } from './setup-check.mjs';

export async function projectAgents(project: string, config: Config, agents: ReadonlyMap<string, AgentAdapter>,
  selection?: Pick<Profile['delegation'], 'instanceId' | 'directory'>): Promise<ProjectAgents | undefined> {
  const entry = projectRoute(project, config, selection);
  if (!entry) return;
  const adapter = agents.get(entry.adapter);
  if (!adapter) return;
  const type = adapter.openConversation ? 'opencode' : config.agents[entry.adapter].type;
  if (selection?.instanceId && type !== 'opencode') return;
  const [agentsResult, modelsResult] = await Promise.allSettled([
    adapter.listAgents(entry.directory), adapter.listModels?.(entry.directory) ?? Promise.resolve([])
  ]);
  const available = agentsResult.status === 'fulfilled';
  return {
    project, defaultAgent: entry.agent, defaultModel: entry.model, adapter: entry.adapter, instanceId: entry.adapter, directory: entry.directory, type, available,
    agents: agentsResult.status === 'fulfilled' ? agentsResult.value : [],
    models: modelsResult.status === 'fulfilled' ? modelsResult.value.toSorted((left, right) =>
      Number(right.providerID === entry.model?.providerID) - Number(left.providerID === entry.model?.providerID)) : []
  };
}

export async function validateProfile(profile: Profile, config: Config, agents: ReadonlyMap<string, AgentAdapter>, previous?: Profile) {
  const issues = profileIssues(profile, config);
  const { instanceId, directory, defaultProject } = profile.delegation;
  const native = projectRoute(defaultProject, config, profile.delegation);
  const direct = config.voice.providers[profile.voice.provider]?.type === 'modular';
  const selectedAgent = native && agents.get(native.adapter);
  if ((instanceId || directory || direct) && !selectedAgent?.openConversation) {
    issues.push('Choose an available OpenCode instance for this profile');
    return issues;
  }
  const routeChanged = instanceId !== previous?.delegation.instanceId || directory !== previous?.delegation.directory;
  const agentChoices = profile.delegation.agents ?? {};
  const models = profile.delegation.models ?? {};
  const projects = new Set([...Object.keys(agentChoices), ...Object.keys(models)]);
  await Promise.all([...projects].map(async (project) => {
    const agent = Object.hasOwn(agentChoices, project) ? agentChoices[project] : undefined;
    const model = Object.hasOwn(models, project) ? models[project] : undefined;
    const changedAgent = Boolean(agent && (routeChanged || agent !== previous?.delegation.agents?.[project]));
    const oldModel = previous?.delegation.models?.[project];
    const changedModel = Boolean(model && (routeChanged || model.id !== oldModel?.id || model.providerID !== oldModel.providerID));
    if (!Object.hasOwn(config.projects, project)) {
      issues.push(`Unknown project: ${project}`);
      return;
    }
    if (!changedAgent && !changedModel) return;
    const catalog = await projectAgents(project, config, agents, profile.delegation);
    if (!catalog) {
      issues.push(`Choose an available OpenCode instance for ${project}`);
      return;
    }
    if (changedAgent && agent !== catalog.defaultAgent) {
      if (!catalog.available) issues.push(`Cannot verify agents for ${project} right now`);
      else if (!catalog.agents.some((entry) => entry.id === agent)) issues.push(`Unknown agent ${agent} for ${project}`);
    }
    if (changedModel && model && !catalog.models.some((entry) => entry.id === model.id && entry.providerID === model.providerID)) {
      issues.push(`Unavailable OpenCode model ${model.providerID}/${model.id} for ${project}`);
    }
  }));
  return issues;
}

export async function speechCatalog(config: ModularConfig): Promise<SpeechCatalog> {
  const requests = new Map<string, Promise<string[]>>();
  function ids(endpoint: Endpoint) {
    const key = `${endpoint.url}\n${endpoint.token ?? ''}`;
    const found = requests.get(key);
    if (found) return found;
    const request = fetch(`${endpoint.url.replace(/\/+$/, '')}/models`, {
      headers: endpoint.token ? { authorization: `Bearer ${endpoint.token}` } : {},
      redirect: 'error', signal: AbortSignal.timeout(3500)
    }).then(async (response) => {
      if (!response.ok) { await response.body?.cancel(); return []; }
      const data = await response.json() as { data?: { id?: unknown }[] };
      return (Array.isArray(data.data) ? data.data : []).flatMap((entry) => typeof entry.id === 'string' ? [entry.id] : []);
    }).catch(() => []);
    requests.set(key, request);
    return request;
  }

  const [transcription, speech, { choices: voices, allowCustomVoices, voiceLabels }] = await Promise.all([
    ids(config.stt), ids(config.tts), setupCatalog({ target: 'voices', endpoint: config.tts })
  ]);
  const choices = (endpoint: Endpoint, values: string[], accepts: (model: string) => boolean) =>
    [...new Set([endpoint.model, ...values.filter(accepts)])];
  return {
    transcription: choices(config.stt, transcription, (model) => /whisper|transcri|\bstt\b/i.test(model)),
    speech: choices(config.tts, speech, (model) => /kokoro|speech|\btts\b/i.test(model)),
    ...(allowCustomVoices === false && voices.length ? { allowCustomVoices } : {}),
    ...(voiceLabels ? { voiceLabels } : {}),
    voices: {
      ...config.voicesByModel,
      [config.tts.model]: [...new Set([...(config.voicesByModel?.[config.tts.model] ?? config.voices), ...voices])]
    }
  };
}
