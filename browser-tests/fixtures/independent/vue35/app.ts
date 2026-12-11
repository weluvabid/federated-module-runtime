import * as Vue from 'vue';
import {
  createVueModuleAdapter,
  type VueModuleNamespace,
} from '../../../../packages/vue/src/index.js';

const Catalog = Vue.defineComponent({
  setup() {
    const count = Vue.ref(0);

    return () =>
      Vue.h('section', { 'data-testid': 'vue35-root' }, [
        Vue.h('p', `Vue ${Vue.version} · independent application D`),
        Vue.h(
          'button',
          { type: 'button', onClick: () => (count.value += 1) },
          `Vue 3.5 count ${count.value}`,
        ),
      ]);
  },
});

export const frameworkVersion = Vue.version;

export const adapter = createVueModuleAdapter({
  id: 'vue-dom-35',
  runtime: Vue,
});

export const namespace: VueModuleNamespace = {
  createFMRModule() {
    return {
      initialize() {},
      dispose() {},
      getRootComponent() {
        return Catalog;
      },
    };
  },
};
