import {TextField,type TextFieldProps} from '@mui/material';
import {PropertyRow,PropertyRows} from './PropertyRows';
export default function InspectorField({label,...props}:TextFieldProps & {label:string}){
 const select=props.slotProps?.select;
 return <PropertyRows><PropertyRow label={label}><TextField {...props} size="small" variant="standard" slotProps={{...props.slotProps,htmlInput:{...props.slotProps?.htmlInput,'aria-label':label},...(props.select?{select:typeof select==='function'?select:{...select,inputProps:{...select?.inputProps,'aria-label':label}}}:{})}}/></PropertyRow></PropertyRows>;
}
