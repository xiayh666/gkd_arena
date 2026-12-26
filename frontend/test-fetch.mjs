import {transferableAbortController} from 'node:util';

// React Router creates a Request on navigation. jsdom uses Node's Request,
// which needs signals from the same implementation as its fetch runtime.
const controller=transferableAbortController();
if (!(controller.signal instanceof AbortSignal)) {
  globalThis.AbortController=controller.constructor;
  globalThis.AbortSignal=controller.signal.constructor;
}
