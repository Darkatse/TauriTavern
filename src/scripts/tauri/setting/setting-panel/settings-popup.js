import { callGenericPopup, POPUP_RESULT, POPUP_TYPE } from '../../../popup.js';
import { getCurrentLocale, translate } from '../../../i18n.js';
import { invoke, pickDataRoot, updateTauriTavernSettings } from '../../../../tauri-bridge.js';
import { isCommandCancelled } from '../../../util/command-error-utils.js';
import { runTaskOrPopup, showErrorPopup } from './popup-utils.js';
import {
    loadChatBackupStorageStats,
    loadTauriTavernSettingsViewModel,
} from './settings-view-model.js';
import { buildTauriTavernSettingsUpdate } from './settings-patch.js';
import { applyTauriTavernSettingsUpdateEffects } from './settings-effects.js';
import { callTauriTavernPanelPopup, createTauriTavernPanelPopup } from '../panel-popup.js';
import { setOledBackgroundEnabled } from '../oled-background.js';
import { buildThumbnailUrl } from '../../../../tauri/main/context/asset-path-helpers.js';

const SETTINGS_STYLE_ID = 'tauritavern-settings-style';

const HELP_TOPICS = {
    embeddedRuntime: {
        title: 'Embedded Runtime',
        lines: [
            'Embedded Runtime help: off',
            'Embedded Runtime help: auto',
            'Embedded Runtime help: balanced',
            'Embedded Runtime help: saver',
            'iOS Strict (Experimental), iOS only: keeps at most 4 embedded pages alive and reclaims a message page as soon as it leaves the viewport. Uses the least memory, but a page that scrolls back into view reloads, so its scripts run again and unsaved state in it is reset.',
        ],
    },
    chatVirtualization: {
        title: 'Chat DOM Virtualization',
        lines: [
            'Chat DOM virtualization fully solves the performance problems caused by rendering many messages in very long chats.',
            'When enabled, only messages near the viewport and the newest message stay mounted. Turn it off to use upstream SillyTavern chat rendering. Renderer extensions must support ChatSurface.',
        ],
    },
    coldSwipes: {
        title: 'Load historical swipes on demand',
        lines: [
            'Reduces memory use by loading alternate swipes of older messages only when needed. Opening a chat loads current text and all swipes of the last message.',
            'Only affects display, not saving or exporting. Requires reload to apply.',
        ],
    },
    iosOffscreenImageRelease: {
        title: "Release offscreen chat images (iOS)",
        lines: [
            "Experimental, iOS only. Removes the src of decoded images in messages far outside the viewport and restores it when they come back, so WebKit can drop their bitmaps.",
            "Extensions that read chat images while they are offscreen (screenshots, exports, galleries) will find them empty until they are scrolled back into view. Requires reload to apply.",
        ],
    },
    codeMirrorEditor: {
        title: 'CodeMirror Editor',
        lines: [
            'When enabled, supported textareas in Preset, World Info, Regex, and Quick Reply editors use CodeMirror. The editor bundle is loaded only when needed.',
            "Text is synchronized at each feature's existing save or update boundary, reducing full-text copies while typing.",
            'Some textarea-specific features, including macro autocomplete and Markdown shortcuts, are not available in CodeMirror.',
            'Requires reload to apply.',
        ],
    },
    automaticChatBackups: {
        title: 'Automatic Chat Backups',
        lines: [
            'Create a backup automatically when an eligible chat save completes.',
        ],
    },
    zstdCompression: {
        title: 'zstd Compression',
        lines: [
            'zstd compression applies to all chat backups.',
            'When this setting changes, existing backups are converted in the background.',
            'TauriTavern can read zstd backups directly. SillyTavern does not support this backup format.',
        ],
    },
    backupsPerCharacterOrGroup: {
        title: 'Backups per character or group',
        lines: [
            'Maximum backups sharing the same character or group name.',
        ],
    },
    generationNotifications: {
        title: 'Generation notifications',
        lines: ['Notifies you when generation ends while TauriTavern is in the background.'],
    },
    generationNotificationsWithProgress: {
        title: 'Generation notifications',
        lines: [
            'Shows generation progress and notifies you when generation ends.',
            'On Android and iOS, the system strictly limits generation by apps in the background. When this is off, leaving the app may let the system pause or end the generation.',
        ],
    },
    closeToTray: {
        title: 'Minimize to tray on close (Windows)',
        lines: [
            'Minimize to tray help: on',
            'Minimize to tray help: off',
            'Minimize to tray help: exit',
        ],
    },
    claudePromptCache: {
        title: 'Claude Prompt Cache',
        lines: [
            'Prompt Cache help: scope',
            'Prompt Cache help: breakpoint',
        ],
    },
    allowKeysExposure: {
        title: 'Allow Keys Exposure',
        lines: [
            'When enabled, API keys can be viewed/copied inside the app. Takes effect after restart.',
        ],
    },
    avatarPersonaOriginalImages: {
        title: 'Enable Character/User Avatar Original Images',
        lines: [
            'When enabled, character/user avatars in chat load full-size images, and lists keep thumbnails. Takes effect after reload.',
        ],
    },
    oledBackground: {
        title: 'OLED Pure Black Background',
        lines: [
            'Use pure black backgrounds and hide wallpaper on this device, keeping theme text and accent colors.',
        ],
    },
    dynamicTheme: {
        title: 'Dynamic Theme & Wallpaper',
        lines: [
            'Dynamic Theme help: mapping',
            'Dynamic Theme help: behavior',
        ],
    },
};

