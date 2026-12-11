# Independent application ownership fixture

This browser fixture runs one FMR runtime with seven independently built application artifacts:

- React 18.3.1 and React 19.3.1, each bundled with its matching React DOM renderer.
- Vue 3.4.38 and Vue 3.5.47, each bundled with its matching Vue runtime.
- Svelte 5.0.0 and Svelte 5.60.2, each bundled with its matching Svelte runtime.
- The Ember adapter, exercised with a structural Application/ApplicationInstance fixture.

Each artifact exports its own adapter and module namespace. Adapter IDs are distinct, so all seven applications can be registered and activated by one FMR runtime.

The Ember entry validates adapter coexistence and lifecycle integration; it is not a real Ember CLI application. Real Ember application integration remains a separate compatibility check.

This verifies that FMR does not impose a framework singleton across application artifacts. It does not make incompatible framework instances interoperable with one another; each application owns its own framework boundary.
