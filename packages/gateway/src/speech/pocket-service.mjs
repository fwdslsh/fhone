import { resolve } from 'node:path';
import { LocalSpeech } from './local-speech.mjs';

const directory = process.argv[2];
if (!directory || process.argv.length !== 3) throw new Error('Provide one argument with the path to the private model directory.');

const speech = new LocalSpeech(resolve(directory), { playbackOnly: true });
try {
  const { tts } = await speech.prepare(message => console.log(message));
  await speech.activate();
  console.log(`Pocket TTS listening at ${tts.url}`);
  process.once('SIGINT', () => speech.close());
  process.once('SIGTERM', () => speech.close());
} catch (error) {
  speech.close();
  throw error;
}