function ensureSettingsStyle() {
    if (document.getElementById(SETTINGS_STYLE_ID)) {
        return;
    }

    const link = document.createElement('link');
    link.id = SETTINGS_STYLE_ID;
    link.rel = 'stylesheet';
    link.href = new URL('./settings-app.css', import.meta.url).href;
    document.head.appendChild(link);
}

async function importSettingsBundle() {
    return import(new URL('../dist/settings.bundle.js', import.meta.url).href);
}

function readThemeOptions() {
    const upstreamThemeSelect = document.getElementById('themes');
    if (!(upstreamThemeSelect instanceof HTMLSelectElement)) {
        throw new Error('TauriTavern settings: TauriTavern theme selector not found');
    }

    return Array.from(upstreamThemeSelect.options).map((option) => ({
        value: option.value,
        label: option.textContent || option.value,
    }));
}

function getBackgroundThumbnailUrl(filename, isAnimated) {
    if (filename.toLowerCase().endsWith('.mp4')) {
        return '/img/No-Image-Placeholder.svg';
    }

    return buildThumbnailUrl('bg', filename, { static: isAnimated });
}

async function readBackgroundOptions() {
    const {
        background_settings,
        refreshSystemBackgroundEntries,
    } = await import('../../../backgrounds.js');

    const backgroundEntries = await refreshSystemBackgroundEntries();

    return {
        currentBackground: String(background_settings.name || ''),
        backgroundOptions: backgroundEntries.map((entry) => ({
            value: entry.filename,
            label: entry.filename,
            thumbnailUrl: getBackgroundThumbnailUrl(entry.filename, entry.isAnimated),
            isAnimated: entry.isAnimated,
        })),
    };
}

function createPopupColumn() {
    const root = document.createElement('div');
    root.className = 'flex-container flexFlowColumn';
    root.style.gap = '10px';
    return root;
}

function setWallpaperPickerSelection(root, selectedValue) {
    for (const item of root.querySelectorAll('.tt-wallpaper-picker-item')) {
        item.classList.toggle('is-selected', item.getAttribute('data-value') === selectedValue);
    }
}

function createWallpaperPickerItem(option, selected, onSelect) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'tt-wallpaper-picker-item';
    item.dataset.value = option.value;
    item.title = option.label;

    const thumbnail = document.createElement('span');
    thumbnail.className = 'tt-wallpaper-picker-thumb';
    thumbnail.style.backgroundImage = `url("${option.thumbnailUrl}")`;

    const label = document.createElement('span');
    label.className = 'tt-wallpaper-picker-label';
    label.textContent = option.label;

    item.append(thumbnail, label);
    item.classList.toggle('is-selected', selected === option.value);
    item.addEventListener('click', () => onSelect(option.value));

    return item;
}

