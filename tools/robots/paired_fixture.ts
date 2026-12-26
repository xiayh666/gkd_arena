import {headGoal} from '../../frontend/src/teaching/heavy-head';
// Generate a physical fixture from the browser planner without a hardware session.
import {fk,solvePose} from '../../frontend/src/teaching/arm-se3';
import {grasp,pairedPlan,pairAt,pairedFrame} from '../../frontend/src/teaching/paired-arm';
const left=[0,.6,.9,.1];
const mate=fk(left);
mate.p.z+=.003;
const right=solvePose(left,mate,1).q;
const start=[left,right],goal=fk(left);
goal.p.z+=.035;
const approach=process.argv.includes('--approach');
const path=pairedPlan(start,0,approach?headGoal(0,true):goal,grasp(start));
const frames=Array.from({length:Math.ceil(path.duration/.02)+1},(_,i)=>pairAt(path,i*.02));
const pads=frames.map(pair=>{const pad=[0,0,0,0,0,2,2,0,0,3,0,0,0];pairedFrame(pair,pad);return pad;});
console.log(JSON.stringify({approach,frames,pads,pitch:left[2]-left[1]-left[3]}));
