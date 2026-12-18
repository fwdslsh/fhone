<script lang="ts">
  let { name, size = 20 }: { name: string; size?: number } = $props();
  const paths: Record<string, string> = {
    wave: 'M3 10v4m4-7v10m5-14v18m5-14v10m4-7v4',
    home: 'M3 10.5 12 3l9 7.5V21H3z M9 21v-7h6v7',
    tasks: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
    settings: 'M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z M10 2h4l1 3 2 .9 2.8-1 2 3.5-2.1 2.2v2.8l2.1 2.2-2 3.5-2.8-1-2 .9-1 3h-4l-1-3-2-.9-2.8 1-2-3.5 2.1-2.2v-2.8L2.2 8.4l2-3.5 2.8 1 2-.9Z',
    mic: 'M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z M5 10v2a7 7 0 0 0 14 0v-2 M12 19v3',
    muted: 'm3 3 18 18 M9 9v3a3 3 0 0 0 5 2.2m1-3V5a3 3 0 0 0-5.7-1.3 M5 10v2a7 7 0 0 0 11 5.7m2.7-3.6c.2-.7.3-1.4.3-2.1v-2 M12 19v3',
    speaker: 'M3 9h4l5-4v14l-5-4H3z M16 9a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12',
    earpiece: 'm8 3 2 4-2 2a13 13 0 0 0 7 7l2-2 4 2v3a2 2 0 0 1-2 2A17 17 0 0 1 3 5a2 2 0 0 1 2-2z',
    send: 'm4 12 16-8-5 16-3-7-8-1Z M12 13l8-9',
    stop: 'M6 6h12v12H6z',
    interrupt: 'M8 5v14m8-14v14',
    chat: 'M20 11.5a7.5 7.5 0 0 1-7.5 7.5H4l2-3a7.5 7.5 0 1 1 14-4.5Z M8 11h8m-8 3h5',
    link: 'M13 5h6v6m0-6-8 8 M19 13v6H5V5h6',
    clock: 'M12 7v5l3 2m6-2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
    chevron: 'm9 6 6 6-6 6',
    back: 'M20 12H5m6 6-6-6 6-6',
    down: 'm6 9 6 6 6-6',
    reload: 'M20 7v5h-5 M20 12a8 8 0 1 0-2 5',
    check: 'm5 12 5 5 9-10',
    alert: 'M12 8v5m0 4h.01M10 4 2.5 18a1.3 1.3 0 0 0 1.1 2h16.8a1.3 1.3 0 0 0 1.1-2L14 4a2.3 2.3 0 0 0-4 0Z',
    device: 'M3 4h18v13H3z M8 21h8m-4-4v4',
    plus: 'M12 5v14M5 12h14',
    close: 'm6 6 12 12M18 6 6 18'
  };
</script>
<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={paths[name] ?? paths.wave}/></svg>
