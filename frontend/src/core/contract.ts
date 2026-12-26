import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

export const list = <S extends Schema.Constraint>(item: S) => Schema.mutable(Schema.Array(item));

export class InvalidResponse extends Data.TaggedError('InvalidResponse')<{
  readonly message: string;
}> {}

// A wire check must neither drop extension fields on a read/edit/write cycle
// nor put the original payload into errors that may be shown or logged.
export function contract<A>(schema: Schema.Schema<A>, message: string) {
  const accepts = Schema.is(schema);
  return (value: unknown): Effect.Effect<A, InvalidResponse> => accepts(value)
    ? Effect.succeed(value)
    : Effect.fail(new InvalidResponse({message}));
}
