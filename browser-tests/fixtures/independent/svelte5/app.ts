import * as SvelteRuntime from 'svelte';
import Catalog from './Catalog.svelte';
import {
  createSvelteModuleAdapter,
  type SvelteModuleNamespace,
} from '../../../../packages/svelte/src/index.js';

export const frameworkVersion = '5.60.2';

export const adapter = createSvelteModuleAdapter({
  id: 'svelte-dom-560',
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
