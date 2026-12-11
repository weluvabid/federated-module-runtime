# Independent application ownership fixture

This browser fixture runs one FMR runtime with seven independently built application artifacts:

- React 18.3.1 and React 19.3.1, each bundled with its matching React DOM renderer. - Vue 3.4.38 and
  Vue 3.5.47, each bundled with its matching Vue runtime. - Svelte 5.0.0 and Svelte 5.60.2, each
  bundled with its matching Svelte runtime. - The Ember adapter with an
  Application/ApplicationInstance lifecycle fixture.

Each artifact exports its own adapter and module namespace. Distinct adapter IDs let the host
register and activate all seven applications through one FMR runtime.

The browser test verifies framework runtime ownership, independent state, simultaneous activation
and shutdown across the complete fixture set.
