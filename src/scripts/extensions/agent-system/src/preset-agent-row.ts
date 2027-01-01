import { DEFAULT_AGENT_PROFILE_ID } from '../../../tauritavern/agent/agent-system-settings.js';
import type { AgentSystemEntryController } from './AgentSystemEntryController';
import { openEmbeddedAssetsPanel } from './embedded-assets-popup';
import { loadRowMenu, reportAgentSystemError } from './host-api';
import { translateAgentSystem as tr } from './i18n';
import { openAgentSystemPanel } from './panel-popup';

const LABEL_ID = 'ttas_preset_agent_label';

function runMenuAction(action: () => void): void {
    try {
        action();
    } catch (error) {
        reportAgentSystemError(error);
        throw error;
    }
}

/**
 * Mounts "Agent | active Profile | Agent Mode | ⋯" below the Chat Completion preset row. It is a
 * second view of the settings entry's controller, so both always agree. Agent Mode runs on Chat
 * Completion only (`agent.chat_completion_required`), so the other preset blocks have no such row.
 */
export async function mountPresetAgentRow(controller: AgentSystemEntryController): Promise<void> {
    const block = document.getElementById('openai_api-presets');
    if (!(block instanceof HTMLElement)) {
        throw new Error('agent.preset_block_unavailable: #openai_api-presets is missing');
    }
    const { createRowMenu } = await loadRowMenu();

    const label = document.createElement('span');
    label.id = LABEL_ID;
    label.className = 'tt-sel-label';
    label.textContent = 'Agent';

    // The controller reports action failures; UI handlers do not await them.
    const select = document.createElement('select');
    select.className = 'text_pole';
    select.setAttribute('aria-label', tr('activeProfile'));
    // One that fails changes nothing, so the menu goes back.
    select.addEventListener('change', () => void controller.setActiveProfile(select.value).catch(render));

    const icon = document.createElement('i');
    icon.setAttribute('aria-hidden', 'true');
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'menu_button menu_button_icon';
    toggle.setAttribute('role', 'switch');
    toggle.setAttribute('aria-label', tr('agentMode'));
    toggle.append(icon);
    toggle.addEventListener('click', () => void controller.toggleAgentMode());

    let renderedProfiles: TauriTavernAgentProfileSummary[] | null = null;
    const render = (): void => {
        const { settings, profiles, loading } = controller.getSnapshot();
        if (renderedProfiles !== profiles) {
            renderedProfiles = profiles;
            select.replaceChildren(...profiles
                .filter((profile) => profile.directRunnable !== false)
                .map((profile) => new Option(profile.displayName || profile.id, profile.id)));
        }
        select.value = settings.activeProfileId || DEFAULT_AGENT_PROFILE_ID;
        select.disabled = loading || select.options.length === 0;
        const enabled = settings.agentModeEnabled;
        toggle.disabled = loading;
        toggle.title = enabled ? tr('agentModeOn') : tr('agentModeOff');
        toggle.setAttribute('aria-checked', String(enabled));
        toggle.classList.toggle('active', enabled);
        icon.className = `fa-fw fa-solid ${enabled ? 'fa-toggle-on' : 'fa-toggle-off'}`;
    };
    controller.subscribe(render);
    render();

    const row = document.createElement('div');
    row.id = 'ttas_preset_agent_row';
    row.className = 'tt-sel-row';
    row.append(label, select, toggle, createRowMenu({
        id: 'ttas_preset_agent_menu',
        subjectId: LABEL_ID,
        items: () => [
            { label: tr('openAgentSystem'), icon: 'up-right-from-square', onSelect: () => runMenuAction(openAgentSystemPanel) },
            { label: tr('openAgentAssets'), icon: 'box-open', onSelect: () => runMenuAction(() => openEmbeddedAssetsPanel({ kind: 'preset', apiId: 'openai' })) },
        ],
    }));
    block.append(row);
}