async function chooseWallpaper(backgroundOptions, request = {}) {
    if (backgroundOptions.length === 0) {
        await callGenericPopup(translate('No backgrounds available'), POPUP_TYPE.TEXT, '', {
            okButton: translate('OK'),
            allowVerticalScrolling: true,
            wide: false,
            large: false,
        });
        return null;
    }

    const requestedValue = String(request?.currentValue || '');
    let selected = backgroundOptions.some((option) => option.value === requestedValue)
        ? requestedValue
        : backgroundOptions[0].value;

    const picker = document.createElement('div');
    picker.className = 'tt-wallpaper-picker';

    for (const option of backgroundOptions) {
        picker.appendChild(createWallpaperPickerItem(option, selected, (nextValue) => {
            selected = nextValue;
            setWallpaperPickerSelection(picker, selected);
        }));
    }

    const result = await callGenericPopup(picker, POPUP_TYPE.CONFIRM, '', {
        okButton: translate('Select'),
        cancelButton: translate('Cancel'),
        allowVerticalScrolling: true,
        wide: true,
        large: false,
    });

    return result === POPUP_RESULT.AFFIRMATIVE ? selected : null;
}

async function showHelpTopic(topicId) {
    const topic = HELP_TOPICS[topicId];
    if (!topic) {
        throw new Error(`Unknown TauriTavern settings help topic: ${topicId}`);
    }

    const content = createPopupColumn();
    const title = document.createElement('b');
    title.textContent = translate(topic.title);
    content.appendChild(title);

    for (const lineKey of topic.lines) {
        const line = document.createElement('div');
        line.textContent = translate(lineKey);
        content.appendChild(line);
    }

    await callGenericPopup(content, POPUP_TYPE.TEXT, '', {
        okButton: translate('Close'),
        allowVerticalScrolling: true,
        wide: false,
        large: false,
    });
}

async function showChatVirtualizationCompatibility() {
    const content = createPopupColumn();
    const title = document.createElement('b');
    title.textContent = translate('ChatSurface renderer requirements');
    const explanation = document.createElement('div');
    explanation.textContent = translate(
        'Chat DOM Virtualization requires renderer extensions that support ChatSurface. Use the official versions listed below or later:',
    );
    content.append(title, explanation);

    for (const [labelKey, repository, href] of [
        ['JS-Slash-Runner 4.9.1 or later:', 'N0VI028/JS-Slash-Runner', 'https://github.com/N0VI028/JS-Slash-Runner'],
        ['LittleWhiteBox 3.0.4 or later:', 'RT15548/LittleWhiteBox', 'https://github.com/RT15548/LittleWhiteBox'],
    ]) {
        const line = document.createElement('div');
        const link = document.createElement('a');
        link.href = href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = repository;
        line.append(`${translate(labelKey)} `, link);
        content.appendChild(line);
    }

    const repositoryNotice = document.createElement('div');
    repositoryNotice.textContent = translate(
        'If an extension was installed from another repository, reinstall it from the official repository to receive upstream updates.',
    );
    content.appendChild(repositoryNotice);

    await callGenericPopup(content, POPUP_TYPE.TEXT, '', {
        okButton: translate('Close'),
        allowVerticalScrolling: true,
        wide: false,
        large: false,
    });
}

async function showGenerationNotificationsOffNotice() {
    const content = createPopupColumn();
    const title = document.createElement('b');
    title.textContent = translate('Generation notifications turned off');
    const explanation = document.createElement('div');
    explanation.textContent = translate(
        'Note: with notifications off, the system may pause or end TauriTavern while it is in the background, and a reply being generated may not arrive.',
    );
    content.append(title, explanation);

    await callGenericPopup(content, POPUP_TYPE.TEXT, '', {
        okButton: translate('Close'),
        allowVerticalScrolling: true,
        wide: false,
        large: false,
    });
}

