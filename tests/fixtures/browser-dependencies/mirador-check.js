// Mirador is isolated from the editor, just as in the application's viewer frame.
window.miradorReady = (async () => {
    const viewer = Mirador.viewer({id: 'viewer', windows: [], workspaceControlPanel: {enabled: false}});
    viewer.store.dispatch(Mirador.updateConfig({language: 'de', window: {allowFullscreen: false}}));
    await new Promise((resolve, reject) => {
        const target = document.querySelector('#viewer');
        if (target.childElementCount) { resolve(); return; }
        const timer = setTimeout(() => { observer.disconnect(); reject(new Error('Mirador did not render')); }, 3000);
        const observer = new MutationObserver(() => {
            if (target.childElementCount) { clearTimeout(timer); observer.disconnect(); resolve(); }
        });
        observer.observe(target, {childList: true});
    });
    const state = viewer.store.getState();
    return state.config.language === 'de' && state.config.window.allowFullscreen === false
        && document.querySelector('#viewer').childElementCount > 0;
})();
