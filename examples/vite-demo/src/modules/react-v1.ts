import * as React from 'react';

export function createFMRModule() {
  function Catalog() {
    const [count, setCount] = React.useState(0);

    return React.createElement(
      'div',
      { className: 'module-app', 'data-framework': 'react' },
      React.createElement('span', { className: 'module-kicker' }, 'REACT / RELEASE 1'),
      React.createElement('p', null, 'The catalog module owns this React application.'),
      React.createElement('span', { className: 'module-value' }, String(count)),
      React.createElement(
        'button',
        { type: 'button', onClick: () => setCount((value) => value + 1) },
        'Increment local state',
      ),
    );
  }

  return {
    initialize() {},
    dispose() {},
    render() {
      return React.createElement(Catalog);
    },
  };
}
