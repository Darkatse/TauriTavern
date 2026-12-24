const MACRO_SYNTAX = /{{|<(?:USER|BOT|CHAR|CHARIFNOTGROUP|GROUP)>/i;

/** Whether the text holds a macro: an opener, or a marker such as <USER>. */
export function hasMacroSyntax(text) {
    return MACRO_SYNTAX.test(text);
}
