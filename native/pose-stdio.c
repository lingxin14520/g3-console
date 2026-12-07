// SPDX-License-Identifier: AGPL-3.0-or-later
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdarg.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include "bridge.h"
#include "proto.h"

static volatile sig_atomic_t stopping;
static atomic_bool output_failed;

uint64_t now_us(void) {
    struct timespec time;
    clock_gettime(CLOCK_MONOTONIC, &time);
    return (uint64_t)time.tv_sec * 1000000 + time.tv_nsec / 1000;
}

void vlog(const char *format, ...) {
    va_list args;
    va_start(args, format);
    vfprintf(stderr, format, args);
    va_end(args);
    fputc('\n', stderr);
}

static void stop(int signal_number) {
    (void)signal_number;
    stopping = 1;
}

static int send_frame(uint8_t kind, const void *payload, uint32_t length) {
    unsigned char frame[sizeof(ep_hdr_t) + sizeof(ep_pose_t)];
    ep_hdr_t header = {0x45, 0x50, kind, 0, length};
    memcpy(frame, &header, sizeof(header));
    memcpy(frame + sizeof(header), payload, length);
    size_t total = sizeof(header) + length;
    for (size_t offset = 0; offset < total && !stopping;) {
        ssize_t sent = write(STDOUT_FILENO, frame + offset, total - offset);
        if (sent > 0) {
            offset += (size_t)sent;
        } else if (sent < 0 && errno == EINTR) {
            continue;
        } else {
            atomic_store(&output_failed, 1);
            return -1;
        }
    }
    return stopping ? -1 : 0;
}

static void report_pose(float yaw, float pitch, float roll) {
    if (atomic_load(&output_failed)) return;
    ep_pose_t sample = {now_us(), yaw, pitch, roll, 1, EP_POSE_SRC_MCU, 0};
    send_frame(EP_POSE, &sample, sizeof(sample));
}

static int wait_for_start(void) {
    // The local ADB caller may issue only the fixed head-tracking request.
    const unsigned char expected[] = {0x45, 0x50, EP_CTRL, 0, 2, 0, 0, 0, EP_OP_HEADTRACK, 1};
    unsigned char request[sizeof(expected)];
    uint64_t deadline = now_us() + 8000000;
    struct pollfd input = {STDIN_FILENO, POLLIN, 0};
    size_t count = 0;
    while (count < sizeof(request) && !stopping) {
        uint64_t now = now_us();
        if (now >= deadline) return -1;
        int ready = poll(&input, 1, (int)((deadline - now + 999) / 1000));
        if (ready < 0 && errno == EINTR) continue;
        if (ready <= 0 || !(input.revents & POLLIN)) return -1;
        ssize_t received = read(STDIN_FILENO, request + count, sizeof(request) - count);
        if (received <= 0) return -1;
        count += (size_t)received;
    }
    return count == sizeof(request) && !memcmp(request, expected, sizeof(request)) ? 0 : -1;
}

int main(int argc, char **argv) {
    if (argc == 2 && !strcmp(argv[1], "-Z")) return headtrack_stop_cli();
    if (argc != 1) return 2;
    struct sigaction action = {.sa_handler = stop};
    sigemptyset(&action.sa_mask);
    sigaction(SIGTERM, &action, NULL);
    sigaction(SIGINT, &action, NULL);
    sigaction(SIGHUP, &action, NULL);
    signal(SIGPIPE, SIG_IGN);
    int flags = fcntl(STDOUT_FILENO, F_GETFL);
    if (flags < 0 || fcntl(STDOUT_FILENO, F_SETFL, flags | O_NONBLOCK) < 0) return 1;

    ep_info_t info = {EP_VERSION, 0, 0, 0, 1, 0, 0};
    if (send_frame(EP_INFO, &info, sizeof(info)) < 0 || wait_for_start() < 0 || stopping) return 1;
    if (headtrack_spawn(report_pose) < 0) return 1;
    headtrack_enable(1);

    struct pollfd input = {STDIN_FILENO, POLLIN, 0};
    while (!stopping && !atomic_load(&output_failed)) {
        int ready = poll(&input, 1, 250);
        if (ready > 0 || (ready < 0 && errno != EINTR)) break;
    }
    headtrack_stop();
    _exit(0);
}
