// Copy this file to "config.h" (same folder) and edit it.
// config.h is ignored by git, so your Wi-Fi password and token stay private.
#pragma once

// ---- Wi-Fi (2.4 GHz network; the ESP32 does not support 5 GHz) ----
#define WIFI_SSID      "Gani’s iPhone"
#define WIFI_PASSWORD  "1234567890"

// ---- Backend (the laptop running "npm start") ----
// Use the laptop's IP address on the same Wi-Fi, e.g. 192.168.1.50.
// The server prints it when it starts. Windows: ipconfig, Linux/macOS: ip a / ifconfig.
#define SERVER_HOST    "172.20.10.3"
#define SERVER_PORT    3000
#define SERVER_PATH    "/device"

// ---- Device credential: must equal DEVICE_TOKEN in the server's .env ----
// Create one with:  npm run device-token
#define DEVICE_TOKEN   "a3d94832018d6f9e7021e8fe0f0997a51598aeff3f3d9c4f"

// ---- Status LEDs and buzzer (wired: see README section 4.3) ----
// Green LED = access granted / gate open, red LED = denied or no answer, buzzer = beeps.
// Set to 0 to switch one off. The LCD is not connected yet, leave it at 0.
// Do not use GPIOs 5, 13, 18, 19, 22, 23 (RC522 and servo).
#define ENABLE_LEDS    1
#define ENABLE_BUZZER  1      // active buzzer
#define ENABLE_LCD     0
#define PIN_LED_GREEN  25
#define PIN_LED_RED    26
#define PIN_BUZZER     27