async function reconcileGenerationNotificationsChange(update, capabilities) {
    if (!update.changes.generationNotificationsEnabled) {
        return;
    }

    if (!update.next.generationNotificationsEnabled) {
        if (capabilities.backgroundShowsProgressUi) {
            await showGenerationNotificationsOffNotice();
        }
        return;
    }

    let permission = await invoke('get_notification_permission_state');
    if (permission === 'prompt') {
        permission = await invoke('request_notification_permission');
    }
    if (permission === 'denied') {
        toastr.warning(
            translate(
                'System notification permission is disabled. To be notified when generation ends, enable notifications for TauriTavern in system settings.',
            ),
        );
    }
}

async function confirmChatBackupHistoryPurge() {
    const content = createPopupColumn();
    const title = document.createElement('b');
    title.textContent = translate('Disable chat backup history?');
    const explanation = document.createElement('div');
    explanation.textContent = translate(
        'Setting any chat backup limit to 0 deletes all existing chat backups in the background. This cannot be undone.',
    );
    content.append(title, explanation);

    const result = await callGenericPopup(content, POPUP_TYPE.CONFIRM, '', {
        okButton: translate('Disable and delete backups'),
        cancelButton: translate('Cancel'),
        allowVerticalScrolling: true,
        wide: false,
        large: false,
    });

    return result === POPUP_RESULT.AFFIRMATIVE;
}

async function chooseDataRoot() {
    const confirm = createPopupColumn();
    const title = document.createElement('b');
    title.textContent = translate('Change Data Directory');
    const hint = document.createElement('div');
    hint.textContent = translate('The app will migrate data on next startup. Restart is required.');
    confirm.append(title, hint);

    const confirmation = await callGenericPopup(confirm, POPUP_TYPE.CONFIRM, '', {
        okButton: translate('Confirm'),
        cancelButton: translate('Cancel'),
        allowVerticalScrolling: true,
        wide: false,
        large: false,
    });
    if (confirmation !== POPUP_RESULT.AFFIRMATIVE) {
        return null;
    }

    const selected = await pickDataRoot();
    if (!selected) {
        return null;
    }

    const saved = createPopupColumn();
    const message = document.createElement('div');
    message.textContent = translate('Data directory saved. Restart to apply.');
    const pathPreview = document.createElement('pre');
    pathPreview.style.margin = '0';
    pathPreview.style.whiteSpace = 'pre-wrap';
    pathPreview.textContent = selected;
    saved.append(message, pathPreview);
    await callGenericPopup(saved, POPUP_TYPE.TEXT, '', {
        okButton: translate('OK'),
        allowVerticalScrolling: true,
        wide: false,
        large: false,
    });

    return selected;
}

async function setKeysExposure(allowed) {
    try {
        await invoke('set_keys_exposure', { allowed, locale: getCurrentLocale() });
        return allowed;
    } catch (error) {
        if (isCommandCancelled(error)) {
            return null;
        }
        throw error;
    }
}

async function setRequestProxy(settings) {
    try {
        const pageProxy = await invoke('set_request_proxy', { settings, locale: getCurrentLocale() });
        if (pageProxy === 'after_restart') {
            toastr.info(translate('Images and scripts on the page use the new proxy setting after a restart.'));
        } else if (pageProxy === 'unsupported_proxy') {
            toastr.warning(translate('Images and scripts on the page cannot use this proxy and stay on the system network settings.'));
        } else if (pageProxy === 'unsupported_system') {
            toastr.warning(translate('Using the proxy for images and scripts on the page requires macOS 14 or iOS 17 and later. For now, only backend connections use it.'));
        }
        return true;
    } catch (error) {
        if (isCommandCancelled(error)) {
            return false;
        }
        throw error;
    }
}

