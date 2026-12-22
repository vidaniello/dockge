import { parse as parseDotenv } from "dotenv";

/**
 * Interpolation of the variables of a compose file, with the rules of docker compose:
 *   $VAR ${VAR} ${VAR:-default} ${VAR-default} ${VAR:?error} ${VAR?error} ${VAR:+other} ${VAR+other} $$
 * Defaults, errors and replacements can contain other variables.
 * https://docs.docker.com/reference/compose-file/interpolation/
 */

export type Variables = Record<string, string>;

export interface InterpolationProblem {
    /** required: docker compose refuses the file; unset: replaced by an empty string; invalid: wrong syntax */
    type : "required" | "unset" | "invalid";
    /** Variable name ("" when invalid) */
    name : string;
    /** Message written in ${VAR:?message}, or the wrong text */
    message : string;
    /** Where it was found, e.g. [ "services", "web", "image" ] */
    path : string[];
}

type Report = (type : InterpolationProblem["type"], name : string, message : string) => void;

const NAME = /^[A-Za-z_][A-Za-z0-9_]*/;

/** Index of the "}" that closes the "${" whose content starts at "start", -1 if there is none */
function closingBrace(text : string, start : number) : number {
    let depth = 1;
    for (let i = start; i < text.length; i++) {
        if (text[i] === "$" && text[i + 1] === "{") {
            depth++;
            i++;
        } else if (text[i] === "}") {
            depth--;
            if (depth === 0) {
                return i;
            }
        }
    }
    return -1;
}

function has(variables : Variables, name : string) : boolean {
    return Object.prototype.hasOwnProperty.call(variables, name);
}

function replaceBraced(content : string, variables : Variables, report : Report) : string {
    const name = NAME.exec(content)?.[0];
    const match = name ? /^(:?[-?+])?([\s\S]*)$/.exec(content.slice(name.length)) : null;
    if (!name || !match || (!match[1] && match[2])) {
        report("invalid", "", "${" + content + "}");
        return "${" + content + "}";
    }

    const operator = match[1] ?? "";
    const argument = match[2];
    const value = has(variables, name) ? variables[name] : undefined;
    // With ":" an empty variable counts as not set
    const isSet = value !== undefined && !(operator.startsWith(":") && value === "");

    switch (operator.slice(-1)) {
        case "-":
            return isSet ? value : interpolate(argument, variables, report);
        case "+":
            return isSet ? interpolate(argument, variables, report) : "";
        case "?":
            if (!isSet) {
                report("required", name, interpolate(argument, variables, report));
                return "";
            }
            return value;
        default:
            if (!isSet) {
                report("unset", name, "");
                return "";
            }
            return value;
    }
}

/**
 * Replace the variables of a string
 * @param text Text
 * @param variables Values
 * @param report Called for each problem
 */
export function interpolate(text : string, variables : Variables, report : Report = () => {}) : string {
    let result = "";
    for (let i = 0; i < text.length; i++) {
        if (text[i] !== "$") {
            result += text[i];
            continue;
        }

        const rest = text.slice(i + 1);
        if (rest[0] === "$") {
            result += "$";
            i++;
        } else if (rest[0] === "{") {
            const end = closingBrace(text, i + 2);
            if (end === -1) {
                report("invalid", "", text.slice(i));
                return result + text.slice(i);
            }
            result += replaceBraced(text.slice(i + 2, end), variables, report);
            i = end;
        } else {
            const name = NAME.exec(rest)?.[0];
            if (name) {
                result += replaceBraced(name, variables, report);
                i += name.length;
            } else {
                // A "$" alone is kept as it is
                result += "$";
            }
        }
    }
    return result;
}

/**
 * Copy of a parsed compose file with the variables replaced in every value (not in the keys, like docker compose)
 */
export function interpolateConfig<T>(config : T, variables : Variables) : { config : T, problems : InterpolationProblem[] } {
    const problems : InterpolationProblem[] = [];

    const walk = (value : unknown, path : string[]) : unknown => {
        if (typeof value === "string") {
            return interpolate(value, variables, (type, name, message) => {
                problems.push({
                    type,
                    name,
                    message,
                    path,
                });
            });
        }
        if (Array.isArray(value)) {
            return value.map((item, index) => walk(item, [ ...path, String(index) ]));
        }
        if (value && Object.getPrototypeOf(value) === Object.prototype) {
            return Object.fromEntries(Object.entries(value).map(([ key, item ]) => [ key, walk(item, [ ...path, key ]) ]));
        }
        return value;
    };

    return {
        config: walk(config, []) as T,
        problems,
    };
}

/**
 * Variables of the .env files, as docker compose reads them: a file overrides the previous ones, and a value can use
 * the variables defined before it (not between single quotes)
 * @param files Contents of the files, e.g. the Global .env and then the .env of the stack
 */
export function readVariables(...files : string[]) : Variables {
    const variables : Variables = {};
    for (const file of files) {
        for (const [ name, value ] of Object.entries(parseDotenv(file))) {
            const literal = new RegExp(`^\\s*(?:export\\s+)?${name.replace(/[.-]/g, "\\$&")}\\s*[=:]\\s*'`, "m").test(file);
            variables[name] = literal ? value : value.replace(/\\\$|\$(\$|\{[^}]*\}|[A-Za-z_][A-Za-z0-9_]*)/g, (match) => match === "\\$" ? "$" : interpolate(match, variables));
        }
    }
    return variables;
}
