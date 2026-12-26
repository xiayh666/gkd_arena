import type {DeviceModel} from '../api';
import damiaoProducts from './damiao-products.json';
export interface DeviceProduct {distributor?:string;key:string;name:string;manufacturer:string;models:string[];model:string;photo:string;source:string;cad:string;manual?:string;manualVersion?:string;repository?:string;checkedAt?:string;specifications?:{title:string;rows:{label:string;value:string}[]}[];documents?:{label:string;url:string}[];notes?:string[]}
const root='/assets/devices/';
export const deviceProducts:DeviceProduct[]=[
 ...damiaoProducts,
 {key:'lkm-mf9025',name:'MF9025-V2',manufacturer:'瓴控科技 · LKMTECH',models:['M9025','MF9025','MF9025-V2'],model:root+'lkm-mf9025.glb',photo:root+'lkm-mf9025.jpg',source:'https://aifitlab.com/products/lkmtech-mf9025-v2-motor',cad:'https://cdn.shopify.com/s/files/1/0673/6848/5000/files/MF9025v2.STEP?v=1760542515',distributor:'AIFITLAB'},
 {key:'dji-m3508',name:'M3508 P19',manufacturer:'DJI RoboMaster',models:['DJI_M3508'],model:root+'dji-m3508.glb?appearance=2',photo:root+'dji-m3508.jpg',source:'https://www.robomaster.com/zh-CN/products/components/general/M3508',cad:'https://rm-static.djicdn.com/tem/17348/RoboMaster%20M3508直流无刷减速电.stp'},
 {key:'dji-m2006',name:'M2006 P36',manufacturer:'DJI RoboMaster',models:['DJI_M2006'],model:root+'dji-m2006.glb?appearance=2',photo:root+'dji-m2006.jpg',source:'https://www.robomaster.com/zh-CN/products/components/general/M2006',cad:'https://rm-static.djicdn.com/tem/17348/RoboMaster%20M2006%20P36.STEP'},
 {key:'dji-gm6020',name:'GM6020',manufacturer:'DJI RoboMaster',models:['DJI_GM6020'],model:root+'dji-gm6020.glb?appearance=2',photo:root+'dji-gm6020.png',source:'https://www.robomaster.com/zh-CN/products/components/general/gm6020',cad:'https://rm-static.djicdn.com/tem/17348/RoboMaster%20GM6020%20Brushless%20DC%20Motor.step.zip'},
 {key:'dm-j6006',name:'DM-J6006-2EC',manufacturer:'达妙科技',models:['J6006'],model:root+'dm-j6006.glb?appearance=2',photo:root+'dm-j6006.png',source:'https://www.mdmbot.com/index.php?c=show&id=102',cad:'https://github.com/dmBots/DM-J6006-2EC/tree/master/models/3d'},
];
export function productFor(model:DeviceModel){return model.product_key?deviceProducts.find(p=>p.key===model.product_key):deviceProducts.find(p=>p.models.includes(model.name));}
export const deviceSurface=(name:string)=>'device:'+name;
