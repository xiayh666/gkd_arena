import {expect,test} from 'vitest';
import {footprint,mppiDefaults,parseTuning,tuningDraft,tuningForScale} from '@/navigation/navigation-tuning';
// 禁止无效采样/浮点与装不下机器人的走廊，同时允许关闭软代价。
test('validates sampler and geometry while allowing a zero soft cost',()=>{
 const draft=tuningDraft(mppiDefaults);draft.samples='64.5';draft.temperature='';draft.corridor='0.5';draft.path_weight='0';
 const parsed=parseTuning(draft);
 expect(parsed.errors.samples).toBeTruthy();expect(parsed.errors.temperature).toBeTruthy();expect(parsed.errors.corridor).toBeTruthy();expect(parsed.errors.path_weight).toBeUndefined();
});

// 路径期望余量不扩大碰撞足迹或走廊的硬性尺寸校验。
test('allows a preferred margin without inflating corridor validation',()=>{
 const draft=tuningDraft({...mppiDefaults,corridor:.8,margin:.4});
 expect(parseTuning(draft).errors).toEqual({});draft.margin='0';expect(parseTuning(draft).errors).toEqual({});
});

// 关闭限制保留宽度供下次启用，但不再按车体直径阻止提交。
test('corridor switch survives local draft serialization and gates geometry validation',()=>{
 const draft=tuningDraft({...mppiDefaults,corridor:.5,corridor_enabled:false});
 expect(parseTuning(draft).config.corridor_enabled).toBe(false);
 expect(parseTuning(draft).errors.corridor).toBeUndefined();
 draft.corridor_enabled='true';expect(parseTuning(draft).errors.corridor).toBeTruthy();
});

// 自体点云与密度滤波具有独立参数，邻居数必须是整数，0允许关闭。
test('validates point cloud exclusion and density controls',()=>{
 const draft=tuningDraft(mppiDefaults);
 draft.pointcloud_ignore_radius='0.4';draft.pointcloud_density_radius='0.15';draft.pointcloud_min_neighbors='3';
 expect(parseTuning(draft).errors).toEqual({});
 draft.pointcloud_min_neighbors='2.5';expect(parseTuning(draft).errors.pointcloud_min_neighbors).toBeTruthy();
 draft.pointcloud_min_neighbors='0';draft.pointcloud_ignore_radius='0';expect(parseTuning(draft).errors).toEqual({});
});

test('overlap debug switch defaults to recovery and round trips',()=>{
 const draft=tuningDraft(mppiDefaults);
 expect(parseTuning(draft).config.debug_overlap_stop).toBe(false);
 draft.debug_overlap_stop='true';
 expect(parseTuning(draft).config.debug_overlap_stop).toBe(true);
 draft.debug_overlap_stop='invalid';
 expect(parseTuning(draft).errors.debug_overlap_stop).toBeTruthy();
});

test('margin accepts finite nonnegative values without an upper limit',()=>{
 const draft=tuningDraft(mppiDefaults);
 for(const value of ['0','0.8','25','100000']){draft.margin=value;expect(parseTuning(draft).errors.margin).toBeUndefined();}
 for(const value of ['-1','Infinity','NaN']){draft.margin=value;expect(parseTuning(draft).errors.margin).toBeTruthy();}
});

test('scaled presets respect the calibrated footprint, saved clearance and corridor', () => {
 const custom = {...mppiDefaults, radius:.17, max_speed:.4, corridor:.8};
 expect(tuningForScale(1, custom)).toEqual(custom);
 expect(parseTuning(tuningDraft(custom), 1).errors).toEqual({});
 expect(tuningForScale(.01).radius).toBe(.1);
 expect(tuningForScale(.5).radius).toBe(.19);
 expect(tuningForScale(1.5, custom)).toMatchObject({radius:.57, max_speed:.4, corridor:1.2});
 expect(tuningForScale(1.5, {...custom, radius:.92})).toMatchObject({radius:.92, corridor:1.9});
 expect(tuningForScale(3, {...custom, corridor_enabled:false})).toMatchObject({radius:1.14, corridor:.8});
 expect(custom.radius).toBe(.17);
});

test('a scaled footprint must fit both the submitted profile and the planner limit', () => {
 const draft = tuningDraft(tuningForScale(2));
 expect(parseTuning(draft, 2).errors).toEqual({});
 expect(parseTuning({...draft,radius:'0.759'}, 2).errors.radius).toContain('0.76');
 expect(parseTuning({...draft,radius:'2.1'}, 2).errors.radius).toContain('2 m');
 const limit = 2 / mppiDefaults.radius;
 expect(parseTuning(tuningDraft(tuningForScale(limit)), limit).errors).toEqual({});
 expect(footprint(6).unsupported).toContain('2 m');
 expect(parseTuning(tuningDraft(tuningForScale(6)), 6).errors.radius).toBe(footprint(6).unsupported);
});
