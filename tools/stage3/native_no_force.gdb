set pagination off
set confirm off
set print pretty off
python
import gdb, json, time, re, math

class GimbalRejected(gdb.Breakpoint):
    """Only traps inside !online_; healthy control cycles never hit this point.

    Read the actual short-circuit call results left by this debug binary,
    rather than calling offline() again after the debugger has stopped time.
    Stack offsets are decoded from the executing coroutine's instructions.
    """
    def __init__(self):
        self.captured = False
        super().__init__('src/device/gimbal/gkd_sentry_gimbal.cpp:78')
    def stop(self):
        try:
            if self.captured or not bool(gdb.parse_and_eval('this->enabled_')):
                return False
            self.captured = True
            frame = gdb.selected_frame()
            finite = bool(gdb.parse_and_eval('finite_feedback'))
            projected = float(gdb.parse_and_eval('projected_yaw_rate'))
            fault = bool(gdb.parse_and_eval('this->drive_fault_latched_'))
            evidence = {'finite_feedback': finite, 'projected_yaw_rate_finite': math.isfinite(projected),
                'drive_fault_latched': fault, 'offline_results': {}}
            block = frame.block()
            while block.function is None:
                block = block.superblock
            instructions = frame.architecture().disassemble(block.start, frame.pc())
            slots = []
            for index, instruction in enumerate(instructions[:-1]):
                if 'call' in instruction['asm'] and 'device_base' in instruction['asm'] and 'offline' in instruction['asm']:
                    match = re.search(r'mov\s+%al,(-?0x[0-9a-f]+)\(%rbp\)', instructions[index + 1]['asm'])
                    if match is None:
                        raise RuntimeError('unrecognized offline result instruction')
                    slots.append(int(match.group(1), 16))
            if len(slots) != 3:
                raise RuntimeError('expected IMU/yaw/pitch result slots, got ' + str(slots))
            reached = finite and math.isfinite(projected) and not fault
            rbp = int(gdb.parse_and_eval('$rbp'))
            for label, offset in zip(['imu', 'yaw', 'pitch'], slots):
                if not reached or (label == 'pitch' and not bool(gdb.parse_and_eval('this->pitch_motor_'))):
                    evidence['offline_results'][label] = 'not_evaluated'
                    continue
                result = bool(bytes(gdb.selected_inferior().read_memory(rbp + offset, 1))[0] & 1)
                evidence['offline_results'][label] = result
                reached = not result
            for variable in ['angle', 'gyro', 'raw_relative', 'projected_yaw_rate', 'dt']:
                evidence[variable] = str(gdb.parse_and_eval(variable))
            print('ARENA_NATIVE_GIMBAL_REJECTED ' + json.dumps(evidence))
        except Exception as error:
            print('ARENA_NATIVE_PREDICATE_ERROR ' + str(error))
        return False

class FoldRejected(gdb.Breakpoint):
    def __init__(self, address):
        self.captured = False
        super().__init__('*' + str(address))
    def stop(self):
        try:
            if self.captured or not bool(gdb.parse_and_eval('this->enabled_')):
                return False
            self.captured = True
            evidence = {}
            for variable in ['raw', 'dt', 'this->speed_', 'this->info_.min_angle', 'this->info_.max_angle',
                'this->motor_->tick_time_', 'this->motor_->offline_timeout_']:
                evidence[variable] = str(gdb.parse_and_eval(variable))
            frame = gdb.selected_frame()
            block = frame.block()
            while block.function is None:
                block = block.superblock
            instructions = frame.architecture().disassemble(block.start, frame.pc())
            slots = []
            for index, instruction in enumerate(instructions[:-1]):
                if 'call' in instruction['asm'] and 'device_base' in instruction['asm'] and 'offline' in instruction['asm']:
                    match = re.search(r'mov\s+%al,(-?0x[0-9a-f]+)\(%rbp\)', instructions[index + 1]['asm'])
                    if match:
                        slots.append(int(match.group(1), 16))
            finite = math.isfinite(float(gdb.parse_and_eval('raw'))) and math.isfinite(float(gdb.parse_and_eval('this->speed_')))
            if len(slots) != 1:
                raise RuntimeError('expected fold offline result slot, got ' + str(slots))
            rbp = int(gdb.parse_and_eval('$rbp'))
            evidence['motor_offline_result'] = bool(bytes(gdb.selected_inferior().read_memory(rbp + slots[0], 1))[0] & 1) if finite else 'not_evaluated'
            print('ARENA_NATIVE_FOLD_REJECTED ' + json.dumps(evidence))
        except Exception as error:
            print('ARENA_NATIVE_PREDICATE_ERROR ' + str(error))
        return False

