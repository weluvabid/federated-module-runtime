<script>
  let count = $state(0);
</script>

<section data-testid="svelte50-root">
  <p>Svelte 5.0.0 · independent application E</p>
  <button type="button" onclick={() => (count += 1)}>Svelte 5.0 count {count}</button>
</section>
