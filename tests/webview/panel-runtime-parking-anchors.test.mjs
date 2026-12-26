import { expect, test } from '@rstest/core';
import { frontendText, importFrontend } from '../helpers/frontend.mjs';

const indexHtml = await frontendText('index.html');
const { createEmbeddedRuntimeManager } = await importFrontend('tauri/main/services/embedded-runtime/embedded-runtime-manager.js');
const { resolvePanelRuntimeProfile } = await importFrontend('tauri/main/services/panel-runtime/panel-runtime-profiles.js');
const { installTopSettingsPanelParking, installDrawerPopoutParking, installDrawerThumbnailRelease } = await importFrontend('tauri/main/adapters/panel-runtime/top-settings-panel-parking.js');
const { installExtensionsSubtreeGates } = await importFrontend('tauri/main/adapters/panel-runtime/extensions-subtree-gates.js');
const { setTopLevelDrawerOpen } = await importFrontend('scripts/drawers.js');
const { activateApiConnectionsSubtreeGates } = await importFrontend('tauri/main/adapters/panel-runtime/api-connections-subtree-gates.js');

// Assert against the shipped markup: index.html is merged from upstream periodically.
function renderIndexBody() {
    const html = indexHtml.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    const start = html.indexOf('>', html.indexOf('<body')) + 1;
    document.body.innerHTML = html.slice(start, html.lastIndexOf('</body>'));
}

function installParking(profileName) {
    const manager = createEmbeddedRuntimeManager({ profile: resolvePanelRuntimeProfile(profileName) });
    const { pinnedSelectors } = installTopSettingsPanelParking({ manager });
    return { manager, pinnedSelectors };
}

test('compat parking keeps required bounds and third-party anchors reachable', () => {
    renderIndexBody();
    const { manager, pinnedSelectors } = installParking('compat');

    // Drawers ship closed, so installing already parked the left nav.
    expect(document.querySelector('#left-nav-panel .scrollableInner')).toBeNull();
    expect(document.getElementById('openai_max_context')).not.toBeNull();
    expect(document.getElementById('max_context')).not.toBeNull();
    expect(document.getElementById('amount_gen')).not.toBeNull();
    expect(document.getElementById('temp')).not.toBeNull();
    expect(document.getElementById('temp_textgenerationwebui')).not.toBeNull();
    expect(document.getElementById('kobold_api-presets')).not.toBeNull();
    expect(document.getElementById('openai_api-presets')).not.toBeNull();
    expect(document.getElementById('textgenerationwebui_api-presets')).not.toBeNull();
    expect(document.getElementById('completion_prompt_manager')).not.toBeNull();
    expect(document.getElementById('tokenizer')).not.toBeNull();
    expect(document.getElementById('instruct_presets')).not.toBeNull();
    expect(document.getElementById('bg_menu_content')).not.toBeNull();

    manager.setVisible('panel:left-nav-panel', true);
    manager.reconcile();

    const scrollable = document.querySelector('#left-nav-panel .scrollableInner');
    expect(scrollable).not.toBeNull();
    for (const selector of pinnedSelectors) {
        expect(scrollable.contains(document.querySelector(selector)), `${selector} must return to the parked root`).toBe(true);
    }
});

test('aggressive parking keeps required bounds but drops the third-party anchors', () => {
    renderIndexBody();
    installParking('aggressive');

    expect(document.getElementById('world_editor_select')).not.toBeNull();
    expect(document.getElementById('world_popup_entries_list')).toBeNull();
    expect(document.querySelector('#left-nav-panel .scrollableInner')).toBeNull();
    expect(document.getElementById('openai_max_context')).not.toBeNull();
    expect(document.getElementById('max_context')).not.toBeNull();
    expect(document.getElementById('amount_gen')).not.toBeNull();
    expect(document.getElementById('temp')).not.toBeNull();
    expect(document.getElementById('temp_textgenerationwebui')).not.toBeNull();
    expect(document.getElementById('kobold_api-presets')).toBeNull();
    expect(document.getElementById('openai_api-presets')).toBeNull();
    expect(document.getElementById('textgenerationwebui_api-presets')).toBeNull();
    expect(document.getElementById('tokenizer')).not.toBeNull();
    expect(document.getElementById('instruct_presets')).not.toBeNull();
    expect(document.getElementById('bg_menu_content')).not.toBeNull();
});

test('API connections gates keep the custom form for a saved custom source variant', () => {
    renderIndexBody();
    document.getElementById('main_api').value = 'openai';
    document.getElementById('chat_completion_source').value = 'custom_gemini_generate_content';
    activateApiConnectionsSubtreeGates({ manager: createEmbeddedRuntimeManager({ profile: resolvePanelRuntimeProfile('compat') }) });

    expect(document.getElementById('custom_api_url_text')).not.toBeNull();
    expect(document.getElementById('custom_model_id')).not.toBeNull();
    expect(document.getElementById('model_custom_select')).not.toBeNull();
    expect(document.getElementById('openai_form').children).toHaveLength(0);
});