class NoForce(gdb.Breakpoint):
    def __init__(self, specification):
        self.captured = False
        super().__init__(specification)
    def stop(self):
        stopped_ns = time.monotonic_ns()
        try:
            if self.captured:
                return False
            if int(gdb.parse_and_eval('state')) != 0 or int(gdb.parse_and_eval('this->state_')) != 2:
                return False
            self.captured = True
            print('ARENA_NATIVE_NOFORCE')
            pointer = gdb.lookup_type('long long').pointer()
            initial = int(gdb.parse_and_eval("&'roboctrl::utils::now()::init_time'").cast(pointer).dereference())
            ages = {}
            for label, member in [('yaw', 'yaw_motor_'), ('pitch', 'pitch_motor_'), ('imu', 'imu_')]:
                value = gdb.parse_and_eval('((roboctrl::device::gkd_sentry_gimbal*)this->gimbal_)->' + member + '->tick_time_')
                tick = int(value.address.cast(pointer).dereference())
                ages[label] = (stopped_ns - initial - tick) / 1e6
            print('ARENA_NATIVE_STOP_AGES_MS ' + json.dumps(ages))
            gdb.execute('bt 2')
            for expression in ['((roboctrl::device::gkd_sentry_gimbal*)this->gimbal_)->online_',
                '((roboctrl::device::gkd_sentry_gimbal*)this->gimbal_)->drive_fault_latched_', 'this->fold_->online_']:
                gdb.execute('p ' + expression)
        except Exception as error:
            print('ARENA_NATIVE_STOP_DIAGNOSTIC_ERROR ' + str(error))
        return False

installed = False
def install_native_breakpoint():
    global installed
    if not installed and gdb.current_progspace().filename == '/opt/robot/native/roboctrl':
        NoForce('roboctrl::ctrl::robot::set_state')
        GimbalRejected()
        # Stop only on the taken motor-offline path, before online_ assignment.
        # A source-line breakpoint in the output-disable body also traps on a
        # slow dt and can create a feedback loop of debugger-induced slow dt.
        for symbol in ['_ZN8roboctrl4ctrl9fold_axis6updateEf', '_ZN8roboctrl4ctrl9fold_axis6updateEf.resume']:
            start = int(gdb.parse_and_eval("(void*)&'" + symbol + "'"))
            instructions = gdb.selected_inferior().architecture().disassemble(start, start + 1800)
            installed_fold = False
            for index, instruction in enumerate(instructions):
                if 'call' in instruction['asm'] and 'device_base' in instruction['asm'] and 'offline' in instruction['asm']:
                    for following in instructions[index + 1:index + 12]:
                        match = re.match(r'jne\s+(0x[0-9a-f]+)', following['asm'])
                        if match:
                            FoldRejected(int(match.group(1), 16))
                            installed_fold = True
                            break
                    break
            if not installed_fold:
                raise RuntimeError('cannot decode fold motor-offline branch: ' + symbol)
        installed = True
        print('ARENA_NATIVE_BREAKPOINT_READY')
end
catch exec
commands
silent
python
install_native_breakpoint()
end
continue
end
starti
python
install_native_breakpoint()
end
continue
