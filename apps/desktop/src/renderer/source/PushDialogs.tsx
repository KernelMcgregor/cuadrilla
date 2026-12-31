// What Commit and push asks for its other ways (#781): the remote branch to push to, one there or a
// new one, and the base of the pull request. One field for each repository in the commit.

import { type FormEvent, useEffect, useId, useState } from "react";

import { Button } from "../design/Button";
import { Dialog } from "../design/Dialog";
import { Field } from "../design/Field";
import { Select } from "../design/Select";
import { likelyBase, type Mine, pushTarget } from "./commitTo";

type ByRepo = Record<string, string>;

/** Each repository's remote branches; undefined until they are read. */
function useRemotes(of: readonly Mine[]): Record<string, string[]> | undefined {
  const [read, setRead] = useState<Record<string, string[]>>();
  const names = of.map(({ repo = "" }) => repo).join("\n");
  useEffect(() => {
    let gone = false;
    const each = names.split("\n").map(async (repo) => {
      const found = await window.openfleet.git.remoteBranches(repo === "" ? undefined : repo).catch(() => []);
      return [repo, found] as const;
    });
    void Promise.all(each).then((all) => !gone && setRead(Object.fromEntries(all)));
    return () => {
      gone = true;
    };
  }, [names]);
  return read;
}

export function PushDialog({
  of,
  onClose,
  onPush,
}: {
  of: readonly Mine[];
  onClose(): void;
  onPush(to: ByRepo): void;
}) {
  const id = useId();
  const remotes = useRemotes(of);
  const [to, setTo] = useState<ByRepo>({});
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onPush(to);
  };
  return (
    <Dialog title="Commit and push to another branch" onClose={onClose}>
      <form className="source-discard" onSubmit={submit}>
        {of.map(({ repo = "" }, at) => (
          <div key={repo}>
            <Field label={repo === "" ? "Remote branch" : `Remote branch in ${repo}`}>
              <input
                type="text"
                autoFocus={at === 0}
                list={`${id}-${at}`}
                value={to[repo] ?? ""}
                placeholder="One that is there, or a new name"
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => setTo((now) => ({ ...now, [repo]: event.target.value }))}
              />
            </Field>
            <datalist id={`${id}-${at}`}>
              {(remotes?.[repo] ?? []).map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </div>
        ))}
        <div className="source-discard-actions">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={of.some(({ repo = "" }) => !to[repo]?.trim())}>
            Commit and push
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function PullDialog({
  of,
  onClose,
  onOpen,
}: {
  of: readonly Mine[];
  onClose(): void;
  onOpen(bases: ByRepo): void;
}) {
  const remotes = useRemotes(of);
  const [picked, setPicked] = useState<ByRepo>({});
  const basesOf = ({ repo = "", source }: Mine) => {
    const own = pushTarget(source);
    return (remotes?.[repo] ?? [])
      .filter((name) => name.startsWith("origin/") && name !== own)
      .map((name) => name.slice("origin/".length));
  };
  const baseOf = (each: Mine) => picked[each.repo ?? ""] ?? likelyBase(basesOf(each));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onOpen(Object.fromEntries(of.map((each) => [each.repo ?? "", baseOf(each)])));
  };
  return (
    <Dialog title="Commit, push and open a pull request" onClose={onClose}>
      <form className="source-discard" onSubmit={submit}>
        {of.map((each) => {
          const { repo = "", source } = each;
          const bases = basesOf(each);
          const where = repo === "" ? "" : ` in ${repo}`;
          return remotes !== undefined && bases.length === 0 ? (
            <p key={repo}>There is no other branch on origin{where} to open one into.</p>
          ) : (
            <Field key={repo} label={`${source.branch}${where} into`}>
              <Select
                value={baseOf(each)}
                onChange={(event) => setPicked((now) => ({ ...now, [repo]: event.target.value }))}
              >
                {bases.map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </Select>
            </Field>
          );
        })}
        <p className="placeholder">Its title and description are the commit&rsquo;s message.</p>
        <div className="source-discard-actions">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={of.some((each) => baseOf(each) === "")}>
            Commit, push and open
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
