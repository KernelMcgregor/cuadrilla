// What the chat's lead runs on, in the composer: its program and model, over a panel with the
// chat's automation profile and the program's models. A choice counts from the next turn on; a
// change of the profile, from the next step.

import { useState } from "react";

import { ChatConflicts } from "../automation/ChatConflicts";
import { profileChoice, useProfile } from "../automation/automation";
import { problem } from "../chats/api";
import { ChatSettings } from "../chats/ChatSettings";
import { modelName, programLabel, runsOn } from "../chats/models";
import type { AgentView, LiveState } from "../tasks/state";

export function LeadModel({
  agent,
  state,
  starts,
}: {
  agent: AgentView;
  state: LiveState | null;
  /** useLiveState's. */
  starts: number;
}) {
  const [error, setError] = useState<string | null>(null);
  const project = useProfile({ project: agent.project }, starts);
  const chat = useProfile({ project: agent.project, chat: agent.id }, starts);
  const provider = state?.providers.find((each) => each.name === agent.provider);
  const models = provider?.models ?? [];
  const words = runsOn(state, agent);
  const profile =
    project.profile !== null && chat.profile !== null
      ? profileChoice(project.profile, chat.profile.preset, (preset) => void chat.change({ preset }))
      : null;
  if (models.length === 0 && profile === null) return <span className="when">{words}</span>;

  async function pick(model: string) {
    setError(null);
    try {
      const path = `/api/agents/${encodeURIComponent(agent.id)}/model`;
      await window.openfleet.agentd.call("POST", path, { model });
    } catch (failure) {
      setError(problem(failure));
    }
  }

  // A profile that could not be read has no row, and says nothing here.
  const failed = error ?? (profile === null ? null : chat.error);
  return (
    <>
      {failed !== null && (
        <p className="error" role="alert">
          {failed}
        </p>
      )}
      <ChatSettings
        above
        summary={words}
        profile={profile}
        conflicts={<ChatConflicts chat={chat.profile} project={project} />}
        model={
          models.length === 0
            ? null
            : {
                label: "Model",
                value: agent.model === null ? "Default" : modelName(provider, agent.model),
                note: programLabel(provider, agent.provider),
                groups: [
                  {
                    title: "Models",
                    options: models.map((each) => ({
                      key: each.value,
                      text: each.label,
                      chosen: each.value === agent.model,
                      pick: () => void pick(each.value),
                    })),
                  },
                ],
              }
        }
      />
    </>
  );
}
