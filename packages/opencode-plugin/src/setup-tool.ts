import { constants } from 'node:fs';
import { lstat, open, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Plugin } from '@opencode/plugin';
import { z } from 'zod';
import { speechProviderSchema } from '../../protocol/src/index';
import type { OpenCodeConfig } from '../../gateway/src/config';
import type { createGateway } from '../../gateway/src/main';
import { setupPreview } from '../../gateway/src/setup-check.mjs';

const action = 'fhone_setup_apply';
const limit = 16_384;
const draftSchema = speechProviderSchema.extend({ name: speechProviderSchema.shape.name.default('Speech') });
const inputs = z.strictObject({ action: z.enum(['status', 'check', 'apply']).default('apply') });
const readyMessage = 'Fhone’s default profile is configured.';
const privateEntry = 'Edit this file directly on the OpenCode host, outside the project. Do not send its contents or API keys in chat, or ask the agent to read or edit it.';
const pairInstructions = 'To pair a device, run opencode api POST /api/rpc/fhone/pair --data "{}" yourself in a host terminal. Open the returned link on your device. Keep the terminal output and pairing code out of the chat.';

type SetupHost = {
  db: string;
  url: string;
  openCode?: OpenCodeConfig;
  gateway: Pick<ReturnType<typeof createGateway>, 'initialSpeechState' | 'canSetUpSpeech' | 'setUpSpeech'>;
};

async function readDraft(path: string) {
  const entry = await lstat(path);
  if (!entry.isFile()) return;
  const flags = process.platform === 'win32' ? constants.O_RDONLY : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const file = await open(path, flags);
  try {
    const info = await file.stat();
    const uid = process.getuid?.();
    if (!info.isFile() || info.dev !== entry.dev || info.ino !== entry.ino ||
        (uid !== undefined && (info.uid !== uid || (info.mode & 0o077) !== 0)) || info.size > limit) return;
    const buffer = Buffer.alloc(limit + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > limit) return;
    const parsed = draftSchema.safeParse(JSON.parse(buffer.toString('utf8', 0, offset)));
    return parsed.success ? parsed.data : undefined;
  } finally {
    await file.close();
  }
}

async function loadDraft(path: string, create: boolean): Promise<{ draft: z.output<typeof draftSchema>; help?: never } | { draft?: never; help: string }> {
  try {
    const draft = await readDraft(path);
    return draft ? { draft } : { help: 'The setup file must be valid JSON, a regular private file owned by the OpenCode account, and contain both speech URLs, model IDs, and a voice ID.' };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      return { help: 'Fhone could not read the setup file. Check its JSON and ensure the OpenCode account can read it.' };
    }
    if (create) {
      try {
        await writeFile(path, JSON.stringify({
          stt: { url: '', model: '' },
          tts: { url: '', model: '' },
          voice: ''
        }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
        return { help: 'Fhone created a private setup template. Enter the speech addresses, model IDs, and voice ID. Add a token field to each endpoint that needs an API key.' };
      } catch (writeError) {
        if ((writeError as NodeJS.ErrnoException).code === 'EEXIST') return loadDraft(path, false);
      }
    }
    return { help: 'The speech setup file is missing. Ask OpenCode to set up fhone to create a private template.' };
  }
}

export async function registerSetupTool(ctx: Plugin.Context, host: SetupHost) {
  const approval = await ctx.permission.hook('evaluate', permission => {
    if (permission.action === action && permission.effect !== 'deny') permission.effect = 'ask';
  });
  try {
    const registration = await ctx.tool.transform(editor => {
      editor.add({
        name: 'fhone_setup',
        options: { codemode: false },
        description: 'Use when the user asks to set up, check, or get help with fhone. Apply is first-run only and asks for approval. Check validates the private host setup file. Never ask the user to paste credentials, read that file into chat, or run a pairing command for them.',
        input: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['status', 'check', 'apply'], description: 'Use status for setup help, check for a test without saving, or apply to complete first-run setup.' }
          },
          additionalProperties: false
        },
        async execute(input, context) {
          const args = inputs.safeParse(input);
          if (!args.success) return { content: 'Choose status, check, or apply for fhone setup.' };
          const { gateway, openCode, url } = host;
          const state = gateway.initialSpeechState();
          if (state === 'configured') return { content: `${readyMessage} Gateway address: ${url}\n${pairInstructions}` };
          if (state === 'custom') return { content: 'Review the existing voice selection for this profile under Settings → Audio in fhone.' };
          if (!openCode || !gateway.canSetUpSpeech('local')) {
            return { content: 'Fhone needs a connection to this OpenCode server. Start the OpenCode background service on the host and open an OpenCode session there, or use the fhone desktop setup for a custom OpenCode connection.' };
          }
          const path = join(dirname(host.db), 'speech-setup.json');
          const instructions = `Setup file: ${path}\n${privateEntry}`;
          const selected = args.data.action;
          if (selected === 'status') {
            return { content: `Fhone can reach its local OpenCode host and needs speech services. Ask OpenCode to set up fhone to prepare the file or apply your saved settings.\n${instructions}` };
          }
          const { draft, help } = await loadDraft(path, selected === 'apply');
          if (!draft) return { content: `${help}\n${instructions}` };
          context.signal.throwIfAborted();
          if (selected === 'apply') {
            await ctx.permission.assert({
              sessionID: context.sessionID, agent: context.agent,
              source: { type: 'tool', messageID: context.messageID, id: context.id },
              action, resources: ['the default fhone profile'], save: [],
              metadata: { description: 'Test the speech services in the private host file and save them to the default fhone profile if all checks pass.' }
            });
            context.signal.throwIfAborted();
            if (!gateway.canSetUpSpeech('local')) return { content: 'The default profile changed during setup. Check its current settings in fhone.' };
          }
          const result = await setupPreview({ ...draft, opencode: openCode }, context.signal);
          context.signal.throwIfAborted();
          const failures = [result.openCodeIssue, result.speechIssue, result.transcriptionIssue].filter(Boolean);
          if (failures.length) return { content: `Fhone setup could not complete. ${failures.join(' ')}\n${instructions}` };
          if (selected === 'check') return { content: 'OpenCode, speech synthesis, and transcription passed. Ask OpenCode to apply fhone setup when you are ready.' };
          try {
            if (!gateway.setUpSpeech(draft, 'local')) return { content: 'The default profile changed during setup. Check its current settings in fhone.' };
          } catch {
            return { content: 'The checks passed, but fhone could not save the settings. Check that the gateway can write to its data directory.' };
          }
          return { content: `${readyMessage} OpenCode, speech synthesis, and transcription passed. Gateway address: ${url}\n${pairInstructions}` };
        }
      });
    });
    return {
      async dispose() {
        try { await registration.dispose(); }
        finally { await approval.dispose(); }
      }
    };
  } catch (error) {
    await approval.dispose();
    throw error;
  }
}
