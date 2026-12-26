import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Stream from 'effect/Stream';
import {initialSnapshot, WorkbenchAccess, type Workbench} from '@/application/workbench';

// Component tests may exercise a single editor without booting the directory
// or issuing unrelated status requests. Supply only the commands under test.
export function fixtureWorkbench(overrides: Partial<Workbench['Service']> = {}) {
  const bench: Workbench['Service'] = {
    changes:Stream.make(initialSnapshot), snapshot:Effect.succeed(initialSnapshot),
    refresh:Effect.succeed(undefined), invalidate:Effect.void, retry:Effect.void,
    operate:() => Effect.succeed(false),
    ...overrides,
  };
  return Layer.succeed(WorkbenchAccess, {acquire:Effect.succeed(bench)});
}
