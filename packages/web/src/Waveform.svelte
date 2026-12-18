<script lang="ts">
  import { Waves, type AssistantState, type AudioFeatures } from './visualization';
  let { phase, mode, input, output, audio }: {
    phase: AssistantState; mode: 'dual-waveform' | 'minimal' | 'portrait'; input: string; output: string; audio: AudioFeatures;
  } = $props();
  let host: HTMLDivElement = $state()!;
  let visual: Waves | undefined = $state();
  $effect(() => {
    const wave = new Waves(mode);
    wave.mount(host);
    visual = wave;
    return () => wave.destroy();
  });
  $effect(() => { visual?.updateState(phase); visual?.updateTheme({ input, output }); });
  $effect(() => { visual?.updateAudio({ input: audio.input, output: audio.output }); });
</script>
<div class="wave-canvas" bind:this={host}></div>
