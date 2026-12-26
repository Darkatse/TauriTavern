// @ts-check

import { preinstallApiConnectionsSubtreeGates } from '../../adapters/panel-runtime/api-connections-subtree-gates.js';

// Register before upstream jQuery change handlers. Until the canonical settings
// activate the manager these listeners are inert, including when the profile is off.
export function preinstallPanelRuntime() {
    preinstallApiConnectionsSubtreeGates();
}
