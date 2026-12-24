#!/usr/bin/env bash
# The screenshot check's comment on a pull request (docs/design/README.md), from the `shots`
# artifact of ci.yml's Screenshots job, unpacked in $SHOTS: each changed screen's design and build
# side by side, light and dark, with how much of it differs.
#
# A comment's images need a URL, so they are pushed to the `shots` branch, under pr-<number>/,
# which holds only the latest commit's; the comment links them by that branch's commit, so an
# older comment's images never change under it. The one comment is edited on each push.
#
# The artifact comes from a pull request's code, a fork's too, so nothing in it says where the
# comment goes: the pull request is the run's own (HEAD_SHA, HEAD_REPO, HEAD_BRANCH and PR_NUMBER
# from the workflow_run event; for a fork's run, whose event lists none, the open pull request
# of its head branch at that commit), and the artifact must be of that commit. Only PNGs with a
# screen's name are copied, and only numbers and those names are read from its report.
#
# Needs GH_TOKEN (contents: write, pull-requests: write), REPO (owner/name) and the run's HEAD_*
# and PR_NUMBER (may be empty). DRY_RUN=1 prints the comment and pushes nothing.
set -euo pipefail

SHOTS=${SHOTS:-shots}
MARK="<!-- shots-comment -->"

sha=$(tr -dc '0-9a-f' < "$SHOTS/sha.txt")
if [ "$sha" != "$HEAD_SHA" ]; then
  echo "the artifact is of ${sha:-no commit}, the run of $HEAD_SHA"
  exit 1
fi
pr=$(printf '%s' "${PR_NUMBER:-}" | tr -dc '0-9')
if [ -z "$pr" ] && [ "${DRY_RUN:-}" != 1 ]; then
  pr=$(gh api "repos/$REPO/pulls?state=open&head=${HEAD_REPO%%/*}:$HEAD_BRANCH" \
    --jq ".[] | select(.head.sha == \"$HEAD_SHA\") | .number" | head -1)
fi
if [ -z "$pr" ]; then
  echo "no open pull request at $HEAD_SHA"
  exit 0
fi

# The screens shot: names as docs/design/ has them, nothing else.
names=$(jq -r '.[].name' "$SHOTS/report.json" 2>/dev/null | grep -E '^[0-9]{2}-[a-z0-9-]+$' | sort -u || true)

# A text from the artifact, as one plain line: no markdown, no mention, no line of its own.
plain() {
  tr '\n\r\t' '   ' | tr -d '<>[]()|`@#*_~\\' | cut -c1-300
}

png() {
  [ -f "$1" ] && [ "$(file --brief --mime-type "$1")" = image/png ]
}

body() {
  local base=$1
  echo "$MARK"
  if [ -z "$names" ]; then
    echo "**Screenshots** of ${sha:0:7}: this pull request changes no screen."
    return
  fi
  echo "**Screenshots** of ${sha:0:7}: each screen this pull request can change, the design on the"
  echo "left and the build on the right ([how to read them](https://github.com/$REPO/blob/main/docs/design/README.md#the-screenshot-check))."
  echo "The score is the share of pixels that differ; the review decides what is a difference."
  echo
  for name in $names; do
    local differs missing error side dark
    differs=$(jq -r --arg n "$name" '[.[] | select(.name == $n and .differs != null) | .differs][0] // empty' "$SHOTS/report.json")
    missing=$(jq -r --arg n "$name" '[.[] | select(.name == $n) | .missing // empty][0] // empty' "$SHOTS/report.json")
    error=$(jq -r --arg n "$name" '[.[] | select(.name == $n) | .error // empty][0] // empty' "$SHOTS/report.json")
    echo "### $name"
    if [ -n "$differs" ]; then printf '%s%% of the pixels differ.\n' "$(awk -v d="$differs" 'BEGIN { printf "%.1f", d * 100 }')"; fi
    if [ -n "$missing" ]; then echo "Not built yet: \`$(printf '%s' "$missing" | plain)\`"; fi
    if [ -n "$error" ]; then echo "Could not be reached: \`$(printf '%s' "$error" | plain)\`"; fi
    side="$base/$name.side.png"
    dark="$base/$name.dark.png"
    if png "$SHOTS/$name.side.png"; then echo "![$name, design and build]($side)"; fi
    if png "$SHOTS/$name.dark.png"; then echo "[Dark]($dark)"; fi
    echo
  done
}

if [ "${DRY_RUN:-}" = 1 ]; then
  body "https://raw.githubusercontent.com/$REPO/SHOTS_COMMIT/pr-$pr"
  exit 0
fi

# The images, on the shots branch; none when no screen was shot.
commit=none
if [ -n "$names" ]; then
  work=$(mktemp -d)
  git -C "$work" init -q
  git -C "$work" remote add origin "https://x-access-token:$GH_TOKEN@github.com/$REPO.git"
  if git -C "$work" fetch -q --depth 1 origin shots; then
    git -C "$work" checkout -q -B shots FETCH_HEAD
  else
    git -C "$work" checkout -q --orphan shots
  fi
  rm -rf "${work:?}/pr-$pr"
  mkdir -p "$work/pr-$pr"
  for name in $names; do
    for kind in side dark; do
      if png "$SHOTS/$name.$kind.png"; then cp "$SHOTS/$name.$kind.png" "$work/pr-$pr/"; fi
    done
  done
  git -C "$work" add -A
  git -C "$work" -c user.name="github-actions[bot]" -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
    commit -q -m "Screenshots of #$pr at ${sha:0:7}" || true
  git -C "$work" push -q origin shots
  commit=$(git -C "$work" rev-parse HEAD)
fi

text=$(body "https://raw.githubusercontent.com/$REPO/$commit/pr-$pr")
existing=$(gh api --paginate "repos/$REPO/issues/$pr/comments" --jq ".[] | select(.body | startswith(\"$MARK\")) | .id" | head -1)
if [ -n "$existing" ]; then
  gh api -X PATCH "repos/$REPO/issues/comments/$existing" -f body="$text" > /dev/null
else
  gh api "repos/$REPO/issues/$pr/comments" -f body="$text" > /dev/null
fi
echo "Commented on #$pr."
