import { expect, onTestFinished, test } from '@rstest/core';
import { createFrontend } from '../helpers/frontend.mjs';

test('wheel steps free-precision counters by 0.01 and keeps native stepping for fixed steps', async () => {
    const { window, load, startHost, close } = await createFrontend({});
    onTestFinished(close);
    await startHost();
    await load('script.js');
    const { eventSource, event_types } = await load('scripts/events.js');
    const started = [event_types.APP_READY, event_types.SETTINGS_UPDATED, event_types.EXTENSION_SETTINGS_LOADED]
        .map(event => new Promise(resolve => eventSource.once(event, resolve)));
    window.jQuery.holdReady(false);
    await Promise.all(started);

    window.document.body.insertAdjacentHTML('beforeend', `
        <input type="range" id="free_range" min="0.5" max="2" step="any">
        <input type="number" id="free_counter" class="neo-range-input" data-for="free_range" min="0.5" max="2" step="any">
        <input type="range" id="fixed_range" min="0.5" max="2" step="0.01">
        <input type="number" id="fixed_counter" class="neo-range-input" data-for="fixed_range" min="0.5" max="2" step="0.01">
    `);

    const wheel = (input, deltaY) => {
        input.focus();
        input.dispatchEvent(new window.WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true }));
    };
    // Wheel handling is throttled to one step per 25 ms across all counters.
    const settle = () => new Promise(resolve => setTimeout(resolve, 60));

    const free = window.document.getElementById('free_counter');
    const freeRange = window.document.getElementById('free_range');
    free.value = '1.2';
    wheel(free, -100);
    // `step="any"` counters have no native step, so the wheel moves them by 0.01 and the
    // change path keeps the paired slider in sync.
    await expect.poll(() => free.value).toBe('1.21');
    expect(freeRange.value).toBe('1.21');

    await settle();
    wheel(free, 100);
    await expect.poll(() => free.value).toBe('1.2');

    await settle();
    free.value = '0.5';
    wheel(free, 100);
    await expect.poll(() => free.value).toBe('0.5');

    await settle();
    free.value = '1.1355';
    wheel(free, -100);
    // Stepping keeps the value's own precision instead of rounding it to the wheel step.
    await expect.poll(() => free.value).toBe('1.1455');

    await settle();
    const fixed = window.document.getElementById('fixed_counter');
    fixed.value = '1.2';
    wheel(fixed, -100);
    await expect.poll(() => fixed.value).toBe('1.21');
});
