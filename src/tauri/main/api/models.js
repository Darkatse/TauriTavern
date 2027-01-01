// @ts-check

import { currentModel, listModels, selectModel, subscribeModels } from '../../../scripts/tauritavern/model-list.js';

/** @param {TauriTavernHostApi} api */
export function installModelsApi(api) {
    api.models = {
        list: listModels,
        current: currentModel,
        select: selectModel,
        subscribe: subscribeModels,
    };
}
