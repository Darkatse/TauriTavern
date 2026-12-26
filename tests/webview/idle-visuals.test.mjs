import { expect, test } from '@rstest/core';

test('hidden host effects resume on return without pausing extension animations or changing drawer state', async () => {
    const styles = ['/style.css', '/css/streaming-display.css'].map(href => {
        const sheet = document.createElement('link');
        sheet.rel = 'stylesheet';
        sheet.href = href;
        return sheet;
    });
    const fixture = document.createElement('div');
    fixture.innerHTML = `<div id="top-settings-holder"><div class="drawer">
        <div class="drawer-content openDrawer"><div class="extension" style="animation: slide 2s infinite"></div></div>
        </div></div><div class="streaming-display"><span class="streaming-display-led"></span></div>
        <dialog class="popup"><div class="popper-modal"></div></dialog>`;
    const html = document.documentElement;
    const hidden = html.hasAttribute('data-tt-page-hidden');
    try {
        await Promise.all(styles.map(sheet => new Promise((resolve, reject) => {
            sheet.onload = resolve;
            sheet.onerror = reject;
            document.head.append(sheet);
        })));
        document.body.append(fixture);
        const style = selector => getComputedStyle(fixture.querySelector(selector));
        const popup = fixture.querySelector('dialog');
        popup.showModal();
        popup.setAttribute('opening', '');
        expect(style('dialog').backfaceVisibility).toBe('hidden');
        popup.removeAttribute('opening');
        expect(style('dialog').backfaceVisibility).toBe('visible');
        for (const background of [false, true, false]) {
            html.toggleAttribute('data-tt-page-hidden', background);
            expect(popup.open).toBe(true);
            expect(style('.popper-modal').backdropFilter === 'none').toBe(background);
            expect(style('.drawer-content').display).toBe('block');
            expect(style('.drawer-content').backdropFilter === 'none').toBe(background);
            expect(style('.streaming-display-led').animationPlayState).toBe(background ? 'paused' : 'running');
            expect(style('.extension').animationPlayState).toBe('running');
        }
        popup.close();
        const drawer = fixture.querySelector('.drawer-content');
        drawer.style.setProperty('--animation-duration-2x', '0ms');
        drawer.classList.replace('openDrawer', 'closedDrawer');
        expect(style('.drawer-content').display).toBe('none');
        expect(style('.drawer-content').backdropFilter).toBe('none');
        drawer.classList.replace('closedDrawer', 'openDrawer');
        expect(style('.drawer-content').backdropFilter).not.toBe('none');
    } finally {
        html.toggleAttribute('data-tt-page-hidden', hidden);
        fixture.remove();
        for (const sheet of styles) sheet.remove();
    }
});
