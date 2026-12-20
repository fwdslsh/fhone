import { expect, test } from 'bun:test';
import { decodeRoutedAudio, encodeAudio, encodeRoutedAudio, stream, type CommandInput } from '../packages/protocol/src/index';
import { PlaybackQueue } from '../packages/web/src/playback-queue';

const quiet = new Int16Array(320);
const onset = new Int16Array(320).fill(1400);

test('keeps routed audio distinct from the original audio frame format', () => {
  const legacy = new Uint8Array(encodeAudio(stream.input, quiet));
  legacy[36] = stream.routedInput;
  expect(decodeRoutedAudio(legacy, stream.routedInput)).toBeUndefined();
  const id = crypto.randomUUID();
  expect(decodeRoutedAudio(encodeRoutedAudio(stream.routedInput, id, onset), stream.routedInput)).toEqual({ id, pcm: onset });
});

function fixture() {
  let time = 0;
  const tasks = new Map<() => void, number>();
  const commands: CommandInput[] = [];
  const heard: number[] = [];
  const speakers: string[] = [];
  let stops = 0;
  const queue = new PlaybackQueue({
    send(command) { commands.push(command); return true; },
    play(pcm) { heard.push(pcm[0]); },
    stop() { stops++; },
    changed() {},
    started(id) { speakers.push(id); }
  }, {
    now: () => time,
    after(ms, callback) { tasks.set(callback, time + ms); return () => { tasks.delete(callback); }; }
  });
  return {
    queue, commands, heard, speakers, stops: () => stops,
    add(id: string, conversationId: string) { queue.add({ responseId: id, conversationId, profileId: conversationId, rate: 24_000 }); },
    play(id: string) {
      const command = commands.findLast((entry) => entry.type === 'speech.play');
      if (!command || command.responseId !== id) throw new Error(`Expected playback for ${id}`);
      return command.playbackId;
    },
    advance(ms: number) {
      const end = time + ms;
      for (;;) {
        const task = [...tasks].sort(([, a], [, b]) => a - b)[0];
        if (!task || task[1] > end) break;
        time = task[1];
        tasks.delete(task[0]);
        task[0]();
      }
      time = end;
    }
  };
}

test('gives the last speaker a full reply window after both the stream and speaker drain', () => {
  const f = fixture();
  f.add('a', 'April');
  f.add('b', 'Rhiza');
  const april = f.play('a');
  f.queue.audio(april, Int16Array.of(1));
  f.queue.ended(april);
  f.advance(2_000);
  expect(f.commands).toHaveLength(1);
  f.queue.drained();
  f.advance(999);
  expect(f.queue.inputFrame(onset)).toBe('April');
  f.advance(50);
  expect(f.commands).toHaveLength(2);
  f.queue.speechStarted('April', 'follow-up');
  f.advance(5_000);
  expect(f.commands).toHaveLength(2);
  f.queue.speechStopped('follow-up');
  f.queue.inputResolved('follow-up', true);
  f.advance(900);
  f.add('a2', 'April');
  const followUp = f.play('a2');
  f.queue.audio(followUp, Int16Array.of(2));
  f.queue.drained();
  f.queue.ended(followUp);
  f.advance(999);
  expect(f.play('a2')).toBe(followUp);
  f.advance(1);
  f.queue.audio(f.play('b'), Int16Array.of(3));
  expect(f.queue.inputFrame(quiet)).toBe('Rhiza');
  expect(f.heard).toEqual([1, 2, 3]);
});

test('lets a waiting response advance when the follow-up has no speech ready', () => {
  const f = fixture();
  f.queue.focus('April');
  f.queue.speechStarted('April', 'follow-up');
  f.add('b', 'Rhiza');
  f.queue.speechStopped('follow-up');
  f.queue.inputResolved('follow-up', true);
  f.advance(2999);
  expect(f.commands).toHaveLength(0);
  f.advance(1);
  f.play('b');
});

test('gives the named assistant priority without losing the previous speaker’s queued reply', () => {
  const f = fixture();
  f.queue.focus('April');
  f.queue.speechStarted('April', 'to-rhiza');
  f.add('a', 'April');
  f.queue.speechStopped('to-rhiza');
  f.queue.inputResolved('to-rhiza', true, 'Rhiza');
  expect(f.queue.inputFrame(quiet)).toBe('Rhiza');
  expect(f.commands).toEqual([]);
  f.add('b', 'Rhiza');
  const reply = f.play('b');
  f.queue.audio(reply, Int16Array.of(2));
  f.queue.drained();
  f.queue.ended(reply);
  f.advance(999);
  expect(f.play('b')).toBe(reply);
  f.advance(1);
  f.queue.audio(f.play('a'), Int16Array.of(1));
  expect(f.heard).toEqual([2, 1]);
});

test('leaves room for the user to speak after a name-only switch', () => {
  const f = fixture();
  f.queue.focus('April');
  f.queue.speechStarted('April', 'switch');
  f.add('a', 'April');
  f.queue.speechStopped('switch');
  f.queue.inputResolved('switch', false, 'Rhiza');
  f.advance(999);
  expect(f.queue.inputFrame(quiet)).toBe('Rhiza');
  expect(f.commands).toEqual([]);
  f.advance(1);
  f.play('a');
});

test('discards late audio after a retry or interruption and retains other responses', () => {
  const f = fixture();
  f.queue.focus('April');
  f.add('b', 'Rhiza');
  const first = f.play('b');
  expect(f.speakers).toEqual([]);
  expect(f.queue.inputFrame(onset)).toBe('April');
  expect(f.commands.at(-1)).toEqual({ type: 'speech.release', playbackId: first, retry: true });
  f.queue.audio(first, Int16Array.of(1));
  expect(f.speakers).toEqual([]);
  f.advance(260);
  const retry = f.play('b');
  expect(retry).not.toBe(first);
  f.queue.audio(retry, Int16Array.of(2));
  f.add('a', 'April');
  f.queue.speechStarted('Rhiza', 'barge-in');
  f.queue.audio(retry, Int16Array.of(3));
  expect(f.heard).toEqual([2]);
  expect(f.speakers).toEqual(['Rhiza']);
  expect(f.stops()).toBe(1);
  f.queue.inputResolved('barge-in', false);
  f.advance(1_000);
  f.play('a');
});

test('an earlier transcription resolving does not release a new recording', () => {
  const f = fixture();
  f.queue.focus('April');
  f.queue.speechStarted('April', 'first');
  f.queue.speechStopped('first');
  f.queue.speechStarted('April', 'second');
  f.add('b', 'Rhiza');
  f.queue.inputResolved('first', true);
  f.advance(10_000);
  expect(f.queue.listening).toBe(true);
  expect(f.commands).toEqual([]);
  f.queue.speechStopped('second');
  f.queue.inputResolved('second', false);
  f.play('b');
});

test('removes only playback for the conversation taken over by another device', () => {
  const f = fixture();
  f.add('a', 'April');
  f.add('a2', 'April');
  f.add('b', 'Rhiza');
  f.queue.removeConversation('April');
  f.play('b');
  expect(f.commands.some((entry) => entry.type === 'speech.play' && entry.responseId === 'a2')).toBe(false);
});
