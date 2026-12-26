#!/usr/bin/env bash
# Runs only in the GitHub production environment. Never enable xtrace.
set -euo pipefail
umask 077
[[ "$GITHUB_REPOSITORY" = xiayh666/gkd_arena && "$GITHUB_REF" = refs/heads/main ]]
[[ "$GITHUB_EVENT_NAME" = push || "$GITHUB_EVENT_NAME" = workflow_dispatch ]]
[[ "$GITHUB_SHA" =~ ^[a-f0-9]{40}$ && "$ARTIFACT_ID" =~ ^[0-9]+$ && "$GITHUB_RUN_ID" =~ ^[0-9]+$ ]]
[[ "$SITE_HOST" =~ ^[a-z0-9.-]+$ && "$DEPLOY_USER" =~ ^[a-z_][a-z0-9_-]*$ ]]
[[ "$SSH_HOST_KEY" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+$ ]]
archive="arena-site-$GITHUB_SHA.tar.gz"
test -s "$archive"
[[ "$(sha256sum "$archive" | cut -d' ' -f1)" == "$SITE_DIGEST" ]]
# An old run may have finished building after another push.
if [[ "$(gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main" --jq '.object.sha')" != "$GITHUB_SHA" ]]; then
  echo "This commit has been superseded. Refusing to deploy it." >&2
  exit 1
fi
tmp=$(mktemp -d "$RUNNER_TEMP/arena-ssh.XXXXXXXX")
trap 'rm -f -- "$tmp/key" "$tmp/hosts"; rmdir -- "$tmp"' EXIT
printf '%s\n' "$SSH_DEPLOY_KEY" > "$tmp/key"
unset SSH_DEPLOY_KEY
printf 'arena-delivery %s\n' "$SSH_HOST_KEY" > "$tmp/hosts"
delivery() {
  env -u GH_TOKEN ssh -F /dev/null -T -i "$tmp/key" -o BatchMode=yes -o IdentitiesOnly=yes \
    -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$tmp/hosts" \
    -o GlobalKnownHostsFile=/dev/null -o HostKeyAlias=arena-delivery \
    -o ConnectTimeout=25 -o ServerAliveInterval=20 -o ServerAliveCountMax=6 \
    -o "ProxyCommand=node deploy/site/proxy.mjs wss://$SITE_HOST/.well-known/arena-delivery" \
    "$DEPLOY_USER@$SITE_HOST" "$@"
}
program_hash() { tar -xOf "$archive" "$1" | sha256sum | cut -d' ' -f1; }
accounts=$(program_hash arena-accounts)
runtime=$(program_hash arena-runtime)
kind=$(delivery matches "$accounts" "$runtime" </dev/null)
case "$kind" in
  web)
    archive="arena-web-$GITHUB_SHA.tar.gz"
    [[ "$WEB_ARTIFACT_ID" =~ ^[0-9]+$ && "$(sha256sum "$archive" | cut -d' ' -f1)" == "$WEB_DIGEST" ]]
    ARTIFACT_ID=$WEB_ARTIFACT_ID
    ;;
  site) ;;
  *) echo "Could not confirm installed programs" >&2; exit 1 ;;
esac
echo "Delivering $kind archive ($(stat -c %s "$archive") bytes)"
args=("$GITHUB_RUN_ID" "$ARTIFACT_ID" "$GITHUB_SHA" "$kind")
if node deploy/site/artifact.mjs "$ARTIFACT_ID" | delivery fetch "${args[@]}"; then
  echo "Origin fetched the artifact directly"
else
  result=${PIPESTATUS[1]}
  # Refusals, SSH errors and activation failures must never replay a release.
  if [[ $result -ne 75 ]]; then exit 1; fi
  echo "Direct download unavailable, sending the verified archive over SSH"
  delivery publish "${args[@]}" < "$archive"
fi
unset GH_TOKEN
curl -fsS --max-time 25 --retry 3 "https://$SITE_HOST/?revision=$GITHUB_SHA" \
  | grep -F "name=\"arena-revision\" content=\"$GITHUB_SHA\"" >/dev/null
echo "Verified live revision $GITHUB_SHA"
