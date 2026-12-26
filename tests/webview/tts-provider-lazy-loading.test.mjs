import { expect, onTestFinished, test } from '@rstest/core';
import { createFrontend } from '../helpers/frontend.mjs';
import { HOSTS } from '../helpers/host-identity.mjs';

test('the selected TTS provider loads on demand without fetching other provider modules', async () => {
    const frontend = await createFrontend({ identity: HOSTS.ios });
    onTestFinished(frontend.close);
    await frontend.startHost();
    await frontend.load('script.js');

    const { loadTtsProviderClass, getTtsProviderNames } = await frontend.load('scripts/extensions/tts/provider-registry.js');
    expect(getTtsProviderNames()).toContain('System');
    expect(getTtsProviderNames()).toContain('Kokoro');
    frontend.window.performance.clearResourceTimings();

    const SystemProvider = await loadTtsProviderClass('System');
    expect(typeof SystemProvider).toBe('function');

    const resources = frontend.window.performance.getEntriesByType('resource').map(entry => entry.name);
    expect(resources).toContain(new URL('/scripts/extensions/tts/system.js', frontend.window.location.href).href);
    expect(resources).not.toContain(new URL('/scripts/extensions/tts/kokoro.js', frontend.window.location.href).href);
    expect(resources).not.toContain(new URL('/scripts/extensions/tts/alltalk.js', frontend.window.location.href).href);
});
