// What a command line did, in a word or two: "grep", "git commit", "pnpm test". Agents write long
// ones (`cd <their worktree> && grep -rn … | head`), whose own words are in the command's details.

import { short } from "./words";

/** Programs whose first words say what they do. */
const WITH_VERB = new Set(
  ("git gh glab cargo go npm pnpm yarn bun deno uv pip pip3 poetry docker podman kubectl make just " +
    "brew apt apt-get swift dotnet mix mvn gradle gradlew terraform rails bundle turbo").split(" "),
);
/** They run the command that follows. */
const RUNNERS = new Set(["sudo", "time", "env", "nohup", "command", "exec", "npx", "bunx", "xargs"]);
const RUNNER_VERBS = new Set(
  ("uv run,poetry run,pdm run,pipenv run,hatch run,npm exec,pnpm exec,pnpm dlx,yarn dlx,bundle exec")
    .split(","),
);
const SHELL = /^(?:ba|z|da)?sh$/;
const SCRIPTED = /^(?:python[\d.]*|node|ruby|perl|php|tsx|(?:ba|z|da)?sh)$/;
/** They set up the command they come with, and say little of it. */
const QUIET = new Set(
  "cd pushd popd export set unset source . echo printf true false : sleep wait [ [[ test".split(" "),
);
const LEADS = new Set(["do", "then", "else", "(", "{", "!"]);
const KEYWORDS = new Set("for while until if elif case select done fi esac ) } function".split(" "));
/** Options before a verb that take the word after them. */
const VALUED = new Set(
  "-C -c -F -w -n -p --filter --dir --prefix --workspace --with --project --directory --package".split(" "),
);

/** The commands of a line, each as its words; of a pipeline only the first. Quotes, `$(…)` and
 *  the text of a heredoc hold no command of their own. */
function parts(line: string): string[][] {
  const text = line
    .replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?(?:\n\s*\2(?=\n|$)|$)/g, "$3")
    .replace(/\\\n/g, " ");
  const out: string[][] = [];
  let words: string[] = [];
  let word: string | null = null;
  let piped = false;
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endPart = (pipes: boolean) => {
    endWord();
    if (words.length > 0 && !piped) out.push(words);
    words = [];
    piped = pipes;
  };
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (char === "\\") word = (word ?? "") + (text[++at] ?? "");
    else if (char === "'" || char === '"' || char === "`") {
      let end = at + 1;
      while (end < text.length && text[end] !== char) end += char !== "'" && text[end] === "\\" ? 2 : 1;
      word = (word ?? "") + text.slice(at + 1, end);
      at = end;
    } else if (char === "$" && text[at + 1] === "(") {
      let depth = 0;
      let end = at + 1;
      for (; end < text.length; end++) {
        if (text[end] === "(") depth++;
        else if (text[end] === ")" && --depth === 0) break;
      }
      word = (word ?? "") + text.slice(at, end + 1);
      at = end;
    } else if (char === "#" && word === null) {
      while (at + 1 < text.length && text[at + 1] !== "\n") at++;
    } else if (char === "\n" || char === ";") endPart(false);
    else if (char === "|") {
      const either = text[at + 1] === "|";
      if (either || text[at + 1] === "&") at++;
      endPart(!either);
    } else if (char === "&" && text[at + 1] === "&") {
      at++;
      endPart(false);
    } else if (char === "&" && text[at - 1] !== ">" && text[at + 1] !== ">") endPart(false);
    else if (/\s/.test(char)) endWord();
    else if (char === ")" || (char === "(" && word === null)) {
      endWord();
      words.push(char);
    } else word = (word ?? "") + char;
  }
  endPart(false);
  return out;
}

const nameOf = (program: string) => program.split("/").at(-1) || program;

/** The words from the first that is no option; `valued` options take the next word along. */
function afterOptions(words: readonly string[]): string[] {
  let at = 0;
  while (at < words.length && words[at].startsWith("-")) at += VALUED.has(words[at]) ? 2 : 1;
  return words.slice(at);
}

/** What one command did; more than one when it is a shell's `-c`. None for what says nothing. */
function named(given: readonly string[]): { name: string; quiet: boolean }[] {
  let words = [...given];
  while (words.length > 0 && (LEADS.has(words[0]) || /^\w+=/.test(words[0]))) words.shift();
  // An option at the start of a line goes on from the line before.
  if (words.length === 0 || KEYWORDS.has(words[0]) || words[0].startsWith("-")) return [];
  const program = nameOf(words[0]);
  const rest = words.slice(1);
  if (program === "timeout") return named(afterOptions(rest).slice(1));
  if (RUNNERS.has(program)) {
    const run = named(afterOptions(rest));
    return run.length > 0 ? run : [{ name: program, quiet: false }];
  }
  if (SHELL.test(program) && /^-\w*c$/.test(rest[0] ?? "")) return all(rest[1] ?? "");
  if (/^python/.test(program) && rest[0] === "-m") return named(rest.slice(1));
  const args = afterOptions(rest);
  if (RUNNER_VERBS.has(`${program} ${args[0]}`)) {
    const run = named(afterOptions(args.slice(1)));
    if (run.length > 0) return run;
  }
  if (WITH_VERB.has(program)) {
    const end = args.findIndex((word) => !/^[A-Za-z][\w:-]*$/.test(word));
    words = args.slice(0, Math.min(2, end < 0 ? args.length : end));
    return [{ name: [program, ...words].join(" "), quiet: false }];
  }
  if (SCRIPTED.test(program) && /\.\w+$/.test(args[0] ?? "") && !/\s/.test(args[0])) {
    return [{ name: `${program} ${nameOf(args[0])}`, quiet: false }];
  }
  return [{ name: program, quiet: QUIET.has(program) }];
}

const all = (line: string) => parts(line).flatMap(named);

/** What a command line did, in order, each once; its first words when it can't be told. */
export function commandNames(line: string): string[] {
  const found = all(line);
  const telling = found.filter(({ quiet }) => !quiet);
  const names = (telling.length > 0 ? telling : found.slice(0, 1)).map(({ name }) => short(name, 30));
  return names.length > 0 ? [...new Set(names)] : [short(line, 30)].filter(Boolean);
}
