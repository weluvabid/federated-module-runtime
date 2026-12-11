<script>
  let count = $state(0);
</script>

<section data-testid="svelte5-root">
  <p>Svelte 5.60.2 · independent application F</p>
  <button type="button" onclick={() => (count += 1)}>Svelte 5.60 count {count}</button>
</section>
