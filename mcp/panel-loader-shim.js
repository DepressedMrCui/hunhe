import React from 'react';

let loadedPanelComponent = null;
let loadedModule = null;
let loadError = null;

export function getLoadedPanel() {
  return { Panel: loadedPanelComponent, mod: loadedModule, error: loadError };
}

window.__ANTIGRAVITY_MCP_APP__ = true;
window.__ModuleLoader__ = {
  load(mod) {
    try {
      const requireFn = (name) => {
        if (name === 'react') return React;
        throw new Error(`Unsupported require in MCP App: ${name}`);
      };
      const exported = mod.factory(requireFn);
      loadedModule = exported;
      exported.apply({
        slots: {
          inject(_slot, fn) { fn(); },
          register(meta, Comp) {
            if (meta?.name === 'main' && typeof Comp === 'function') {
              loadedPanelComponent = Comp;
            }
          },
        },
      });
    } catch (err) {
      loadError = err;
      console.error('[companion-gate panel] Failed to load client module:', err);
    }
  },
};
if (location.protocol === "http:") window.__SOUL__ = {};
