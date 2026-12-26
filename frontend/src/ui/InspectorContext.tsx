import {createContext,useContext} from 'react';
import {TextField,type TextFieldProps} from '@mui/material';
import InspectorField from './InspectorField';
export const InspectorContext=createContext(false);
export function PropertyTextField(props:TextFieldProps){
 const compact=useContext(InspectorContext);
 return compact&&typeof props.label==='string'?<InspectorField {...props} label={props.label}/>:<TextField {...props}/>;
}
