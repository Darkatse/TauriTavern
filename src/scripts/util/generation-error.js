// @ts-check

/** The API reported that a generation failed; an abort rejects with an `AbortError` instead. */
export class GenerationError extends Error {
    /**
     * @param {string} message
     * @param {any} [reported] The `error` value of the failed response
     */
    constructor(message, reported) {
        super(message);
        this.name = 'GenerationError';
        this.code = reported?.code;
        this.category = reported?.category;
    }
}
