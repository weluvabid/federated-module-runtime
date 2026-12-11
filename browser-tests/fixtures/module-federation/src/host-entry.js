window.fmrInitializeWebpackSharing = async () => {
  await __webpack_init_sharing__('default');
  window.fmrWebpackShareScope = __webpack_share_scopes__.default;
};

window
  .fmrInitializeWebpackSharing()
  .then(() => {
    const hostApplication = document.createElement('script');

    hostApplication.type = 'module';
    hostApplication.src = '/.browser-test/module-federation-host.js';
    hostApplication.addEventListener('error', () => {
      const status = document.querySelector('#runtime-status');

      if (status) {
        status.textContent = 'Webpack host application failed to load';
      }
    });
    document.head.append(hostApplication);
  })
  .catch((error) => {
    const status = document.querySelector('#runtime-status');

    if (status) {
      status.textContent = error instanceof Error ? error.message : 'Webpack share scope failed';
    }
  });
