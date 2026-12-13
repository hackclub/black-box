#include "blackbox.h"
#include <stdio.h>

volatile int glue_sink;

void glue_superset(void) {
  char buffer[8];
  glue_sink = snprintf(buffer, sizeof buffer, "%d", (int)bb_rand(0, 9));
  glue_sink += (int)bb_get_button(BUTTON_SELECT);
  bb_matrix_set_pos(0, 0, LED_ON);
  bb_matrix_get_pos(0, 0);
  bb_matrix_all_on();
  bb_matrix_all_off();
  bb_slice_all_on(0, 7);
  bb_slice_all_off(0, 7);
  bb_tone(440);
  bb_tone_off();
  bb_millis();
  debug_print("glue %d\n", glue_sink);
  task_create_timeout(0, 1);
  task_create_interval(0, 1000);
  task_create_event(0, EVENT_PRESS_SELECT);
}
