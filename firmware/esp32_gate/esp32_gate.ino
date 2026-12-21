/*
 * IoT-Based Smart Access Control System - ESP32 gate firmware
 *
 * The ESP32 reads a card UID with the MFRC522, sends it to the backend over a
 * Wi-Fi WebSocket, and opens the servo gate only when the backend says ALLOW.
 * No UIDs are stored here. If the backend cannot be reached the gate stays CLOSED.
 *
 * Messages (text, one per WebSocket frame):
 *   ESP32 -> server : AUTH:<token> | READY | SCAN:<UID> | TIMEOUT:<UID> | GATE:OPEN | GATE:CLOSED | PONG | INFO:<text>
 *   server -> ESP32 : AUTHOK | ALLOW | DENY | OPEN | CLOSE | PING | STATUS
 *
 * Confirmed working wiring (do not change):
 *   RC522: SDA/SS=GPIO5  SCK=GPIO18  MOSI=GPIO23  MISO=GPIO19  RST=GPIO22  3.3V=3V3  GND=GND  IRQ=n/c
 *   Servo: signal=GPIO13, +5 V from an external supply, GND common with the ESP32
 *
 * Libraries (Arduino IDE -> Library Manager):
 *   "MFRC522" by GithubCommunity (miguelbalboa)
 *   "ESP32Servo" by Kevin Harrington
 *   "WebSockets" by Markus Sattler (Links2004)
 * Setup: copy config.example.h to config.h and fill in Wi-Fi, server IP and token.
 */

#include <SPI.h>
#include <MFRC522.h>
#include <ESP32Servo.h>
#include <WiFi.h>
#include <WebSocketsClient.h>

#include "config.h"      // Wi-Fi, backend address, device token (not in git)
#include "feedback.h"    // optional LEDs / buzzer / LCD (disabled for now)

// ---------------- Pins (tested - do not change) ----------------
#define SS_PIN     5
#define RST_PIN    22
#define SERVO_PIN  13
// SPI bus: SCK=GPIO18, MISO=GPIO19, MOSI=GPIO23 (passed to SPI.begin in setup)

// ---------------- Settings ----------------
const int  ANGLE_CLOSED = 0;
const int  ANGLE_OPEN   = 90;

const unsigned long OPEN_TIME_MS        = 3000;   // gate stays open 3 s, then closes by itself
const unsigned long RESPONSE_TIMEOUT_MS = 3000;   // wait this long for ALLOW / DENY
const unsigned long REPEAT_GUARD_MS     = 1500;   // ignore the same card again for 1.5 s
const unsigned long WIFI_RETRY_MS       = 10000;  // retry Wi-Fi every 10 s when it is down
const unsigned long READER_CHECK_MS     = 5000;   // MFRC522 health check period

// ---------------- Objects / state ----------------
MFRC522 rfid(SS_PIN, RST_PIN);
Servo gateServo;
WebSocketsClient ws;

bool wsAuthed = false;                 // connected AND accepted by the backend

bool gateOpen = false;
unsigned long openedAt = 0;

bool waiting = false;                  // a SCAN was sent, waiting for ALLOW / DENY
unsigned long scanSentAt = 0;
char pendingUid[21] = "";

char lastUid[21] = "";
unsigned long lastScanAt = 0;
unsigned long lastReaderCheck = 0;

bool online() { return wsAuthed && ws.isConnected(); }

void sendLine(const String &s) { if (ws.isConnected()) ws.sendTXT(s.c_str()); }

// ---------------- Gate ----------------
void reportGate() { sendLine(gateOpen ? "GATE:OPEN" : "GATE:CLOSED"); }

void openGate() {
  gateServo.write(ANGLE_OPEN);
  openedAt = millis();                 // (re)start the auto-close timer
  if (!gateOpen) { gateOpen = true; feedbackGateOpened(); Serial.println("Gate OPEN"); }
  reportGate();                        // always confirm to the backend
}

