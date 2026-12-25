import { power_user } from './power-user.js';
import { delay } from './utils.js';

// Symbol for not primary swipe error
const NOT_PRIMARY = Symbol('not_primary_swipe');

/**
 * A stream which handles Server-Sent Events from a binary ReadableStream like you get from the fetch API.
 */
class EventSourceStream {
    constructor() {
        const decoder = new TextDecoderStream('utf-8');

        const pending = [];
        let boundary = '';
        let lastEventId = '';

        function dispatch(eventChunk, controller) {
            let eventType = '';
            // Split up by single newlines.
            const lines = eventChunk.split(/\n|\r|\r\n/g);
            let eventData = '';
            for (const line of lines) {
                const lineMatch = /([^:]+)(?:: ?(.*))?/.exec(line);
                if (lineMatch) {
                    const field = lineMatch[1];
                    const value = lineMatch[2] || '';

                    switch (field) {
                        case 'event':
                            eventType = value;
                            break;
                        case 'data':
                            eventData += value;
                            eventData += '\n';
                            break;
                        case 'id':
                            // The ID field cannot contain null, per the spec
                            if (!value.includes('\0')) lastEventId = value;
                            break;
                        // We do nothing for the `delay` type, and other types are explicitly ignored
                    }
                }
            }

            // https://html.spec.whatwg.org/multipage/server-sent-events.html#dispatchMessage
            // Skip the event if the data buffer is the empty string.
            if (eventData === '') return;

            if (eventData[eventData.length - 1] === '\n') {
                eventData = eventData.slice(0, -1);
            }

            // Trim the *last* trailing newline only.
            const event = new MessageEvent(eventType || 'message', { data: eventData, lastEventId });
            controller.enqueue(event);
        }

        const sseStream = new TransformStream({
            transform(chunk, controller) {
                // Only an unfinished delimiter can overlap a previous chunk. Keep
                // large inline images in pieces until we see the end of the event.
                const text = boundary + chunk;
                const delimiter = /\r\n\r\n|\r\r|\n\n/g;
                let start = 0;
                let match;
                while ((match = delimiter.exec(text))) {
                    let frame = text.slice(start, match.index);
                    if (pending.length) {
                        pending.push(frame);
                        frame = pending.join('');
                        pending.length = 0;
                    }
                    dispatch(frame, controller);
                    start = delimiter.lastIndex;
                }
                let end = text.length;
                while (end > start && (text[end - 1] === '\r' || text[end - 1] === '\n')) end--;
                if (end > start) pending.push(text.slice(start, end));
                boundary = text.slice(end);
            },
        });

        decoder.readable.pipeThrough(sseStream);

        this.readable = sseStream.readable;
        this.writable = decoder.writable;
    }
}

/**
 * Gets a delay based on the character.
 * @param {string} s The character.
 * @returns {number} The delay in milliseconds.
 */
function getDelay(s) {
    if (!s) {
        return 0;
    }

    const speedFactor = Math.max(100 - power_user.smooth_streaming_speed, 1);
    const defaultDelayMs = speedFactor * 0.4;
    const punctuationDelayMs = defaultDelayMs * 25;

    if ([',', '\n'].includes(s)) {
        return punctuationDelayMs / 2;
    }

    if (['.', '!', '?'].includes(s)) {
        return punctuationDelayMs;
    }

    return defaultDelayMs;
}

/**
 * Parses the stream data and returns the parsed data and the chunk to be sent.
 * @param {object} json The JSON data.
 * @returns {Generator<{data: object, chunk: string, reasoning?: boolean}>} The parsed data and the chunk to be sent.
 */
