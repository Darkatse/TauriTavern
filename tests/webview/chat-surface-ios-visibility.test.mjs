import { expect, onTestFinished, test } from '@rstest/core';
import { importFrontend } from '../helpers/frontend.mjs';
import { HOSTS, installHostIdentity } from '../helpers/host-identity.mjs';

const { initializeChatVirtualization } = await importFrontend('tauri/main/services/chat-surface/chat-virtualization-state.js');
const { installChatSurfaceRuntime } = await importFrontend('tauri/main/services/chat-surface/install.js');
const { getChatSurfaceParticipantRegistry, getInstalledChatSurfaceController } = await importFrontend('tauri/main/services/chat-surface/runtime.js');

test('iOS retains scroll overscan without granting offscreen runtimes, including the pinned tail', async () => {
    onTestFinished(installHostIdentity(HOSTS.ios));
    initializeChatVirtualization({ chat_virtualization_enabled: true });
    const root = document.createElement('div');
    root.id = 'chat';
    // Mirror the app's block-level spacer. A bare custom element is inline and
    // ignores the virtualizer's height, pinning this fixture to message zero.
    const style = document.createElement('style');
    style.textContent = '#chat > tt-chat-spacer { display:block }';
    document.head.append(style);
    onTestFinished(() => style.remove());
    root.style.cssText = 'height:160px;width:320px;overflow-y:auto;overflow-anchor:none';
    document.body.append(root);
    const messages = Array.from({ length: 140 }, (_, index) => ({ mes: String(index) }));
    const live = new Set();
    getChatSurfaceParticipantRegistry().register({
        id: 'test/visibility', protocolVersion: 1,
        prepareContent({ mesid, content }, claims) {
            claims.claim(content.querySelector('span'), () => {
                live.add(mesid);
                return () => live.delete(mesid);
            });
        },
    });
    const surface = installChatSurfaceRuntime({
        root, managedRuntimeLimit: 4,
        getMessages: () => messages,
        prepareMaterializeOptions: async () => new Map(),
        materializeMessage({ messageId }) {
            const element = document.createElement('div');
            element.className = 'mes';
            element.setAttribute('mesid', String(messageId));
            element.style.height = '200px';
            element.innerHTML = '<div class="mes_text"><span>runtime</span></div>';
            return element;
        },
        syncMountedViewState() {},
        onFault(error) { throw error; },
    });
    const settle = async () => {
        const controller = getInstalledChatSurfaceController();
        for (let i = 0; i < 120; i++) {
            await new Promise(resolve => requestAnimationFrame(resolve));
            const { scheduled, suspended } = controller.snapshot().runtime;
            if (!scheduled && !suspended && live.size) return;
        }
        throw new Error('Timed out waiting for the visible renderer');
    };
    await surface.render();
    await settle();
    expect(surface.getMountedMessageIds().length).toBeGreaterThan(1);
    expect([...live]).toEqual([139]);
    surface.jumpToMessage(42);
    await settle();
    expect(surface.getMountedMessageIds()).toContain(139);
    expect([...live]).toEqual([42]);
    surface.resetEpoch();
    expect(live.size).toBe(0);
});