void closeGate() {
  gateServo.write(ANGLE_CLOSED);
  if (gateOpen) { gateOpen = false; feedbackGateClosed(); Serial.println("Gate CLOSED"); }
  reportGate();
}

// ---------------- Commands from the backend ----------------
void handleCommand(char *cmd) {
  // trim and upper-case in place
  size_t n = strlen(cmd);
  while (n > 0 && (cmd[n - 1] == '\r' || cmd[n - 1] == '\n' || cmd[n - 1] == ' ')) cmd[--n] = '\0';
  for (size_t i = 0; i < n; i++) cmd[i] = toupper((unsigned char)cmd[i]);

  if (strcmp(cmd, "AUTHOK") == 0) {
    wsAuthed = true;
    Serial.println("Backend: authenticated");
    sendLine("READY");
    reportGate();
  } else if (!wsAuthed) {
    return;                            // ignore everything until authenticated
  } else if (strcmp(cmd, "ALLOW") == 0) {
    // Only act on a decision we are really waiting for. A late ALLOW that arrives
    // after the timeout is ignored, so the gate never opens by itself.
    if (waiting) {
      waiting = false;
      Serial.println("Access GRANTED");
      feedbackGranted("");
      openGate();
    }
  } else if (strcmp(cmd, "DENY") == 0) {
    if (waiting) {
      waiting = false;
      Serial.println("Access DENIED");
      feedbackDenied("");
    }
  } else if (strcmp(cmd, "OPEN") == 0) {
    Serial.println("Remote command: OPEN");
    openGate();
  } else if (strcmp(cmd, "CLOSE") == 0) {
    Serial.println("Remote command: CLOSE");
    closeGate();
  } else if (strcmp(cmd, "PING") == 0) {
    sendLine("PONG");
  } else if (strcmp(cmd, "STATUS") == 0) {
    reportGate();
  }
  // anything else is ignored
}

void onWsEvent(WStype_t type, uint8_t *payload, size_t length) {
  switch (type) {
    case WStype_CONNECTED:
      Serial.println("Backend: WebSocket connected, authenticating...");
      wsAuthed = false;
      sendLine(String("AUTH:") + DEVICE_TOKEN);
      break;
    case WStype_DISCONNECTED:
      if (wsAuthed || ws.isConnected()) Serial.println("Backend: disconnected");
      wsAuthed = false;
      break;
    case WStype_TEXT: {
      char buf[64];
      size_t n = length < sizeof(buf) - 1 ? length : sizeof(buf) - 1;
      memcpy(buf, payload, n);
      buf[n] = '\0';
      handleCommand(buf);
      break;
    }
    default:
      break;
  }
}

// ---------------- Wi-Fi ----------------
void startWifi() {
  WiFi.mode(WIFI_STA);
  WiFi.persistent(false);
  WiFi.setAutoReconnect(true);
  Serial.printf("Wi-Fi: connecting to \"%s\"...\n", WIFI_SSID);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
}

void checkWifi() {
  static bool wasUp = false;
  static unsigned long lastTry = 0;
  bool up = (WiFi.status() == WL_CONNECTED);
  if (up && !wasUp) {
    Serial.print("Wi-Fi: connected, IP ");
    Serial.print(WiFi.localIP());
    Serial.printf(", signal %d dBm\n", WiFi.RSSI());
  } else if (!up && wasUp) {
    Serial.println("Wi-Fi: connection lost");
    wsAuthed = false;
  }
  wasUp = up;
  if (!up && millis() - lastTry >= WIFI_RETRY_MS) {
    lastTry = millis();
    Serial.println("Wi-Fi: retrying...");
    WiFi.disconnect();
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  }
}

