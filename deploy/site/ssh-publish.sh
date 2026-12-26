#!/usr/bin/env bash
# Runs only in the GitHub production environment. Never enable xtrace.
set -euo pipefail
umask 077
[[ "$GITHUB_REPOSITORY" = xiayh666/gkd_arena && "$GITHUB_REF" = refs/heads/main ]]
[[ "$GITHUB_EVENT_NAME" = push || "$GITHUB_EVENT_NAME" = workflow_dispatch ]]
[[ "$GITHUB_SHA" =~ ^[a-f0-9]{40}$ && "$ARTIFACT_ID" =~ ^[0-9]+$ && "$GITHUB_RUN_ID" =~ ^[0-9]+$ ]]
[[ "$SITE_HOST" =~ ^[a-z0-9.-]+$ && "$DEPLOY_USER" =~ ^[a-z_][a-z0-9_-]*$ ]]
[[ "$SSH_HOST_KEY" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+$ ]]
[[ "$ACCOUNTS_DIGEST" =~ ^[0-9a-f]{64}$ && "$RUNTIME_DIGEST" =~ ^[0-9a-f]{64}$ ]]
[[ "${DELTA_BASE:-none}" =~ ^([0-9a-f]{64}|none)$ ]]
# An old run may have finished building after another push.
if [[ "$(gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main" --jq '.object.sha')" != "$GITHUB_SHA" ]]; then
  echo "This commit has been superseded. Refusing to deploy it." >&2
  exit 1
fi
tmp=$(mktemp -d "$RUNNER_TEMP/arena-ssh.XXXXXXXX")
trap 'rm -f -- "$tmp/key" "$tmp/hosts" "$tmp/changes"; rmdir -- "$tmp"' EXIT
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
kind=$(delivery matches "$ACCOUNTS_DIGEST" "$RUNTIME_DIGEST" "${DELTA_BASE:-none}" </dev/null)
case "$kind" in
  delta) ARTIFACT_ID=$DELTA_ARTIFACT_ID; checksum=$DELTA_DIGEST ;;
  web) ARTIFACT_ID=$WEB_ARTIFACT_ID; checksum=$WEB_DIGEST ;;
  site) checksum=$SITE_DIGEST ;;
  *) echo "Could not confirm installed programs" >&2; exit 1 ;;
esac
[[ "$ARTIFACT_ID" =~ ^[0-9]+$ && "$checksum" =~ ^[a-f0-9]{64}$ ]]
artifact="repos/$GITHUB_REPOSITORY/actions/artifacts/$ARTIFACT_ID"
size=$(gh api "$artifact" --jq '.size_in_bytes')
[[ "$size" =~ ^[1-9][0-9]{0,7}$ ]] && ((size <= 67108864)) || exit 1
case "$kind" in
  delta) echo "Using changes against the installed revision ($size bytes)" ;;
  web) echo "Reusing both installed services. Web files only ($size bytes)" ;;
  site) echo "No matching base. Origin will fetch a complete build from GitHub ($size bytes)" ;;
esac
args=("$GITHUB_RUN_ID" "$ARTIFACT_ID" "$GITHUB_SHA" "$kind" "$size")
if node deploy/site/artifact.mjs "$ARTIFACT_ID" | delivery fetch "${args[@]}"; then
  echo "Origin fetched the $kind artifact directly from GitHub"
else
  result=${PIPESTATUS[1]}
  # Network failure before verification is the only permissible retry.
  if [[ $result -ne 75 ]]; then exit 1; fi
  if [[ $kind == site ]]; then
    echo "GitHub transfer failed. No full archive will be sent over SSH. The live revision is unchanged." >&2
    exit 1
  fi
  echo "GitHub transfer unavailable. Relaying only the verified $kind changes ($size bytes)."
  gh api "$artifact/zip" > "$tmp/changes" 2>/dev/null
  [[ "$(stat -c %s "$tmp/changes")" == "$size" && "$(sha256sum "$tmp/changes" | cut -d' ' -f1)" == "$checksum" ]]
  delivery publish "${args[@]}" < "$tmp/changes"
fi
unset GH_TOKEN
curl -fsS --max-time 25 --retry 3 "https://$SITE_HOST/?revision=$GITHUB_SHA" \
  | grep -F "name=\"arena-revision\" content=\"$GITHUB_SHA\"" >/dev/null
echo "Verified live revision $GITHUB_SHA"
