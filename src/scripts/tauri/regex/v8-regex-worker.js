// @ts-check

import { planReplace } from './gated-replace.js';

/**
 * Applies scripts whose replacement needs no main-thread macro substitution.
 * @param {{ text: string, scripts: any[] }[]} tasks
 * @param {(taskIndex: number, scriptIndex: number) => void} onScriptStart Announces a script whose regex is about to run
 * @returns {({ text: string } | null)[]} A null slot tells the client to reuse its original string.
 */
export function applyV8RegexTasks(tasks, onScriptStart) {
    return tasks.map((task, taskIndex) => {
        let text = task.text;

        for (let scriptIndex = 0; scriptIndex < task.scripts.length; scriptIndex++) {
            const script = task.scripts[scriptIndex];
            const replace = planReplace(text, new RegExp(script.pattern, script.flags));
            if (replace === null) {
                continue;
            }
            onScriptStart(taskIndex, scriptIndex);
            text = replace((...args) => script.replacement.replaceAll(
                /\$(\d+)|\$<([^>]+)>/g,
                (_, index, name) => {
                    const groups = args.at(-1);
                    const capture = index
                        ? args[Number(index)]
                        : (groups && typeof groups === 'object' ? groups[name] : undefined);
                    return capture
                        ? script.trimStrings.reduce((value, trim) => value.replaceAll(trim, ''), capture)
                        : '';
                },
            ));
        }

        // Don't structured-clone the entire message back when no replacement changed it.
        return text === task.text ? null : { text };
    });
}

if (typeof self !== 'undefined') {
    self.onmessage = event => {
        try {
            const tasks = applyV8RegexTasks(event.data.tasks, (taskIndex, scriptIndex) => {
                // The key contains the entire pattern. The client already has it.
                self.postMessage({ type: 'script-start', taskIndex, scriptIndex });
            });
            self.postMessage({ type: 'result', tasks });
        } catch (error) {
            self.postMessage({
                type: 'error',
                message: error instanceof Error ? error.message : String(error),
            });
        }
    };
}
