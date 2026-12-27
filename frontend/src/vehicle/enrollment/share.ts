import * as Effect from 'effect/Effect';
import {attempt} from '../../core/tasks';
import {joinLink} from './invitation';
import {copyText,savedAccess} from './workflow';
import type {AccessProfile} from './profile';

export const shareProfile=Effect.fn('Vehicle.shareProfile')(function*(profile:AccessProfile,origin:string){
  const access=yield* savedAccess(profile);
  const link=yield* attempt(()=>joinLink(origin,access));
  yield* copyText(link);
});
