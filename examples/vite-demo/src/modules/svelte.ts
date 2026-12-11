import Insights from './svelte/Insights.svelte';

export function createFMRModule() {
  return {
    initialize() {},
    dispose() {},
    getComponent() {
      return Insights;
    },
  };
}
