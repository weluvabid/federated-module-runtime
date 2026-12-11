import * as React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import {
  createReactModuleAdapter,
  type ReactModuleNamespace,
} from '../../../../packages/react/src/index.js';

function Catalog() {
  const [count, setCount] = React.useState(0);

  return React.createElement(
    'section',
    { 'data-testid': 'react18-root' },
    React.createElement('p', null, `React ${React.version} · independent application A`),
    React.createElement(
      'button',
      { type: 'button', onClick: () => setCount((current) => current + 1) },
      `React 18 count ${count}`,
    ),
  );
}

export const frameworkVersion = React.version;

export const adapter = createReactModuleAdapter<React.ReactNode>({
  id: 'react-dom-18',
  runtime: {
    createRoot(container) {
      const root = createRoot(container);

      return {
        render(children: React.ReactNode) {
          root.render(children);
        },
        unmount() {
          root.unmount();
        },
      };
    },
    flushSync<T>(callback: () => T): T {
      return flushSync(callback);
    },
  },
});

export const namespace: ReactModuleNamespace<React.ReactNode> = {
  createFMRModule() {
    return {
      initialize() {},
      dispose() {},
      render() {
        return React.createElement(Catalog);
      },
    };
  },
};
