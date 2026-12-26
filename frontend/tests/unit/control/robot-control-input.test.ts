import {expect,test} from 'vitest';
import {controlValues} from '@/control/robot-control-input';
// 满量程、三档和临时档位统一作用于移动/转向，俯仰绝对目标保持完整范围。
test('uses full range by default and applies consistent precision without shrinking pitch',()=>{
 expect(controlValues(['w','ArrowRight','ArrowUp']).slice(0,4)).toEqual([660,660,660,0]);
 expect(controlValues(['w','ArrowRight','ArrowUp'],.5).slice(0,4)).toEqual([330,660,330,0]);
 expect(controlValues(['w','ArrowRight','slow','fast']).slice(0,4)).toEqual([132,0,132,0]);
 expect(controlValues(['w','fast'],.2)[2]).toBe(660);
});
// 斜向不超出摇杆圆周量程，相反方向抵消，归中覆盖所有动作。
test('normalizes diagonal travel and resolves opposing inputs and neutral hold',()=>{
 const diagonal=controlValues(['w','d']);expect(Math.hypot(diagonal[2],diagonal[3])).toBeLessThanOrEqual(661);
 expect(controlValues(['w','s','a','d','ArrowUp','ArrowDown']).slice(0,4)).toEqual([0,0,0,0]);
 expect(controlValues(['w','ArrowUp','brake']).slice(0,4)).toEqual([0,0,0,0]);
});
