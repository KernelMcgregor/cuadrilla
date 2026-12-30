// Settings > Dictation: the engine that turns what you say into text, and what the chosen one
// needs: nothing for the Mac's own, a key for Deepgram, whisper.cpp and its speech model for
// whisper.cpp (ADR 0034). The choice is saved at once.

import { useEffect, useState, type FormEvent } from "react";

import type { DictationSetup, Engine } from "../../main/dictation";
import { problem } from "../chats/api";
import { Setting } from "../design/AppearanceSettings";
import { Button } from "../design/Button";
import { Segmented } from "../design/Segmented";

const ABOUT: Record<Engine, string> = {
  mac: "On this Mac. No key, no download, and what you say stays here",
  deepgram: "What you say goes to Deepgram, with your key",
  local: "On this computer, in English, with a speech model you download once",
};

const megabytes = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`;

export function DictationSettings() {
  const api = window.openfleet.dictation;
  const [setup, setSetup] = useState<DictationSetup | null>(null);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [download, setDownload] = useState<{ received: number; total: number } | null>(null);

  async function run(action?: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action?.();
      setSetup(await api.setup());
    } catch (failure) {
      setError(problem(failure));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void run();
    return api.onDownload((received, total) => setDownload({ received, total }));
  }, []);

  function saveKey(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      await api.saveKey(key);
      setKey("");
    });
  }

  const getModel = () => run(() => api.downloadModel().finally(() => setDownload(null)));

  const engine = setup?.engine ?? null;
  const engines: (readonly [Engine, string])[] = [
    ["deepgram", "Deepgram"],
    ["local", "whisper.cpp"],
  ];
  if (setup?.mac !== false) engines.unshift(["mac", "This Mac"]);
  return (
    <div>
      <Setting
        title="Speech recognition"
        about={
          engine === "mac" && !setup?.mac
            ? "This computer has none of its own: choose one"
            : ABOUT[engine ?? "mac"]
        }
        error={error}
      >
        <Segmented
          label="Speech recognition"
          options={engines}
          value={engine}
          disabled={setup === null || busy}
          onChange={(next) => void run(() => api.setEngine(next))}
        />
      </Setting>
      {setup !== null && engine === "deepgram" && (
        <Setting
          title="Deepgram API key"
          about={setup.hasKey ? "Kept in the system's keychain" : "Dictation needs one"}
        >
          <form className="limit-form dictation-key" onSubmit={saveKey}>
            <input
              type="password"
              aria-label="Deepgram API key"
              placeholder={setup.hasKey ? "Saved key" : "Paste an API key"}
              autoComplete="off"
              value={key}
              onChange={(event) => setKey(event.target.value)}
            />
            <Button type="submit" disabled={busy || key.trim() === ""}>
              Save
            </Button>
            {setup.hasKey && (
              <Button disabled={busy} onClick={() => void run(() => api.forgetKey())}>
                Forget key
              </Button>
            )}
          </form>
        </Setting>
      )}
      {setup !== null && engine === "local" && (
        <>
          <Setting
            title="whisper.cpp"
            about={setup.local.server === null ? "Install it: brew install whisper-cpp" : "Installed"}
          >
            {setup.local.server === null && (
              <Button disabled={busy} onClick={() => void run()}>
                Check again
              </Button>
            )}
          </Setting>
          <Setting
            title="Speech model"
            about={setup.local.model ? "Downloaded" : `English, ${megabytes(setup.local.modelBytes)}`}
          >
            {download !== null ? (
              <span role="status">
                Downloading: {Math.floor((100 * download.received) / download.total)}%
              </span>
            ) : (
              !setup.local.model && (
                <Button disabled={busy} onClick={() => void getModel()}>
                  Download
                </Button>
              )
            )}
          </Setting>
        </>
      )}
    </div>
  );
}
