/* Diagnostic only: preserve libc results and record timing, never rewrite clocks or CAN data.
 * Enabled only by the isolated acceptance fixture. One event-loop thread owns each record set.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/can.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>

#define PAGE_BYTES 8192
#define EVENTS 64
struct event {
    uint64_t wall, clock_gap, cpu;
    uint64_t age[3], cpu_since_read[3];
    uint32_t tid, newly_stale;
};
struct trace {
    uint32_t magic, enabled, count, event_bytes;
    uint64_t reads[3];
    struct event events[EVENTS];
};
_Static_assert(sizeof(struct event) == 80, "timing ABI");
_Static_assert(sizeof(struct trace) <= PAGE_BYTES, "bounded trace");
static struct trace *trace;
static ssize_t (*original_read)(int, void *, size_t);
static int (*original_clock)(clockid_t, struct timespec *);
static __thread uint64_t last_read[3], read_cpu[3], previous_clock;
static __thread unsigned stale;
static __thread signed char can_fds[1024];

static uint64_t raw_clock(clockid_t clock) {
    struct timespec value;
    if (syscall(SYS_clock_gettime, clock, &value)) return 0;
    return (uint64_t)value.tv_sec * 1000000000ULL + (uint64_t)value.tv_nsec;
}

__attribute__((constructor)) static void initialize(void) {
    original_read = dlsym(RTLD_NEXT, "read");
    original_clock = dlsym(RTLD_NEXT, "clock_gettime");
    const char *enabled = getenv("ARENA_NATIVE_TIMING");
    if (!enabled || strcmp(enabled, "1")) return;
    int fd = open("/work/native-timing.bin", O_RDWR | O_CREAT | O_TRUNC | O_CLOEXEC | O_NOFOLLOW, 0600);
    if (fd < 0) return;
    if (ftruncate(fd, PAGE_BYTES)) { close(fd); return; }
    void *mapping = mmap(NULL, PAGE_BYTES, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    close(fd);
    if (mapping == MAP_FAILED) return;
    memset(mapping, 0, PAGE_BYTES); /* Prefault before any timed control loop. */
    trace = mapping;
    trace->magic = 0x41525431;
    trace->event_bytes = sizeof(struct event);
}

ssize_t read(int fd, void *buffer, size_t size) {
    ssize_t result = original_read ? original_read(fd, buffer, size) : syscall(SYS_read, fd, buffer, size);
    const int saved = errno;
    if (trace && result == (ssize_t)sizeof(struct can_frame) && fd >= 0 && fd < 1024) {
        if (!can_fds[fd]) {
            int family = 0;
            socklen_t length = sizeof(family);
            can_fds[fd] = getsockopt(fd, SOL_SOCKET, SO_DOMAIN, &family, &length) == 0 && family == AF_CAN ? 1 : -1;
        }
        struct can_frame frame;
        memcpy(&frame, buffer, sizeof(frame));
        if (can_fds[fd] == 1 && frame.can_id >= 0x205 && frame.can_id <= 0x207 && frame.can_dlc == 8) {
            const unsigned index = frame.can_id - 0x205;
            trace->reads[index]++;
            if (__atomic_load_n(&trace->enabled, __ATOMIC_ACQUIRE)) {
                last_read[index] = raw_clock(CLOCK_MONOTONIC);
                read_cpu[index] = raw_clock(CLOCK_THREAD_CPUTIME_ID);
                stale &= ~(1U << index);
            }
        }
    }
    errno = saved;
    return result;
}

int clock_gettime(clockid_t clock, struct timespec *value) {
    int result = original_clock ? original_clock(clock, value) : (int)syscall(SYS_clock_gettime, clock, value);
    const int saved = errno;
    if (trace && result == 0 && clock == CLOCK_MONOTONIC)
        __atomic_fetch_add((uint64_t *)((char *)trace + PAGE_BYTES - sizeof(uint64_t)), 1, __ATOMIC_RELAXED);
    if (trace && result == 0 && clock == CLOCK_MONOTONIC && __atomic_load_n(&trace->enabled, __ATOMIC_ACQUIRE)) {
        const uint64_t now = (uint64_t)value->tv_sec * 1000000000ULL + (uint64_t)value->tv_nsec;
        unsigned overdue = 0;
        for (unsigned i = 0; i < 3; ++i)
            if (last_read[i] && now > last_read[i] && now - last_read[i] > 2000000ULL) overdue |= 1U << i;
        const unsigned newly_stale = overdue & ~stale;
        const unsigned count = __atomic_load_n(&trace->count, __ATOMIC_RELAXED);
        if (newly_stale) {
            struct event *entry = &trace->events[count % EVENTS];
            const uint64_t cpu = raw_clock(CLOCK_THREAD_CPUTIME_ID);
            entry->wall = now;
            entry->clock_gap = previous_clock && now > previous_clock ? now - previous_clock : 0;
            entry->cpu = cpu;
            for (unsigned i = 0; i < 3; ++i) {
                entry->age[i] = last_read[i] && now > last_read[i] ? now - last_read[i] : 0;
                entry->cpu_since_read[i] = read_cpu[i] && cpu > read_cpu[i] ? cpu - read_cpu[i] : 0;
            }
            entry->tid = (uint32_t)syscall(SYS_gettid);
            entry->newly_stale = newly_stale;
            __atomic_store_n(&trace->count, count + 1, __ATOMIC_RELEASE);
        }
        stale |= overdue;
        previous_clock = now;
    }
    errno = saved;
    return result;
}
