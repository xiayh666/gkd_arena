import * as Data from 'effect/Data';
import * as S from 'effect/Schema';

// Mirrors resourceReply in arena-accounts. Go omits a zero size on empty
// resources and sends -1 for streams without a declared Content-Length.
const header = S.Struct({
  status: S.Int.check(S.isBetween({minimum:100, maximum:599})),
  gzip: S.optional(S.Boolean),
  size: S.optional(S.Int.check(S.isGreaterThanOrEqualTo(-1))),
});
const trailer = S.Struct({
  done: S.Int.check(S.isGreaterThanOrEqualTo(0)),
  sha256: S.String.check(S.isPattern(/^[0-9a-f]{64}$/)),
});
const answer = S.Struct({type:S.Literal('answer'), sdp:S.NonEmptyString});

export const isHeader = S.is(header);
export const isTrailer = S.is(trailer);
export const isAnswer = S.is(answer);
export class ProtocolError extends Data.TaggedError('ProtocolError')<{
  readonly reason: 'format' | 'size' | 'integrity' | 'compression' | 'negotiation';
  readonly message: string;
}> {}

export function parseControl(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    throw new ProtocolError({reason:'format', message:'传输数据格式无效'});
  }
}

export class ServiceError extends Data.TaggedError('ServiceError')<{
  readonly code: number; readonly message: string;
}> {}

export function responseError(code: number) {
  const message = code === 401 || code === 403 ? '登录已过期或没有所需权限'
    : code === 429 || code === 503 ? '传输服务繁忙，请稍后重试'
    : code === 413 ? '模型超过上传限制'
    : code === 409 || code === 404 ? '资源版本已变化，请刷新列表后重试'
    : '一体机暂时无法提供该资源，请重试';
  return new ServiceError({code, message});
}
