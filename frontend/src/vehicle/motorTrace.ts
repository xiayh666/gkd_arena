import {damiaoModes,type DamiaoMode} from '../devices/damiao';
import {Trace,frameKey,type Frame,type Reading} from './can';
import {byte,motorFrame,type Binding} from './feedback';

type Sample=Pick<Reading,'frame'|'seen'|'key'>;
export type Observation={
  feedback?:Sample;
  command?:Sample&{mode:DamiaoMode};
  modeReply?:Sample&{mode:DamiaoMode};
  reply?:Frame;
};

// The trace retains the wire bytes and the latest frame per address. A
// motor has separate clocks for its feedback, commands and register replies.
export class MotorTrace extends Trace {
  private readonly motors=new Map<Binding,Observation>();
  private readonly requests=new Map<Binding,Frame>();
  constructor(private readonly mapping:Binding[],capacity?:number){super(capacity);}

  override add(frame:Frame,now:number){
    super.add(frame,now);
    const match=motorFrame(frame,this.mapping);
    if(!match)return;
    const {link}=match;
    if(match.kind==='request'){
      this.requests.set(link,frame);
      return;
    }
    const sample={frame,seen:now,key:frameKey(frame)};
    const previous=this.motors.get(link);
    if(match.kind==='feedback'){
      this.motors.set(link,{...previous,feedback:sample});
    }else if(match.kind==='command'){
      this.motors.set(link,{...previous,command:{...sample,mode:match.mode}});
    }else{
      const request=this.requests.get(link);
      // Pair at most one reply to the most recent request on this motor.
      // The short correlation window is a monitor heuristic, not a bus timeout.
      if(!request||frame.us<request.us||frame.us-request.us>100_000||
        frame.data.slice(0,8)!==request.data.slice(0,8)||
        (byte(frame,2)===0x55&&frame.data!==request.data))return;
      this.requests.delete(link);
      const modeRegister=byte(frame,3)===0x0a;
      const mode=modeRegister&&frame.data.endsWith('000000')?damiaoModes[byte(frame,4)-1]:undefined;
      const modeReply=mode?{...sample,mode}:modeRegister?undefined:previous?.modeReply;
      this.motors.set(link,{...previous,reply:frame,modeReply});
    }
  }

  override snapshot(now:number){
    return {...super.snapshot(now),motors:new Map(this.motors)};
  }
}
