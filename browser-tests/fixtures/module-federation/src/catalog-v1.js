import { sharedProvider } from 'fmr-shared';

export function createFMRModule() {
  const root = document.createElement('article');

  root.className = 'module-card';
  root.dataset['testid'] = 'module-root';
  root.dataset['artifact'] = 'catalog-v1';
  root.innerHTML = `
    <h2>Catalog module · release 1</h2>
    <p>Loaded through a Webpack 5 Module Federation remote container.</p>
    <p>Shared provider · ${sharedProvider}</p>
  `;

  return {
    initialize() {
      root.dataset['lifecycle'] = 'initialized';
    },
    dispose() {
      root.dataset['lifecycle'] = 'disposed';
    },
    getMountElement() {
      return root;
    },
  };
}
