import { hostPlatform } from './util/host-identity.js';
import { DOMPurify, Handlebars } from '../lib.js';
import { applyLocale } from './i18n.js';
import { invoke } from '../tauri-bridge.js';

/**
 * @type {Map<string, function>}
 * @description Cache for Handlebars templates.
 */
const TEMPLATE_CACHE = new Map();
const IOS_TEMPLATE_LIMIT = 48;

export function clearTemplateCache() {
    TEMPLATE_CACHE.clear();
}

function getCachedTemplate(key) {
    const template = TEMPLATE_CACHE.get(key);
    if (template && hostPlatform() === 'ios') {
        TEMPLATE_CACHE.delete(key);
        TEMPLATE_CACHE.set(key, template);
    }
    return template;
}

function cacheTemplate(key, template) {
    TEMPLATE_CACHE.set(key, template);
    if (TEMPLATE_CACHE.size > IOS_TEMPLATE_LIMIT && hostPlatform() === 'ios') {
        TEMPLATE_CACHE.delete(TEMPLATE_CACHE.keys().next().value);
    }
}

/**
 * Loads a URL content using XMLHttpRequest synchronously.
 * @param {string} url URL to load synchronously
 * @returns {string} Response text
 */
function getUrlSync(url) {
    console.debug('Loading URL synchronously', url);
    const request = new XMLHttpRequest();
    request.open('GET', url, false); // `false` makes the request synchronous
    request.send();

    if (request.status >= 200 && request.status < 300) {
        return request.responseText;
    }

    throw new Error(`Error loading ${url}: ${request.status} ${request.statusText}`);
}

/**
 * Loads a URL content using fetch asynchronously.
 * @param {string} url URL to load asynchronously
 * @returns {Promise<string>} Response text
 */
async function getUrlAsync(url) {
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`Error loading ${url}: ${response.status} ${response.statusText}`);
    }
    return response.text();
}

/**
 * Normalizes a template path for browser fetch.
 * Relative local paths are converted to absolute paths to avoid base-URL ambiguity.
 * @param {string} path Input template path
 * @returns {string} Normalized path
 */
function normalizeTemplateFetchPath(path) {
    const value = String(path || '').trim();
    if (!value) {
        return value;
    }

    if (/^[a-z]+:\/\//i.test(value) || value.startsWith('data:')) {
        return value;
    }

    return value.startsWith('/') ? value : `/${value}`;
}

/**
 * Parses full-path extension template URLs such as:
 * scripts/extensions/regex/dropdown.html
 * @param {string} templatePath
 * @returns {{ extension: string, name: string } | null}
 */
function parseExtensionTemplatePath(templatePath) {
    const normalized = String(templatePath || '').trim().replace(/^\/+/, '');
    const match = normalized.match(/^scripts\/extensions\/([^/]+)\/([^/]+)\.html$/i);
    if (!match) {
        return null;
    }

    return {
        extension: match[1],
        name: match[2],
    };
}

/**
 * Loads bundled templates through the host, and full-path templates as resources.
 * @param {string} templateId Template ID (e.g., 'emptyBlock')
 * @param {boolean} fullPath Whether templateId is a full path
 * @returns {Promise<string>} Template HTML content
 */
async function getTemplateContent(templateId, fullPath) {
    if (!fullPath) {
        return invoke('read_frontend_template', { name: `${templateId}.html` });
    }

    const extensionTemplate = parseExtensionTemplatePath(templateId);
    if (extensionTemplate && hostPlatform() === 'android') {
        return invoke('read_frontend_extension_template', extensionTemplate);
    }

    return getUrlAsync(normalizeTemplateFetchPath(templateId));
}

/**
 * Renders a Handlebars template asynchronously.
 * @param {string} templateId ID of the template to render
 * @param {Record<string, any>} templateData The data to pass to the template
 * @param {boolean} sanitize Should the template be sanitized with DOMPurify
 * @param {boolean} localize Should the template be localized
 * @param {boolean} fullPath Should the template ID be treated as a full path or a relative path
 * @returns {Promise<string>} Rendered template
 */
export async function renderTemplateAsync(templateId, templateData = {}, sanitize = true, localize = true, fullPath = false) {
    async function fetchTemplateAsync(pathOrId) {
        const cacheKey = fullPath ? pathOrId : `tauri:${pathOrId}`;
        let template = getCachedTemplate(cacheKey);
        if (!template) {
            const templateContent = await getTemplateContent(pathOrId, fullPath);
            template = Handlebars.compile(templateContent);
            cacheTemplate(cacheKey, template);
        }
        return template;
    }

    try {
        const template = await fetchTemplateAsync(templateId);
        let result = template(templateData);

        if (sanitize) {
            result = DOMPurify.sanitize(result);
        }

        if (localize) {
            result = applyLocale(result);
        }

        return result;
    } catch (err) {
        console.error('Error rendering template', templateId, templateData, err);
        toastr.error('Check the DevTools console for more information.', 'Error rendering template');
    }
}

/**
 * Renders a Handlebars template synchronously.
 * @param {string} templateId ID of the template to render
 * @param {Record<string, any>} templateData The data to pass to the template
 * @param {boolean} sanitize Should the template be sanitized with DOMPurify
 * @param {boolean} localize Should the template be localized
 * @param {boolean} fullPath Should the template ID be treated as a full path or a relative path
 * @returns {string} Rendered template
 *
 * @deprecated Use renderTemplateAsync instead.
 */
export function renderTemplate(templateId, templateData = {}, sanitize = true, localize = true, fullPath = false) {
    function fetchTemplateSync(pathToTemplate) {
        let template = getCachedTemplate(pathToTemplate);
        if (!template) {
            const templateContent = getUrlSync(pathToTemplate);
            template = Handlebars.compile(templateContent);
            cacheTemplate(pathToTemplate, template);
        }
        return template;
    }

    try {
        const pathToTemplate = fullPath
            ? normalizeTemplateFetchPath(templateId)
            : `/scripts/templates/${templateId}.html`;
        const template = fetchTemplateSync(pathToTemplate);
        let result = template(templateData);

        if (sanitize) {
            result = DOMPurify.sanitize(result);
        }

        if (localize) {
            result = applyLocale(result);
        }

        return result;
    } catch (err) {
        console.error('Error rendering template', templateId, templateData, err);
        toastr.error('Check the DevTools console for more information.', 'Error rendering template');
    }
}
