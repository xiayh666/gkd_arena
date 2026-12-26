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
unset SSH_DEPLOY_KEY GH_TOKEN
printf 'arena-delivery %s\n' "$SSH_HOST_KEY" > "$tmp/hosts"
ssh -F /dev/null -T -i "$tmp/key" -o BatchMode=yes -o IdentitiesOnly=yes \
  -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$tmp/hosts" \
  -o GlobalKnownHostsFile=/dev/null -o HostKeyAlias=arena-delivery \
  -o ConnectTimeout=25 -o ServerAliveInterval=20 -o ServerAliveCountMax=6 \
  -o "ProxyCommand=node deploy/site/proxy.mjs wss://$SITE_HOST/.well-known/arena-delivery" \
  "$DEPLOY_USER@$SITE_HOST" publish "$GITHUB_RUN_ID" "$ARTIFACT_ID" "$GITHUB_SHA" < "$archive"
curl -fsS --max-time 25 --retry 3 "https://$SITE_HOST/?revision=$GITHUB_SHA" \
  | grep -F "name=\"arena-revision\" content=\"$GITHUB_SHA\"" >/dev/null
echo "Verified live revision $GITHUB_SHA"
