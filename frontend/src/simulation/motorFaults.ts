// The browser worker and the editor share these codes with the virtual
// actuator model. No transport operation targets a vehicle or a host bus.
const modes = ['none', 'powerLoss', 'communicationLoss', 'frameError'] as const;
export type MotorFault = typeof modes[number];
export type MotorFaultState = {readonly robot:string; readonly motor:string; readonly fault:MotorFault};
export type MotorFaultCommand = ({op:'set'} & MotorFaultState) | {op:'reset'} | {op:'inspect'};

type Model = {id:string; motors:readonly {name:string}[]};
type Drive = Model & {
  read(index:number):number;
  write(index:number, code:number):number;
};

function address<T extends Model>(robots:readonly T[], selection:MotorFaultState) {
  const robot = robots.find(item => item.id === selection.robot);
  const index = robot?.motors.findIndex(item => item.name === selection.motor) ?? -1;
  if (!robot || index < 0) throw Error('当前仿真没有这台机器人或电机。');
  const code = modes.indexOf(selection.fault);
  if (code < 0) throw Error('未知的电机仿真故障。');
  return {robot, index, code};
}

export function checkMotorFaultCommand(robots:readonly Model[], command:MotorFaultCommand) {
  if (command?.op === 'set') address(robots, command);
  else if (command?.op !== 'reset' && command?.op !== 'inspect') throw Error('无效的电机仿真操作。');
}

export function readMotorFaults(robots:readonly Model[], packet:unknown): readonly MotorFaultState[] {
  const invalid = () => Error('仿真返回的电机故障状态无效。');
  if (!Array.isArray(packet) || packet.length > robots.reduce((count, r) => count + r.motors.length, 0)) throw invalid();
  const seen = new Set<string>();
  return packet.map(item => {
    if (!item || item.fault === 'none') throw invalid();
    const {robot, index} = address(robots, item);
    const key = robot.id + '/' + index;
    if (seen.has(key)) throw invalid();
    seen.add(key);
    return {robot:robot.id, motor:robot.motors[index].name, fault:item.fault};
  });
}

// This side is bundled into the private MuJoCo worker. Read the actual
// device state after each command, including after a controller restart.
export function applyMotorFaults(robots:readonly Drive[], command:MotorFaultCommand): MotorFaultState[] {
  const write = (robot:Drive, index:number, code:number) => {
    if (robot.write(index, code) !== 0 || robot.read(index) !== code) throw Error('仿真电机未接受故障设置。');
  };
  if (command?.op === 'set') {
    const {robot, index, code} = address(robots, command);
    write(robot, index, code);
  } else if (command?.op === 'reset') {
    for (const robot of robots) robot.motors.forEach((_, i) => write(robot, i, 0));
  } else if (command?.op !== 'inspect') throw Error('无效的电机仿真操作。');
  const states:MotorFaultState[] = [];
  for (const robot of robots) {
    robot.motors.forEach(({name}, index) => {
      const fault = modes[robot.read(index)];
      if (!fault) throw Error('无法读取仿真电机的故障状态。');
      if (fault !== 'none') states.push({robot:robot.id, motor:name, fault});
    });
  }
  return states;
}
