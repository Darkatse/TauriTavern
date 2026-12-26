const FADE_MS = 100;
/** The list, the composer and a sent message move on one clock, or the bubble dips on its way up. */
export const RISE: KeyframeAnimationOptions = { duration: 300, easing: 'cubic-bezier(.2, .01, .28, .91)' };
const ACROSS: KeyframeAnimationOptions = { ...RISE, easing: 'cubic-bezier(.23, 1, .32, 1)' };

export function easeTiming(element: Element, duration: number): KeyframeAnimationOptions {
    return { duration, easing: getComputedStyle(element).getPropertyValue('--ttia-ease') };
}
export function reducedMotion(): boolean {
    return document.body.classList.contains('reduced-motion');
}

export type MessageBox = { top: number; width: number; height: number; below: number; look: Keyframe };
export function measure(box: HTMLElement): MessageBox {
    const { top, width, height, bottom } = box.getBoundingClientRect();
    const { backgroundColor, borderColor, borderRadius } = getComputedStyle(box);
    return { top, width, height, below: messageOf(box).getBoundingClientRect().bottom - bottom, look: { backgroundColor, borderColor, borderRadius } };
}
function messageOf(box: HTMLElement): HTMLElement {
    return box.closest<HTMLElement>('[data-message-seq]')!;
}

export function reshape(box: HTMLElement, from: MessageBox): void {
    const message = messageOf(box);
    // A new message's entrance would hide the change.
    for (const animation of message.getAnimations()) animation.cancel();
    if (reducedMotion()) return;
    const to = measure(box);
    const timing = easeTiming(box, 250);
    // At its final width throughout, so no line breaks again on the way.
    const input = box.querySelector('.ttia-input');
    if (input) {
        const minWidth = `${input.getBoundingClientRect().width}px`;
        input.animate([{ minWidth }, { minWidth }], timing);
    }
    box.animate([
        { ...from.look, overflow: 'hidden', width: `${from.width}px`, height: `${from.height}px`, marginBottom: `${from.below - to.below}px` },
        { overflow: 'hidden', width: `${to.width}px`, height: `${to.height}px`, marginBottom: '0px' },
    ], timing);
    message.querySelector('.ttia-composer-footer, .ttia-message-actions')?.animate([{ opacity: 0 }, { opacity: 0, offset: .25 }, { opacity: 1 }], timing);
}

export function slide(list: HTMLElement, offset: number): Animation {
    return list.animate([{ transform: `translateY(${offset}px)` }, { transform: 'none' }], reducedMotion() ? 0 : RISE);
}

function copyOf(text: string, width: number): HTMLSpanElement {
    const copy = document.createElement('span');
    copy.textContent = text;
    copy.style.width = `${width}px`;
    return copy;
}
function lineWidths(copy: HTMLElement): string {
    const range = document.createRange();
    range.selectNodeContents(copy);
    return [...range.getClientRects()].map(rect => Math.round(rect.width)).join();
}
const progressOf = (animation: Animation) => animation.effect?.getComputedTiming().progress ?? 1;
const mix = (from: number, to: number, progress: number) => from + (to - from) * progress;

/** The list has already scrolled up by `rise`. */
export function sendFlight({ stage, list, bubble, field, rise }: {
    stage: HTMLElement; list: HTMLElement; bubble: HTMLElement; field: HTMLElement; rise: number;
}): void {
    if (reducedMotion()) return;
    const style = getComputedStyle(bubble);
    const insetX = parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
    const insetY = parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop);
    const padding = parseFloat(getComputedStyle(field).paddingLeft);
    const source = field.getBoundingClientRect();
    const from = { left: source.left + padding - insetX, right: source.right - padding + insetX, top: source.top - insetY, bottom: source.bottom + insetY };

    const layer = document.createElement('div');
    layer.className = 'ttia-user-text ttia-flight';
    layer.ariaHidden = 'true';
    const text = bubble.textContent;
    const landing = copyOf(text, bubble.getBoundingClientRect().width - 2 * insetX);
    const leaving = copyOf(text, source.width - 2 * padding);
    layer.append(landing, leaving);
    stage.append(layer);
    const hidden = Math.max(0, leaving.offsetHeight - source.height);
    if (hidden < 1 && lineWidths(leaving) === lineWidths(landing)) leaving.remove();
    else {
        leaving.style.marginTop = `${-hidden}px`;
        landing.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS });
        leaving.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, fill: 'forwards' });
    }
    layer.animate([{ backgroundColor: 'transparent', borderColor: 'transparent', boxShadow: 'none' }, {}], { duration: FADE_MS });
    field.animate([{ opacity: 0 }, { opacity: 0, offset: .5 }, { opacity: 1 }], RISE);
    const across = layer.animate([], ACROSS);
    const up = slide(list, rise);
    bubble.style.visibility = 'hidden';

    // The bubble still moves while the composer shrinks, so every frame aims at it anew.
    const frame = () => {
        if (!bubble.isConnected) { layer.remove(); return; }
        const x = progressOf(across), y = progressOf(up);
        const origin = stage.getBoundingClientRect(), to = bubble.getBoundingClientRect(), lift = rise * (1 - y);
        const left = mix(from.left, to.left, x), right = mix(from.right, to.right, x);
        const top = mix(from.top, to.top - lift, y), bottom = mix(from.bottom, to.bottom - lift, y);
        layer.style.left = `${left - origin.left}px`; layer.style.width = `${right - left}px`;
        layer.style.top = `${top - origin.top}px`; layer.style.height = `${bottom - top}px`;
        if (up.playState !== 'finished') { requestAnimationFrame(frame); return; }
        layer.remove(); bubble.style.visibility = '';
    };
    frame();
}
