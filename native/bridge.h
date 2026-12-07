// SPDX-License-Identifier: AGPL-3.0-or-later
#ifndef G3_POSE_BRIDGE_H
#define G3_POSE_BRIDGE_H
#include <stdint.h>

uint64_t now_us(void);
void vlog(const char *format, ...) __attribute__((format(printf, 1, 2)));
typedef void (*pose_cb_t)(float yaw, float pitch, float roll);
int headtrack_spawn(pose_cb_t callback);
void headtrack_enable(int on);
void headtrack_stop(void);
int headtrack_stop_cli(void);

#endif
