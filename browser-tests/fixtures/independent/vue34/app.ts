import * as Vue from 'vue';
import {
  createVueModuleAdapter,
  type VueModuleNamespace,
} from '../../../../packages/vue/src/index.js';

const Catalog = Vue.defineComponent({
  setup() {
    const count = Vue.ref(0);

    return () =>
      Vue.h('section', { 'data-testid': 'vue34-root' }, [
        Vue.h('p', `Vue ${Vue.version} · independent application C`),
        Vue.h(
          'button',
          { type: 'button', onClick: () => (count.value += 1) },
          `Vue 3.4 count ${count.value}`,
        ),
      ]);
  },
});

export const frameworkVersion = Vue.version;

export const adapter = createVueModuleAdapter({
  id: 'vue-dom-34',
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
