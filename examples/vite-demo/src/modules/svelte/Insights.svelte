<script>
  let count = $state(5);
</script>

<div class="module-app" data-framework="svelte">
  <span class="module-kicker">SVELTE 5 / INDEPENDENT MODULE</span>
  <p>A compiled Svelte 5 component with its own reactive state.</p>
  <span class="module-value">{count}</span>
  <button type="button" onclick={() => (count += 1)}>Add insight</button>
</div>
