import { listen } from '../../../tauri-bridge.js';
import { t } from '../../i18n.js';
import { escapeHtml, humanFileSize } from '../../utils.js';

/**
 * @typedef {{ type: 'progress', model: string, received: number, total: number }
 *     | { type: 'ended', model: string }} LocalModelDownloadEvent
 */

/** @returns {Promise<() => void>} */
export function showLocalModelDownloads() {
    /** @type {{ toast: JQuery<HTMLElement>, body: JQuery<HTMLElement> } | null} */
    let shown = null;
    return listen('vector:local_model_download', (/** @type {{ payload: LocalModelDownloadEvent }} */ { payload }) => {
        if (payload.type === 'ended') {
            if (shown) {
                toastr.clear(shown.toast);
                shown = null;
            }
            return;
        }

        const progress = `${humanFileSize(payload.received, true)} / ${humanFileSize(payload.total, true)}`;
        if (shown) {
            shown.body.text(progress);
            return;
        }
        const body = $('<span>').text(progress);
        const toast = toastr.info(body, t`Downloading ${escapeHtml(payload.model)}`, {
            closeButton: false,
            escapeHtml: false,
            timeOut: 0,
            extendedTimeOut: 0,
        });
        shown = { toast, body };
    });
}
