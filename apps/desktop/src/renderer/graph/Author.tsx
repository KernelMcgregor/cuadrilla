// Who made a commit, with its square; or why that is not known (whose.ts).

import { Avatar } from "../design/Avatar";
import type { Maker, Unsettled } from "./whose";

const WHY = {
  unknown: "The chat’s record doesn’t say who made this commit",
  unread: "The service couldn’t be asked who made this commit",
};

export function Author({ maker }: { maker: Maker | Unsettled | undefined }) {
  if (maker === undefined) return <span className="author" />;
  if (typeof maker === "string") {
    return (
      <span className="author" title={WHY[maker]}>
        Not known
      </span>
    );
  }
  return (
    <span className="author" title={maker.name}>
      <Avatar name={maker.name} look={maker.look} />
      <span className="name">{maker.name}</span>
    </span>
  );
}
