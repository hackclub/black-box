#include "blackbox.h"
#include <stdio.h>

void setup(void) {
  printf("hello from the browser: %d\n", 42);
  bb_matrix_set_pos(3, 3, LED_ON);
}
