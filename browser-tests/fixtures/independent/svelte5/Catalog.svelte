<script>
  let count = $state(0);
</script>

<section data-testid="svelte5-root">
  <p>Svelte 5 · independent application C</p>
  <button type="button" onclick={() => (count += 1)}>Svelte 5 count {count}</button>
</section>
