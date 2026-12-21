// Copy this file to "config.h" (same folder) and edit it.
// config.h is ignored by git, so your Wi-Fi password and token stay private.
#pragma once

// ---- Wi-Fi (2.4 GHz network; the ESP32 does not support 5 GHz) ----
#define WIFI_SSID      "YourWiFiName"
#define WIFI_PASSWORD  "YourWiFiPassword"

// ---- Backend (the laptop running "npm start") ----
// Use the laptop's IP address on the same Wi-Fi, e.g. 192.168.1.50.
// The server prints it when it starts. Windows: ipconfig, Linux/macOS: ip a / ifconfig.
#define SERVER_HOST    "192.168.1.50"
#define SERVER_PORT    3000
#define SERVER_PATH    "/device"

// ---- Device credential: must equal DEVICE_TOKEN in the server's .env ----
// Create one with:  npm run device-token
#define DEVICE_TOKEN   "paste-the-same-token-as-in-.env"

// ---- Optional hardware: NOT connected yet, leave at 0 ----
// To add it later: wire the part, enable it here and set the GPIO numbers.
// Do not use GPIOs 5, 13, 18, 19, 22, 23 (RC522 and servo).
#define ENABLE_LEDS    0
#define ENABLE_BUZZER  0
#define ENABLE_LCD     0
// #define PIN_LED_GREEN  <gpio>
// #define PIN_LED_RED    <gpio>
// #define PIN_BUZZER     <gpio>   // active buzzer