function* parseStreamData(json) {
    if (typeof json.delta === 'object' && typeof json.delta.message === 'object' && ['tool-plan-delta', 'content-delta'].includes(json.type)) {
        // Cohere
        const text = json?.delta?.message?.content?.text ?? '';
        for (let i = 0; i < text.length; i++) {
            const str = json.delta.message.content.text[i];
            yield {
                data: { ...json, delta: { message: { content: { text: str } } } },
                chunk: str,
            };
        }
        return;
    } else if (typeof json.delta === 'object' && typeof json.delta.text === 'string') {
        // Claude
        if (json.delta.text.length > 0) {
            for (let i = 0; i < json.delta.text.length; i++) {
                const str = json.delta.text[i];
                yield {
                    data: { ...json, delta: { ...json.delta, text: str } },
                    chunk: str,
                };
            }
        }
        return;
    } else if (typeof json.delta === 'object' && typeof json.delta.thinking === 'string') {
        // Claude (reasoning content)
        if (json.delta.thinking.length > 0) {
            for (let i = 0; i < json.delta.thinking.length; i++) {
                const str = json.delta.thinking[i];
                yield {
                    data: { ...json, delta: { ...json.delta, thinking: str } },
                    chunk: str,
                    reasoning: true,
                };
            }
        }
        return;
    } else if (Array.isArray(json.candidates)) {
        // Google VertexAI / AI Studio
        for (let i = 0; i < json.candidates.length; i++) {
            const hasToolCalls = json?.candidates?.[0]?.content?.parts?.some(p => p?.functionCall);
            const hasInlineData = json?.candidates?.[0]?.content?.parts?.some(p => p?.inlineData);
            if (hasToolCalls || hasInlineData) {
                yield { data: json, chunk: '' };
                return;
            }
            if (typeof json.candidates[0].content === 'object' && Array.isArray(json.candidates[i].content.parts)) {
                const parts = json.candidates[i].content.parts;
                for (let j = 0; j < parts.length; j++) {
                    const part = parts[j];
                    if (typeof part.text === 'string') {
                        const chunkCount = part.text.length || (part.thoughtSignature ? 1 : 0);
                        const hasLaterTextPart = parts.slice(j + 1).some(nextPart =>
                            typeof nextPart.text === 'string'
                            && nextPart.text.length > 0
                            && Boolean(nextPart.thought) === Boolean(part.thought));
                        const candidate = json.candidates[0];
                        const content = candidate.content;
                        const original = content.parts[j];
                        // A secondary candidate can have more parts than the primary.
                        // Preserve the original event instead of inventing a primary part.
                        if (chunkCount && (!original || typeof original !== 'object')) {
                            throw new Error('Missing primary Gemini part');
                        }
                        for (let k = 0; k < chunkCount; k++) {
                            const isMetadataOnly = part.text.length === 0;
                            const isLastSymbol = k === chunkCount - 1;
                            const addNewline = !isMetadataOnly && hasLaterTextPart && isLastSymbol;
                            const str = (isMetadataOnly ? '' : part.text[k]) + (addNewline ? '\n\n' : '');
                            const candidates = [{ ...candidate, content: { ...content, parts: [{ ...original, text: str }] } }];
                            const reasoning = part.thought ?? false;
                            yield {
                                data: { ...json, candidates },
                                chunk: str,
                                reasoning,
                            };
                        }
                    }
                }
            }
        }
        return;
    } else if (typeof json.token === 'string' && json.token.length > 0) {
        // NovelAI / KoboldCpp Classic
        for (let i = 0; i < json.token.length; i++) {
            const str = json.token[i];
            yield {
                data: { ...json, token: str },
                chunk: str,
            };
        }
        return;
    } else if (typeof json.content === 'string' && json.content.length > 0 && json.object !== 'chat.completion.chunk') {
        // llama.cpp?
        const isNotPrimary = json?.index > 0;
        if (isNotPrimary) {
            throw new Error('Not a primary swipe', { cause: NOT_PRIMARY });
        }
        for (let i = 0; i < json.content.length; i++) {
            const str = json.content[i];
            yield {
                data: { ...json, content: str },
                chunk: str,
            };
        }
        return;
    } else if (Array.isArray(json.choices)) {
        // OpenAI-likes and friends
        const isNotPrimary = json?.choices?.[0]?.index > 0;
        if (isNotPrimary || json.choices.length === 0) {
            throw new Error('Not a primary swipe', { cause: NOT_PRIMARY });
        }

        const choice = json.choices[0];
        const delta = choice.delta;
        const hasText = value => typeof value === 'string' && value.length > 0;
        if (hasText(choice.text)) {
            return yield* splitChoice(json, choice, 'text');
        } else if (hasText(choice.thinking)) {
            return yield* splitChoice(json, choice, 'thinking', true);
        } else if (typeof delta === 'object') {
            if (hasText(delta.text)) {
                return yield* splitChoice(json, delta, 'text');
            } else if (hasText(delta.reasoning_content)) {
                return yield* splitChoice(json, delta, 'reasoning_content', true);
            } else if (hasText(delta.reasoning)) {
                return yield* splitChoice(json, delta, 'reasoning', true);
            } else if (hasText(delta.content)) {
                return yield* splitChoice(json, delta, 'content');
            } else if (Array.isArray(delta.content) && Array.isArray(delta.content[0]?.thinking)) {
                const thought = delta.content[0].thinking[0];
                if (hasText(thought?.text)) {
                    return yield* splitChoice(json, thought, 'text', true);
                }
            }
        } else if (hasText(choice.message?.content)) {
            return yield* splitChoice(json, choice.message, 'content');
        }
    }

    throw new Error('Unknown event data format');
}

/**
 * The parsed event belongs to this transform. Each yield is serialized before the
 * next one, so even a large choice with logprobs only needs one object graph.
 * Keep the original UTF-16 boundaries and deliver accompanying reply content
 * exactly once, on the last reasoning character.
 */
