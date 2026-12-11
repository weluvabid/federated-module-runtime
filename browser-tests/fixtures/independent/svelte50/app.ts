import * as SvelteRuntime from 'svelte';
import Catalog from './Catalog.svelte';
import {
  createSvelteModuleAdapter,
  type SvelteModuleNamespace,
} from '../../../../packages/svelte/src/index.js';

export const frameworkVersion = '5.0.0';

export const adapter = createSvelteModuleAdapter({
  id: 'svelte-dom-50',
  runtime: SvelteRuntime,
});

export const namespace: SvelteModuleNamespace = {
  createFMRModule() {
    return {
      initialize() {},
      dispose() {},
      getComponent() {
        return Catalog;
      },
    };
  },
};
