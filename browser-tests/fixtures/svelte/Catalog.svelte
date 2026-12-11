<script>
  import { getContext, onMount } from 'svelte';

  let { release } = $props();
  let count = $state(0);
  const configuredRelease = getContext('catalog-release');

  onMount(() => {
    const counters = window.fmrSvelteCounters;

    if (counters) {
      counters.mounted += 1;

      const publishedRoot = document
        .getElementById('module-slot')
        ?.querySelector('[data-testid="svelte-module-root"]');

      if (publishedRoot === null) {
        counters.mountedWhileDetached += 1;
      }
    }

    return () => {
      if (counters) {
        counters.unmounted += 1;
      }
    };
  });
</script>

<section data-testid="svelte-module-root">
  <p>Svelte catalog · {release}</p>
  <small>Provider {configuredRelease}</small>
  <button type="button" onclick={() => (count += 1)}>Count {count}</button>
</section>