test('closed extensions keep live controls, frame identity and the order of late mounts', () => {
    renderIndexBody();
    const panel = document.getElementById('rm_extensions_block');
    const sd = document.getElementById('sd_container');
    sd.innerHTML = '<select id="sd_model"><option selected>fixture</option></select>';
    document.getElementById('summarize_container').innerHTML = '<textarea id="memory_contents"></textarea>';
    document.getElementById('qr_container').innerHTML = '<button id="qr_action"></button>';
    document.getElementById('tts_container').innerHTML = '<input type="checkbox" id="tts_enabled" checked>';
    const frame = document.createElement('iframe');
    document.getElementById('assets_container').append(frame);
    const page = frame.contentDocument;
    const idle = document.getElementById('idle_container');
    const first = document.createElement('span');
    idle.append(first);
    const manager = createEmbeddedRuntimeManager({ profile: resolvePanelRuntimeProfile('compat') });
    const gates = installExtensionsSubtreeGates({ manager });
    expect(first.isConnected).toBe(false);
    expect(document.querySelector('#sd_model').value).toBe('fixture');
    expect(document.querySelector('#qr_action')).not.toBeNull();
    expect(document.querySelector('#tts_enabled').checked).toBe(true);
    document.querySelector('#memory_contents').value = 'updated while closed';
    const late = document.createElement('button');
    idle.append(late);
    setTopLevelDrawerOpen(panel, true);
    expect([...idle.children]).toEqual([first, late]);
    expect(document.querySelector('#memory_contents').value).toBe('updated while closed');
    expect(frame.contentDocument).toBe(page);
    gates.dispose();
});

test('a transient drawer only covers existing inactive popouts and respects later owner changes', async () => {
    document.body.innerHTML = '<div id="top-settings-holder"><div class="drawer"><button class="drawer-toggle"></button><div class="drawer-content closedDrawer"></div></div></div>'
        + '<div id="movingDivs"><div class="draggable" style="display:flex">existing</div><div class="draggable"><iframe></iframe></div></div>'
        + '<div id="qr--popout">buttons</div>';
    const drawer = document.querySelector('.drawer-content');
    const [existing, live] = document.querySelectorAll('.draggable');
    const qr = document.getElementById('qr--popout');
    const dispose = installDrawerPopoutParking();
    setTopLevelDrawerOpen(drawer, true);
    expect(existing.style.display).toBe('none');
    expect(live.style.display).toBe('');
    expect(qr.style.display).toBe('none');
    qr.style.display = 'grid';
    setTopLevelDrawerOpen(drawer, false);
    expect(existing.style.display).toBe('flex');
    expect(qr.style.display).toBe('grid');
    setTopLevelDrawerOpen(drawer, true);
    expect(existing.style.display).toBe('none');
    drawer.classList.add('pinnedOpen');
    await Promise.resolve();
    expect(existing.style.display).toBe('flex');
    dispose();
});

test('without DOM parking, closed list drawers release host thumbnails and restore the current list', () => {
    document.body.innerHTML = '<div id="top-settings-holder"><div class="drawer"><button class="drawer-toggle"></button>'
        + '<nav class="drawer-content closedDrawer" style="display:none" id="right-nav-panel"><div id="rm_print_characters_block">'
        + '<div class="character_select"><div class="avatar"><img loading="lazy"><img loading="lazy"></div></div></div>'
        + '<div id="group_avatar_preview"><img loading="lazy"></div><iframe></iframe></nav></div>'
        + '<div class="drawer"><button class="drawer-toggle"></button><div class="drawer-content openDrawer" id="PersonaManagement">'
        + '<div id="user_avatar_block"><div class="avatar-container"><div class="avatar"><img loading="lazy"><img loading="lazy" srcset="custom.png"></div></div></div></div></div></div>';
    const drawer = document.querySelector('nav');
    const [first, second, preview] = drawer.querySelectorAll('img');
    const persona = document.getElementById('PersonaManagement');
    const [avatar, custom] = persona.querySelectorAll('img');
    const page = drawer.querySelector('iframe').contentDocument;
    const src = '/thumbnail?type=avatar&file=test';
    first.src = second.src = preview.src = src;
    const personaSrc = '/thumbnail?type=persona&list=true&file=test';
    avatar.src = custom.src = personaSrc;
    const dispose = installDrawerThumbnailRelease();
    expect(first.hasAttribute('src')).toBe(false);
    expect(preview.getAttribute('src')).toBe(src);
    expect(avatar.getAttribute('src')).toBe(personaSrc);
    persona.style.display = 'block';
    setTopLevelDrawerOpen(persona, false);
    expect(avatar.getAttribute('src')).toBe(personaSrc);
    persona.style.display = 'none';
    persona.dispatchEvent(new TransitionEvent('transitionend', { propertyName: 'display' }));
    expect(avatar.hasAttribute('src')).toBe(false);
    expect(custom.getAttribute('src')).toBe(personaSrc);
    first.loading = 'eager';
    second.src = '/thumbnail?type=avatar&file=new';
    setTopLevelDrawerOpen(drawer, true);
    expect(first.getAttribute('src')).toBe(src);
    expect(second.getAttribute('src')).toBe('/thumbnail?type=avatar&file=new');
    expect(drawer.querySelector('iframe').contentDocument).toBe(page);
    dispose();
    expect(avatar.getAttribute('src')).toBe(personaSrc);
});
