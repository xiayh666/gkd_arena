import {equals} from 'effect/Equal';
import type {SceneDraft} from '../api';

export type DraftChange = SceneDraft | null | ((previous: SceneDraft | null) => SceneDraft | null);
export interface History {
  readonly present: SceneDraft | null;
  readonly past: SceneDraft[];
  readonly future: SceneDraft[];
}
export type HistoryAction = {type:'edit'; value: DraftChange} | {type:'undo'} | {type:'redo'};
export const historyOf = (present: SceneDraft | null): History => ({present, past:[], future:[]});

export function revise(state: History, action: HistoryAction): History {
  if (action.type === 'undo') return !state.past.length ? state : {
    present: state.past.at(-1)!, past:state.past.slice(0, -1),
    future: state.present ? [state.present, ...state.future] : state.future,
  };
  if (action.type === 'redo') return !state.future.length ? state : {
    present: state.future[0], past: state.present ? [...state.past, state.present] : state.past,
    future: state.future.slice(1),
  };
  const present = typeof action.value === 'function' ? action.value(state.present) : action.value;
  if (equals(present, state.present)) return state;
  return {present, past: state.present ? [...state.past.slice(-49), state.present] : [], future:[]};
}
