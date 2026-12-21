// Optional user feedback: green LED, red LED, buzzer, LCD.
// Everything here is switched OFF by default (see ENABLE_* in config.h) because
// the parts are not connected yet. The main sketch only calls these functions,
// so adding hardware later means editing this file and config.h only.
#pragma once
#include <Arduino.h>
#include "config.h"

#if ENABLE_LEDS && (!defined(PIN_LED_GREEN) || !defined(PIN_LED_RED))
  #error "ENABLE_LEDS is 1: define PIN_LED_GREEN and PIN_LED_RED in config.h"
#endif
#if ENABLE_BUZZER && !defined(PIN_BUZZER)
  #error "ENABLE_BUZZER is 1: define PIN_BUZZER in config.h"
#endif

static unsigned long fbRedOffAt = 0;      // when to switch the red LED off (0 = off)
static byte fbBeepsLeft = 0;
static unsigned int fbBeepOn = 0, fbBeepOff = 0;
static bool fbBuzzerOn = false;
static unsigned long fbBuzzerAt = 0;

inline void fbBeeps(byte count, unsigned int onMs, unsigned int offMs) {
#if ENABLE_BUZZER
  digitalWrite(PIN_BUZZER, LOW);
  fbBeepsLeft = count; fbBeepOn = onMs; fbBeepOff = offMs;
  fbBuzzerOn = false; fbBuzzerAt = millis() - offMs;   // first beep starts at once
#endif
}

// Show two lines of text on an LCD (name, result ...). Add your LCD library here.
inline void feedbackShow(const char *line1, const char *line2) {
#if ENABLE_LCD
  #error "ENABLE_LCD is 1: add the LCD library calls to feedbackShow() in feedback.h"
#endif
}

inline void feedbackBegin() {
#if ENABLE_LEDS
  pinMode(PIN_LED_GREEN, OUTPUT); pinMode(PIN_LED_RED, OUTPUT);
  digitalWrite(PIN_LED_GREEN, LOW); digitalWrite(PIN_LED_RED, LOW);
#endif
#if ENABLE_BUZZER
  pinMode(PIN_BUZZER, OUTPUT); digitalWrite(PIN_BUZZER, LOW);
#endif
}

inline void feedbackGranted(const char *name) {
  fbBeeps(1, 150, 0);
  feedbackShow("Access granted", name);
}

inline void feedbackDenied(const char *reason) {
#if ENABLE_LEDS
  digitalWrite(PIN_LED_GREEN, LOW); digitalWrite(PIN_LED_RED, HIGH);
  fbRedOffAt = millis() + 1000;
#endif
  fbBeeps(1, 600, 0);
  feedbackShow("Access denied", reason);
}

inline void feedbackTimeout() {
#if ENABLE_LEDS
  digitalWrite(PIN_LED_RED, HIGH); fbRedOffAt = millis() + 1000;
#endif
  fbBeeps(2, 150, 150);
  feedbackShow("No answer", "Gate stays closed");
}

inline void feedbackGateOpened() {
#if ENABLE_LEDS
  digitalWrite(PIN_LED_RED, LOW); fbRedOffAt = 0; digitalWrite(PIN_LED_GREEN, HIGH);
#endif
}

inline void feedbackGateClosed() {
#if ENABLE_LEDS
  digitalWrite(PIN_LED_GREEN, LOW);
#endif
}

// Call from loop(): handles the red-LED timer and buzzer pattern without delay().
inline void feedbackUpdate() {
  unsigned long now = millis();
#if ENABLE_LEDS
  if (fbRedOffAt && (long)(now - fbRedOffAt) >= 0) { digitalWrite(PIN_LED_RED, LOW); fbRedOffAt = 0; }
#endif
#if ENABLE_BUZZER
  if (fbBuzzerOn) {
    if (now - fbBuzzerAt >= fbBeepOn) { digitalWrite(PIN_BUZZER, LOW); fbBuzzerOn = false; fbBuzzerAt = now; }
  } else if (fbBeepsLeft > 0 && now - fbBuzzerAt >= fbBeepOff) {
    digitalWrite(PIN_BUZZER, HIGH); fbBuzzerOn = true; fbBuzzerAt = now; fbBeepsLeft--;
  }
#endif
}
