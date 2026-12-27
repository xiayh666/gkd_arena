import * as S from 'effect/Schema';
import {contract} from '../core/contract';

export const accessLabels = {
  pending: '待授权',
  view: '浏览资源',
  download: '下载资源',
  workspace: '使用工作空间',
} as const;
export type Access = keyof typeof accessLabels;
export const accessDetails: Record<Access, string> = {
  pending: '可以登录及修改密码，等待管理员授权。',
  view: '浏览资源包、缩略图和文件信息。',
  download: '包含浏览权限，可下载文件、整包 ZIP 和本机模型。',
  workspace: '包含下载权限，可编辑共享项目、机器人与设备，启动和控制仿真。',
};

const positive = S.Int.check(S.isGreaterThan(0));
export const member = S.Struct({
  id: positive, username: S.NonEmptyString, owner: S.Boolean, disabled: S.Boolean,
  access: S.Literals(['pending', 'view', 'download', 'workspace']),
  created: S.Int, lastLogin: S.Int, revision: positive,
});
export type Member = typeof member.Type;

const sessionFields = S.Struct({
  user: S.NullOr(member), pending: S.optional(S.Int.check(S.isGreaterThanOrEqualTo(0))),
  peer: S.optional(S.Struct({
    stun: S.String, previews: S.String, index: S.optional(S.String), fallback: S.optional(S.Literal('wss')),
    hostFirst: S.optional(S.Literal('v1')),
  })),
});
const session = sessionFields.check(S.makeFilter<typeof sessionFields.Type>(
  value => value.user?.disabled ? '账号已停用' : undefined,
));
export type Session = typeof session.Type;
export const isSession = S.is(session);
export const sessionResponse = contract(session, '登录状态响应无效');

export const canDownload = (user: Member) => user.access === 'download' || user.access === 'workspace';
export const accountLabel = (user: Member) =>
  user.owner ? '管理员' : user.disabled ? '已停用' : accessLabels[user.access];
export const validName = /^[a-zA-Z0-9\p{Script=Han}][a-zA-Z0-9\p{Script=Han}_.-]{1,31}$/u;
export const passwordHint = '8 至 128 个字符，需含英文字母和数字，不能有空格';
export function passwordIssue(value: string) {
  const count = Array.from(value).length;
  if (count < 8 || count > 128) return '密码长度需为 8 至 128 个字符';
  if (/[\p{White_Space}\uFEFF]/u.test(value)) return '密码不能包含空格或其他空白字符';
  if (!/[a-z]/i.test(value) || !/[0-9]/.test(value)) return '密码需同时包含英文字母和数字';
  return '';
}
