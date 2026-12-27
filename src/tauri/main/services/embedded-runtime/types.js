// @ts-check

export {};

/** @typedef {'button' | 'ghost'} EmbeddedRuntimePlaceholder */

/**
 * @typedef {object} EmbeddedRuntimeSlot
 * @property {string} id
 * @property {HTMLElement} element
 * @property {() => boolean} isResident
 * @property {() => boolean} canHydrate
 * @property {() => void} refresh Must not move the DOM.
 * @property {() => void} hydrate
 * @property {(placeholder: EmbeddedRuntimePlaceholder) => void} dehydrate Keeps a page that cannot be restored yet.
 * @property {() => void} dispose
 */

/**
 * @typedef {object} EmbeddedRuntimeProfile
 * @property {string} name
 * @property {number} maxActiveIframes
 * @property {string} rootMargin
 */
