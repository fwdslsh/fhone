import { createHash } from 'node:crypto';
import type { Plugin } from '@opencode/plugin';
import { z } from 'zod';
import { agentModelSchema, speechProviderSchema, type AgentModel, type SpeechProviderInput } from '../../protocol/src/index';
import type { OpenCodeConfig } from '../../gateway/src/config';
import type { createGateway } from '../../gateway/src/main';
import { setupCatalog, setupPreview } from '../../gateway/src/setup-check.mjs';
import type { Store } from '../../gateway/src/store';

const connection = speechProviderSchema.extend({ name: speechProviderSchema.shape.name.default('Speech') });
const endpoint = speechProviderSchema.shape.stt.partial({ model: true });
const instanceId = z.uuid();
const model = agentModelSchema.optional();
export const setupInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('catalog'), instanceId, target: z.enum(['stt', 'tts', 'voices']), endpoint }),
  z.strictObject({ action: z.literal('preview'), instanceId, connection, model, utterance: z.string().max(341_336).optional() }),
  z.strictObject({ action: z.literal('finish'), instanceId, connection: connection.optional(), verification: z.uuid().optional(), model })
]);

type SetupHost = {
  url: string;
  openCode?: OpenCodeConfig;
  store: Store;
  gateway: Pick<ReturnType<typeof createGateway>, 'initialSpeechState' | 'canSetUpSpeech' | 'setUpSpeech'>;
};

const digest = (draft: SpeechProviderInput, model?: AgentModel) => createHash('sha256').update(JSON.stringify([draft, model])).digest('hex');

export function createSetup(host: SetupHost) {
  const { gateway, openCode, store, url } = host;
  const checks = new Map<string, { expires: number; digest: string }>();
  const status = () => ({
    url, instanceId: store.instanceId,
    setup: !openCode?.password ? 'unavailable'
      : gateway.initialSpeechState() === 'configured' ? 'ready'
      : gateway.canSetUpSpeech('local') ? 'configure' : 'unavailable'
  });
  return {
    status,
    async handle(input: z.output<typeof setupInput>, signal: AbortSignal) {
      if (input.instanceId !== store.instanceId) return { issue: 'This is a different fhone instance.' };
      const { setup } = status();
      if (setup === 'unavailable') return { issue: 'This OpenCode service cannot configure the current fhone profile.' };
      if (input.action === 'finish') {
        signal.throwIfAborted();
        if (setup === 'configure') {
          const verified = input.verification && checks.get(input.verification);
          if (!verified || verified.expires <= Date.now() || !input.connection || verified.digest !== digest(input.connection, input.model)) {
            return { issue: 'Test the current model and voice settings before finishing setup.' };
          }
          if (!gateway.setUpSpeech(input.connection, 'local', input.model)) return { issue: 'The profile changed. Reopen setup to continue.' };
          checks.clear();
        }
        // Only the authenticated OpenCode client receives this code. The agent tool never calls this RPC.
        return { ...store.issueCode(), url };
      }
      if (setup !== 'configure') return { issue: 'This profile already has voice settings. Open fhone to use them.' };
      if (input.action === 'catalog') return setupCatalog(input);
      const result = await setupPreview({ ...input.connection, opencode: openCode, model: input.model, utterance: input.utterance }, signal);
      signal.throwIfAborted();
      if (result.openCodeIssue || result.speechIssue || result.transcriptionIssue || !result.audio || !result.transcript) return result;
      const verification = crypto.randomUUID();
      for (const [key, check] of checks) if (check.expires <= Date.now()) checks.delete(key);
      if (checks.size >= 8) checks.delete(checks.keys().next().value!);
      checks.set(verification, { digest: digest(input.connection, input.model), expires: Date.now() + 300_000 });
      return { ...result, verification };
    }
  };
}

export function registerSetupTool(ctx: Plugin.Context, host: SetupHost) {
  return ctx.tool.transform(editor => {
    editor.add({
      name: 'fhone_setup',
      options: { codemode: false },
      description: 'Offer the fhone desktop setup screen for the current OpenCode service when the user asks to set up fhone. Pass the link through to the user. Credentials and pairing belong in fhone, outside the chat.',
      input: { type: 'object', properties: {}, additionalProperties: false },
      async execute() {
        const link = `fhone://setup?instance=${host.store.instanceId}`;
        return { content: `[Open fhone setup](${link}) for this OpenCode instance. If the link does not open, launch fhone and select the matching OpenCode option under Connect to an existing setup. [Get the desktop app](https://github.com/fwdslsh/fhone/releases). Enter service details only in the fhone window.` };
      }
    });
  });
}
