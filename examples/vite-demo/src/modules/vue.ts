import * as Vue from 'vue';

const Activity = Vue.defineComponent({
  setup() {
    const count = Vue.ref(3);

    return () =>
      Vue.h('div', { class: 'module-app', 'data-framework': 'vue' }, [
        Vue.h('span', { class: 'module-kicker' }, 'VUE / INDEPENDENT MODULE'),
        Vue.h('p', 'A separate Vue application with its own reactive state.'),
        Vue.h('span', { class: 'module-value' }, String(count.value)),
        Vue.h('button', { type: 'button', onClick: () => (count.value += 1) }, 'Add activity'),
      ]);
  },
});

export function createFMRModule() {
  return {
    initialize() {},
    dispose() {},
    getRootComponent() {
      return Activity;
    },
  };
}
