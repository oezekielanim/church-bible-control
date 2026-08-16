#pragma once

#include <obs-module.h>

/**
 * Logging helpers.
 *
 * Everything the plugin writes is prefixed so a church volunteer reading an
 * OBS log can find our lines instantly, and so a support request can be
 * answered from the log alone.
 */

#define BC_LOG_PREFIX "[bible-control] "

#define bc_info(format, ...)  blog(LOG_INFO,    BC_LOG_PREFIX format, ##__VA_ARGS__)
#define bc_warn(format, ...)  blog(LOG_WARNING, BC_LOG_PREFIX format, ##__VA_ARGS__)
#define bc_error(format, ...) blog(LOG_ERROR,   BC_LOG_PREFIX format, ##__VA_ARGS__)
#define bc_debug(format, ...) blog(LOG_DEBUG,   BC_LOG_PREFIX format, ##__VA_ARGS__)

/** Name of the Browser Source the plugin creates and drives. */
#define BC_DISPLAY_SOURCE_NAME "Church Bible Display"

/** Default service port; the service falls back upward if it is taken. */
#define BC_DEFAULT_PORT 4316
