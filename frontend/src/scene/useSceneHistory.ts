import {equals} from 'effect/Equal';
import {useReducer, type SetStateAction} from 'react';
import type {SceneDraft} from '../api';
type State={present:SceneDraft|null;past:SceneDraft[];future:SceneDraft[]};
type Action={type:'edit'|'replace';value:SetStateAction<SceneDraft|null>}|{type:'undo'}|{type:'redo'};
function reducer(state:State,action:Action):State {
 if(action.type==='undo')return !state.past.length?state:{present:state.past.at(-1)!,past:state.past.slice(0,-1),future:state.present?[state.present,...state.future]:state.future};
 if(action.type==='redo')return !state.future.length?state:{present:state.future[0],past:state.present?[...state.past,state.present]:state.past,future:state.future.slice(1)};
 const present=typeof action.value==='function'?action.value(state.present):action.value;
 if(action.type==='replace')return {present,past:[],future:[]};
 if(equals(present, state.present))return state;
 return {present,past:state.present?[...state.past.slice(-49),state.present]:[],future:[]};
}
export function useSceneHistory(initial: SceneDraft | null = null){
 const [state,dispatch]=useReducer(reducer,{present:initial,past:[],future:[]});
 return {draft:state.present,setDraft:(value:SetStateAction<SceneDraft|null>)=>dispatch({type:'edit',value}),replaceDraft:(value:SetStateAction<SceneDraft|null>)=>dispatch({type:'replace',value}),undo:()=>dispatch({type:'undo'}),redo:()=>dispatch({type:'redo'}),canUndo:!!state.past.length,canRedo:!!state.future.length};
}
