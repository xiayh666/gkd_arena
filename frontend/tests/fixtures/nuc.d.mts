import type {AccessProfile} from '@/vehicle/enrollment/profile';

export function temporaryNuc(host:string):{
  request():string;
  invitation(constraints:string):string;
  help(payload:Uint8Array):string;
  checkShell(script:string):string;
  csr(extension:string,curve?:string):string;
  validate(profile:AccessProfile,fingerprint:string):string;
  close():void;
};