function* splitChoice(data, target, key, reasoning = false) {
    const text = target[key];
    const deferContent = key === 'reasoning_content' || key === 'reasoning';
    const content = target.content;
    data.choices.length = 1;
    for (let i = 0; i < text.length; i++) {
        const chunk = text[i];
        target[key] = chunk;
        if (deferContent) target.content = i === text.length - 1 ? content : '';
        yield { data, chunk, reasoning };
    }
}

// Providers report probabilities per original frame. Preserve the public SSE data
// on every character, but let the built-in readers consume each batch only once.
const smoothLogprobFrames = new WeakMap();

export function getStreamingLogprobData(event, data) {
    const frame = smoothLogprobFrames.get(event);
    return frame === undefined ? data : frame;
}

/** @param {ReadableStreamDefaultReader<MessageEvent>} reader */
async function* smoothEvents(reader) {
    let lastStr = '';
    while (true) {
        const { value: event, done } = await reader.read();
        if (done) return;

        try {
            const json = event.data === '[DONE]' ? null : JSON.parse(event.data);
            if (!json) {
                lastStr = '';
                yield event;
                continue;
            }

            // Gemini's secondary candidates are excluded from the displayed stream.
            if (json.candidates?.[0]?.index > 0) continue;

            const hasFocus = document.hasFocus();
            const choice = json.choices?.[0];
            // Capture the complete token before splitChoice edits choice.text in place.
            const logprobFrame = choice?.logprobs || json.completion_probabilities || json.logprobs ? {
                choices: choice && [{ text: choice.text, logprobs: choice.logprobs }],
                content: json.content,
                completion_probabilities: json.completion_probabilities,
                logprobs: json.logprobs,
            } : null;
            let emitted = false;
            for (const parsed of parseStreamData(json)) {
                if (hasFocus && !(power_user.smooth_streaming_no_think && parsed.reasoning)) {
                    await delay(getDelay(lastStr));
                }
                const character = new MessageEvent(event.type, { data: JSON.stringify(parsed.data) });
                if (logprobFrame) smoothLogprobFrames.set(character, emitted ? null : logprobFrame);
                yield character;
                lastStr = parsed.chunk;
                emitted = true;
            }
            if (emitted) continue;
        } catch (error) {
            if (error instanceof Error && error.cause !== NOT_PRIMARY) {
                console.debug('Smooth Streaming parsing error', error);
            }
        }
        // Keep unrecognized events and metadata-only frames, including terminal usage.
        yield event;
    }
}

export class SmoothEventSourceStream extends EventSourceStream {
    constructor() {
        super();
        const reader = this.readable.getReader();
        let events = smoothEvents(reader);
        // Expand only on demand. Even with delay disabled, a slow plugin can leave
        // at most one character (and its serialized metadata) waiting in the queue.
        this.readable = new ReadableStream({
            async pull(controller) {
                const { value, done } = await events.next();
                if (!events) return; // Cancelled during an upstream read or delay.
                if (done) controller.close();
                else controller.enqueue(value);
            },
            cancel(reason) {
                events = null;
                return reader.cancel(reason);
            },
        });
    }
}

export function getEventSourceStream() {
    if (power_user.smooth_streaming) {
        return new SmoothEventSourceStream();
    }

    return new EventSourceStream();
}

/**
 * Own the reader for one generation, including early exits by a plugin or the stop button.
 * A provider's [DONE] may precede the host's terminal event. Let the host finish that
 * session normally, but cancel the pipeline on a premature return or parsing failure.
 * @template T
 * @param {ReadableStream<MessageEvent>} stream
 * @param {AbortSignal | null | undefined} signal
 * @param {(data: any, event: MessageEvent) => T} onEvent
 * @param {() => void} [onFinish]
 * @returns {AsyncGenerator<T, void, void>}
 */
export async function* readGenerationEvents(stream, signal, onEvent, onFinish) {
    const reader = stream.getReader();
    let finished = false;
    let failure;
    let cancellation;
    function cancel(reason) {
        cancellation ??= reader.cancel(reason).catch(error => {
            // An errored reader rejects cancel with the original stream error.
            if (error !== reason) console.debug('Failed to cancel generation reader', error);
        });
        return cancellation;
    }
    const onAbort = () => {
        failure = 'reason' in signal ? signal.reason : new DOMException('Generation stopped', 'AbortError');
        void cancel(failure);
    };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (signal?.aborted) throw failure;
            if (done || value.data === '[DONE]') {
                finished = true;
                onFinish?.();
                return;
            }
            yield onEvent(JSON.parse(value.data), value);
        }
    } catch (error) {
        if (!signal?.aborted) failure = error;
        throw failure;
    } finally {
        signal?.removeEventListener('abort', onAbort);
        if (!finished) await cancel(failure);
        reader.releaseLock();
    }
}

export default EventSourceStream;
