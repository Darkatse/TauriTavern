import { expect, onTestFinished, test } from '@rstest/core';
import { createFrontend, importFrontend } from '../helpers/frontend.mjs';
import { HOSTS, installHostIdentity } from '../helpers/host-identity.mjs';

const {
    readLocalStorageUsage,
    runScheduledWebStorageCleanup,
    scheduleWebStorageCleanup,
} = await importFrontend('tauri/main/services/web-storage/web-storage.js');

function openDatabase(name) {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(name, 1);
        request.onupgradeneeded = () => request.result.createObjectStore('records');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

test('a scheduled cleanup deletes only the selection on the next load and reports what the list showed', async () => {
    onTestFinished(installHostIdentity(HOSTS.android));
    localStorage.setItem('tt-test:keep', 'kept');
    localStorage.setItem('tt-test:drop', 'x'.repeat(1000));
    (await openDatabase('tt-test-drop')).close();
    // A connection that ignores versionchange keeps its database from being deleted.
    const busy = await openDatabase('tt-test-busy');
    onTestFinished(() => {
        busy.close();
        localStorage.removeItem('tt-test:keep');
        return new Promise(resolve => { indexedDB.deleteDatabase('tt-test-busy').onsuccess = resolve; });
    });
    const shownBytes = readLocalStorageUsage().entries.find(entry => entry.key === 'tt-test:drop').bytes;

    scheduleWebStorageCleanup({
        localStorageKeys: ['tt-test:drop', 'tt-test:already-gone'],
        databases: ['tt-test-drop', 'tt-test-busy'],
    });
    const report = await runScheduledWebStorageCleanup();

    expect(report).toEqual({
        removedKeys: 1,
        removedBytes: shownBytes,
        deletedDatabases: 1,
        failedDatabases: [{ name: 'tt-test-busy', message: expect.any(String) }],
    });
    expect(localStorage.getItem('tt-test:drop')).toBeNull();
    expect(localStorage.getItem('tt-test:keep')).toBe('kept');
    const names = (await indexedDB.databases()).map(database => database.name);
    expect(names).not.toContain('tt-test-drop');
    expect(await runScheduledWebStorageCleanup(), 'A schedule runs once').toBeNull();
});

test('the Web Storage button opens the manager after compat parked User Settings', async () => {
    const { window, load, startHost, close } = await createFrontend();
    onTestFinished(close);
    await startHost();
    await load('script.js');
    const { createEmbeddedRuntimeManager } = await load('tauri/main/services/embedded-runtime/embedded-runtime-manager.js');
    const { resolvePanelRuntimeProfile } = await load('tauri/main/services/panel-runtime/panel-runtime-profiles.js');
    const { installTopSettingsPanelParking } = await load('tauri/main/adapters/panel-runtime/top-settings-panel-parking.js');
    const { installWebStorage } = await load('scripts/tauri/setting/web-storage.js');
    const { Popup } = await load('scripts/popup.js');

    // At APP_READY, Panel Runtime parks the closed drawer before Web Storage finishes importing.
    const manager = createEmbeddedRuntimeManager({ profile: resolvePanelRuntimeProfile('compat') });
    installTopSettingsPanelParking({ manager });
    expect(window.document.getElementById('web_storage_button')).toBeNull();
    await installWebStorage(Promise.resolve(null));

    manager.setVisible('panel:user-settings-block', true);
    manager.reconcile();
    const shown = Promise.withResolvers();
    const show = Popup.prototype.show;
    Popup.prototype.show = function () {
        shown.resolve(this);
        return show.call(this);
    };
    onTestFinished(() => { Popup.prototype.show = show; });
    window.document.getElementById('web_storage_button').click();

    const popup = await shown.promise;
    const rendered = () => popup.dlg.querySelector('.tt-web-storage');
    if (!rendered()) {
        await new Promise(resolve => new window.MutationObserver((_, observer) => {
            if (rendered()) {
                observer.disconnect();
                resolve();
            }
        }).observe(popup.dlg, { childList: true, subtree: true }));
    }
    expect(popup.dlg.open).toBe(true);
    await popup.completeAffirmative();
});
