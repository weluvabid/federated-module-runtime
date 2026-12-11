# Independent application ownership fixture

This browser fixture runs one FMR runtime with three independently built application artifacts:

- React 18.3.1, bundled with its matching React DOM renderer.
- React 19.3.1, bundled with its matching React DOM renderer.
- Svelte 5.60.2, bundled with its own Svelte runtime.

The FMR host imports only the framework-independent core. Each artifact exports its own adapter and
module namespace. The React adapters receive the renderer functions from the same bundle as their
module components and use distinct adapter IDs (`react-dom-18` and `react-dom-19`).

This verifies that FMR does not impose a framework singleton across application artifacts. It does
not make incompatible framework instances interoperable with one another; each application owns
its own framework boundary.