// ---------------- RFID ----------------
void uidToHex(char *out) {
  const char hex[] = "0123456789ABCDEF";
  byte n = rfid.uid.size;
  if (n > 10) n = 10;
  for (byte i = 0; i < n; i++) {
    out[i * 2]     = hex[rfid.uid.uidByte[i] >> 4];
    out[i * 2 + 1] = hex[rfid.uid.uidByte[i] & 0x0F];
  }
  out[n * 2] = '\0';
}

void readCard() {
  if (waiting) return;                                   // one scan at a time
  if (!rfid.PICC_IsNewCardPresent()) return;
  if (!rfid.PICC_ReadCardSerial()) return;

  char uid[21];
  uidToHex(uid);
  rfid.PICC_HaltA();                                     // card is silent until it leaves the field
  rfid.PCD_StopCrypto1();

  unsigned long now = millis();
  bool repeat = (strcmp(uid, lastUid) == 0 && now - lastScanAt < REPEAT_GUARD_MS);
  strcpy(lastUid, uid);
  lastScanAt = now;                                      // holding a card there keeps extending the guard
  if (repeat) return;                                    // duplicate read of the same card
  if (gateOpen) { Serial.printf("Card %s ignored: gate already open\n", uid); return; }

  Serial.printf("Card UID: %s\n", uid);

  if (!online()) {                                       // fail-secure
    Serial.println("Backend unreachable -> access DENIED");
    feedbackDenied("Backend offline");
    return;
  }

  strcpy(pendingUid, uid);
  sendLine(String("SCAN:") + uid);
  waiting = true;
  scanSentAt = now;
}

void checkResponseTimeout() {
  if (waiting && millis() - scanSentAt > RESPONSE_TIMEOUT_MS) {
    waiting = false;
    Serial.println("No answer from backend -> access DENIED");
    feedbackTimeout();
    sendLine(String("TIMEOUT:") + pendingUid);
  }
}

// The MFRC522 occasionally stops responding (loose wire, power dip).
// Re-initialise it if its version register reads 0x00 or 0xFF.
void checkReader() {
  if (waiting || millis() - lastReaderCheck < READER_CHECK_MS) return;
  lastReaderCheck = millis();
  byte v = rfid.PCD_ReadRegister(MFRC522::VersionReg);
  if (v == 0x00 || v == 0xFF) {
    Serial.println("RFID reader not responding, re-initialising");
    sendLine("INFO:RFID reader not responding, re-initialising");
    rfid.PCD_Init();
  }
}

// ---------------- setup / loop ----------------
void setup() {
  Serial.begin(115200);
  Serial.println();
  Serial.println("ESP32 smart gate starting...");

  feedbackBegin();

  // Tested configuration - keep this order and these values
  SPI.begin(18, 19, 23, 5);               // SCK=18, MISO=19, MOSI=23, SS=5
  rfid.PCD_Init();

  gateServo.setPeriodHertz(50);
  gateServo.attach(SERVO_PIN, 500, 2400);
  gateServo.write(ANGLE_CLOSED);                         // start closed (fail-secure)

  delay(50);
  byte v = rfid.PCD_ReadRegister(MFRC522::VersionReg);
  if (v == 0x00 || v == 0xFF) Serial.println("RFID reader NOT found - check wiring");
  else Serial.printf("RFID reader OK, version 0x%02X\n", v);

  startWifi();

  ws.begin(SERVER_HOST, SERVER_PORT, SERVER_PATH);
  ws.onEvent(onWsEvent);
  ws.setReconnectInterval(3000);                         // reconnect to the backend every 3 s
  ws.enableHeartbeat(15000, 3000, 2);                    // detect a dead link in ~21 s

  Serial.println("System ready! Scan your RFID card...");
}

void loop() {
  ws.loop();                                             // keep processing network messages
  checkWifi();
  readCard();                                            // new card -> SCAN:<UID>
  checkResponseTimeout();                                // no answer -> deny
  if (gateOpen && millis() - openedAt >= OPEN_TIME_MS) closeGate();   // non-blocking auto-close
  feedbackUpdate();
  checkReader();
}
