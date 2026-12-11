import {
  createEmberModuleAdapter,
  type EmberApplication,
  type EmberApplicationInstance,
  type EmberModuleNamespace,
  type EmberVisitOptions,
} from '../../../../packages/ember/src/index.js';

export const frameworkVersion = 'structural-fixture';

export const adapter = createEmberModuleAdapter({
  id: 'ember-dom-cocktail',
  run(callback) {
    callback();
  },
});

export const namespace: EmberModuleNamespace = {
  createFMRModule() {
    return {
      initialize() {},
      dispose() {},
      getApplication(): EmberApplication {
        let applicationDestroyed = false;

        return {
          get isDestroyed() {
            return applicationDestroyed;
          },
          destroy() {
            applicationDestroyed = true;
          },
          async visit(_url: string, options: EmberVisitOptions): Promise<EmberApplicationInstance> {
            const root = options.rootElement.ownerDocument.createElement('section');
            const label = options.rootElement.ownerDocument.createElement('p');
            const button = options.rootElement.ownerDocument.createElement('button');
            let count = 0;
            let instanceDestroyed = false;

            root.dataset['testid'] = 'ember-root';
            label.textContent = 'Ember adapter · independent application G';
            button.type = 'button';
            button.dataset['testid'] = 'ember-count';
            button.textContent = 'Ember adapter count 0';
            button.addEventListener('click', () => {
              count += 1;
              button.textContent = `Ember adapter count ${count}`;
            });
            root.append(label, button);
            options.rootElement.append(root);

            return {
              get isDestroyed() {
                return instanceDestroyed;
              },
              destroy() {
                if (!instanceDestroyed) {
                  instanceDestroyed = true;
                  root.remove();
                }
              },
            };
          },
        };
      },
    };
  },
};
