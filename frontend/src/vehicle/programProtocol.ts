import * as Option from 'effect/Option';
import * as S from 'effect/Schema';

const id = S.String.check(S.isPattern(/^[a-z][a-z0-9-]{1,63}$/));
const version = S.String.check(S.isPattern(/^(?:0|[1-9][0-9]{0,5})(?:\.(?:0|[1-9][0-9]{0,5})){2}$/));
const bytes = S.Int.check(S.isBetween({minimum:1,maximum:320*1024*1024}));
const fields = {
  id, version, arch:S.Literals(['amd64','arm64','any']), size:bytes,
  sha256:S.String.check(S.isPattern(/^[0-9a-f]{64}$/)),
  signer:S.String.check(S.isPattern(/^[0-9a-f]{32}$/)),
  signature:S.String.check(S.isPattern(/^[0-9a-f]{128}$/)),
};
const release = S.Struct(fields);
const installed = S.Struct({...fields, active:S.Boolean, previous:S.Boolean,
  installedAt:S.String.check(S.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/))});
const message = S.Union([
  S.Struct({type:S.Literal('program.list')}),
  S.Struct({type:S.Literal('program.install'),release}),
  S.Struct({type:S.Literals(['program.commit','program.activate','program.rollback']),id,version}),
]);
const envelope = {type:S.Literal('program')};
const detail = S.optionalKey(S.String.check(S.isMaxLength(256), S.isPattern(/^[^\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]*$/)));
const reply = S.Union([
  S.Struct({...envelope,state:S.Literal('listed'),items:S.Array(installed).check(S.isMaxLength(256))}),
  S.Struct({...envelope,state:S.Literal('receiving'),bytes:S.optionalKey(S.Literal(0))}),
  S.Struct({...envelope,state:S.Literal('progress'),bytes}),
  S.Struct({...envelope,state:S.Literals(['installed','activated','rolled_back','busy','disabled','invalid',
    'storage','untrusted','rejected','mismatch']),message:detail}),
]);
export type ProgramRelease = typeof release.Type;
export type InstalledProgram = typeof installed.Type;
export type ProgramMessage = typeof message.Type;
export type ProgramEvent = typeof reply.Type;
const strict = {onExcessProperty:'error'} as const;
const request = S.decodeUnknownOption(message, strict);
export const readRelease = S.decodeUnknownOption(release, strict);
const response = S.decodeUnknownOption(reply, strict);
const index = S.decodeUnknownOption(S.Struct({schema:S.Literal(1), releases:S.Array(release).check(S.isMaxLength(256))}),strict);

// A printable instruction for an administrator physically at the NUC. Keep
// this out of AgentMessage, SSH terminals, shortcuts and transfer requests.
export function preparationCommand(item:InstalledProgram, recipient:string, login:string) {
  if (!item.active || !S.is(installed)(item) || recipient === login || recipient === 'root' ||
      !/^[a-zA-Z_][a-zA-Z0-9_.-]{0,62}$/.test(recipient)) return;
  return 'sudo /usr/local/bin/arena-agent --prepare-program '+item.id+'@'+item.version+' --for-user '+recipient;
}

export function validProgramMessage(input:unknown):input is ProgramMessage {
  return Option.isSome(request(input));
}
export function decodeProgramEvent(input:unknown):ProgramEvent|undefined {
  const event = Option.getOrUndefined(response(input));
  if (event?.state !== 'listed') return event;
  const versions = new Set<string>(), current = new Set<string>(), previous = new Set<string>();
  for (const item of event.items) {
    const key = item.id + '@' + item.version;
    if (versions.has(key) || !Number.isFinite(Date.parse(item.installedAt)) ||
        item.active && (item.previous || current.has(item.id)) || item.previous && previous.has(item.id)) return;
    versions.add(key);
    if (item.active) current.add(item.id);
    if (item.previous) previous.add(item.id);
  }
  for (const id of previous) if (!current.has(id)) return;
  return event;
}
export function programCatalog(input:unknown) {
  const catalog = Option.getOrUndefined(index(input));
  if (!catalog) return;
  const {releases} = catalog;
  const names = new Set(releases.map(item => [item.id,item.arch,item.version].join('@')));
  if (names.size === releases.length) return releases;
}
