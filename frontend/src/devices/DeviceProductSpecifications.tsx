import {Typography} from '@mui/material';
import PropertySection from '../ui/PropertySection';
import {PropertyRow,PropertyRows} from '../ui/PropertyRows';
import type {DeviceProduct} from './device-products';

export default function DeviceProductSpecifications({product}:{product:DeviceProduct}){
 return <>{product.specifications?.map(group=><PropertySection key={group.title} title={group.title}>
  <PropertyRows>{group.rows.map(row=><PropertyRow key={row.label} label={row.label}>
   <Typography variant="body2" sx={{fontSize:13,py:.5,lineHeight:1.6,overflowWrap:'anywhere'}}>{row.value}</Typography>
  </PropertyRow>)}</PropertyRows>
 </PropertySection>)}</>;
}