function createSettingsActions(backgroundOptions) {
    return {
        chooseDataRoot: () => runTaskOrPopup(chooseDataRoot),
        setKeysExposure: (allowed) => runTaskOrPopup(() => setKeysExposure(allowed)),
        chooseWallpaper: (request) => runTaskOrPopup(() => chooseWallpaper(backgroundOptions, request)),
        showHelp: (topicId) => runTaskOrPopup(() => showHelpTopic(topicId)),
        manageQuickAccess: () => runTaskOrPopup(async () => {
            const { openExtensionMenuShortcutsManager } = await import('../extension-menu-shortcuts.js');
            await openExtensionMenuShortcutsManager();
        }),
        reloadFrontend: () => runTaskOrPopup(async () => {
            window.location.reload();
        }),
        openFrontendLogs: () => runTaskOrPopup(async () => {
            const { openFrontendLogsPanel } = await import('../dev-logs.js');
            await openFrontendLogsPanel();
        }),
        openBackendLogs: () => runTaskOrPopup(async () => {
            const { openBackendLogsPanel } = await import('../dev-logs.js');
            await openBackendLogsPanel();
        }),
        openRequestInspector: () => runTaskOrPopup(async () => {
            const { openRequestInspector } = await import('../request-inspector.js');
            await openRequestInspector({ select: 'latest' });
        }),
        openSync: () => runTaskOrPopup(async () => {
            const { openSyncPopup } = await import('./sync-popup.js');
            await openSyncPopup();
        }),
    };
}

export async function openTauriTavernSettingsPopup() {
    ensureSettingsStyle();

    const [viewModel, bundle, backgroundModel] = await Promise.all([
        loadTauriTavernSettingsViewModel(),
        importSettingsBundle(),
        readBackgroundOptions(),
    ]);

    const mount = document.createElement('div');
    const appHandle = bundle.mountTauriTavernSettingsApp(mount, {
        viewModel,
        themeOptions: readThemeOptions(),
        backgroundOptions: backgroundModel.backgroundOptions,
        currentBackground: backgroundModel.currentBackground,
        actions: createSettingsActions(backgroundModel.backgroundOptions),
        tr: translate,
    });
    // Kept equal to what is saved, so a retry submits only what is still unsaved.
    let stored = viewModel.values;
    let savedUpdate = null;

    try {
        const popup = createTauriTavernPanelPopup(mount, POPUP_TYPE.CONFIRM, '', {
            label: translate('TauriTavern Settings'),
            okButton: translate('Save'),
            cancelButton: translate('Close'),
            allowVerticalScrolling: true,
            wider: true,
            wide: false,
            large: false,
            onClosing: async (popup) => {
                if (popup.result !== POPUP_RESULT.AFFIRMATIVE) {
                    return true;
                }

                try {
                    const draft = appHandle.getDraft();
                    const update = buildTauriTavernSettingsUpdate(stored, draft);

                    if (
                        update.requiresChatBackupPurgeConfirmation
                        && !await confirmChatBackupHistoryPurge()
                    ) {
                        return false;
                    }

                    if (
                        update.changes.chatVirtualizationEnabled
                        && update.next.chatVirtualizationEnabled
                    ) {
                        await showChatVirtualizationCompatibility();
                    }

                    if (update.requestProxy) {
                        if (!await setRequestProxy(update.requestProxy)) {
                            return false;
                        }
                        stored = { ...stored, requestProxy: update.requestProxy };
                    }

                    if (update.hasChanges) {
                        const updatedSettings = await updateTauriTavernSettings(update.patch);
                        savedUpdate = { update, updatedSettings };
                    }

                    if (draft.oledBackgroundEnabled !== stored.oledBackgroundEnabled) {
                        try {
                            setOledBackgroundEnabled(draft.oledBackgroundEnabled);
                        } catch (error) {
                            console.warn('Could not save OLED background setting:', error);
                            toastr.warning(translate('Could not save OLED background setting.'));
                        }
                    }
                    return true;
                } catch (error) {
                    await showErrorPopup(error);
                    return false;
                }
            },
        });
        const popupPromise = popup.show();
        if (viewModel.values.chatBackups.zstdCompressionEnabled) {
            void loadChatBackupStorageStats()
                .then(appHandle.setChatBackupStorageStats)
                .catch(error => console.warn('Chat backup storage stats are unavailable:', error));
        }

        const result = await popupPromise;

        if (result !== POPUP_RESULT.AFFIRMATIVE || !savedUpdate) {
            return;
        }

        try {
            await reconcileGenerationNotificationsChange(savedUpdate.update, viewModel.capabilities);
        } catch (error) {
            await showErrorPopup(error);
        }

        applyTauriTavernSettingsUpdateEffects(savedUpdate.update, savedUpdate.updatedSettings);
    } finally {
        appHandle.unmount();
    }
}
