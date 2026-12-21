/*
 * IoT-Based Smart Access Control System with Real-Time Monitoring
 * Arduino Uno firmware  (reader + actuator node)
 *
 * The Arduino does NOT store any authorised UIDs. It only:
 *   1. reads a card UID with the MFRC522 and sends   "SCAN:<UID>\n"  to the laptop
 *   2. waits for the laptop's decision               "ALLOW\n" or "DENY\n"
 *   3. drives the servo gate, LEDs and buzzer
 * If the laptop does not answer within RESPONSE_TIMEOUT_MS the gate stays
 * CLOSED (fail-secure).
 *
 * Serial: 9600 baud, 8N1, newline-terminated ASCII lines.
 *
 *   Arduino -> PC : READY | SCAN:<UID> | TIMEOUT:<UID> | GATE:OPEN | GATE:CLOSED | PONG | INFO:<text>
 *   PC -> Arduino : ALLOW | DENY | OPEN | CLOSE | PING | STATUS
 *
 * Tip: you can test the board without the backend from the Arduino IDE
 * Serial Monitor (9600 baud, line ending "Newline"): tap a card, then type
 * ALLOW or DENY within 3 seconds. Typing OPEN / CLOSE moves the gate.
 *
 * Wiring (see README.md):
 *   MFRC522  SDA->D10  SCK->D13  MOSI->D11  MISO->D12  RST->D9  3.3V->3.3V  GND->GND
 *   Servo signal->D6   Green LED->D4   Red LED->D5   Buzzer->D3
 *   The MFRC522 is wired DIRECTLY to the Uno (no voltage dividers) - this
 *   wiring was tested and works; see README section 3.2 for the note on 5 V logic.
 *
 * Library needed: "MFRC522" by GithubCommunity (miguelbalboa)  -> Library Manager
 */

#include <SPI.h>
#include <MFRC522.h>
#include <Servo.h>

// ---------------- Pins ----------------
const byte SS_PIN    = 10;
const byte RST_PIN   = 9;
const byte SERVO_PIN = 6;
const byte LED_GREEN = 4;
const byte LED_RED   = 5;
const byte BUZZER    = 3;

// Set to true for an ACTIVE buzzer (beeps by itself when given 5 V, usually
// has a sticker on top / sealed bottom). Set to false for a PASSIVE buzzer
// (needs a tone signal, open bottom with a green PCB visible).
const bool BUZZER_IS_ACTIVE = true;

// ---------------- Settings ----------------
const int  ANGLE_CLOSED = 0;     // servo angle when gate is closed
const int  ANGLE_OPEN   = 90;    // servo angle when gate is open

const unsigned long OPEN_TIME_MS        = 5000;  // auto-close after 5 s
const unsigned long RESPONSE_TIMEOUT_MS = 3000;  // wait for ALLOW / DENY
const unsigned long REPEAT_GUARD_MS     = 1500;  // ignore same card again for 1.5 s
const unsigned long RED_LED_MS          = 1000;  // how long red LED stays on
const unsigned long READER_CHECK_MS     = 5000;  // MFRC522 health check period

// ---------------- Objects / state ----------------
MFRC522 rfid(SS_PIN, RST_PIN);
Servo   gate;

char  inLine[33];                 // incoming command buffer
byte  inLen = 0;

bool  gateOpen = false;
unsigned long openedAt = 0;

bool  waiting = false;            // waiting for ALLOW / DENY
unsigned long scanSentAt = 0;
char  pendingUid[21] = "";

char  lastUid[21] = "";
unsigned long lastScanAt = 0;

bool  redOn = false;
unsigned long redOnAt = 0;

unsigned long lastReaderCheck = 0;

// ---- non-blocking buzzer pattern ----
byte  beepsLeft = 0;
unsigned int beepOnMs = 0, beepOffMs = 0;
bool  buzzerOn = false;
unsigned long buzzerAt = 0;

void buzzerWrite(bool on) {
  if (BUZZER_IS_ACTIVE) {
    digitalWrite(BUZZER, on ? HIGH : LOW);
  } else {
    if (on) tone(BUZZER, 2000);
    else    noTone(BUZZER);
  }
}

void startBeeps(byte count, unsigned int onMs, unsigned int offMs) {
  buzzerWrite(false);
  beepsLeft = count;
  beepOnMs  = onMs;
  beepOffMs = offMs;
  buzzerOn  = false;
  buzzerAt  = millis() - offMs;   // first beep starts immediately
}

void updateBuzzer() {
  unsigned long now = millis();
  if (buzzerOn) {
    if (now - buzzerAt >= beepOnMs) { buzzerWrite(false); buzzerOn = false; buzzerAt = now; }
  } else if (beepsLeft > 0 && now - buzzerAt >= beepOffMs) {
    buzzerWrite(true); buzzerOn = true; buzzerAt = now; beepsLeft--;
  }
}

// ---- LEDs ----
void redFlash() {
  digitalWrite(LED_GREEN, LOW);
  digitalWrite(LED_RED, HIGH);
  redOn = true;
  redOnAt = millis();
}

void updateRedLed() {
  if (redOn && millis() - redOnAt >= RED_LED_MS) {
    digitalWrite(LED_RED, LOW);
    redOn = false;
  }
}

// ---- Gate ----
void openGate() {
  gate.write(ANGLE_OPEN);
  openedAt = millis();             // (re)start auto-close timer
  digitalWrite(LED_RED, LOW);
  redOn = false;
  digitalWrite(LED_GREEN, HIGH);
  if (!gateOpen) {
    gateOpen = true;
    Serial.println(F("GATE:OPEN"));
  }
}

void closeGate() {
  gate.write(ANGLE_CLOSED);
  digitalWrite(LED_GREEN, LOW);
  if (gateOpen) {
    gateOpen = false;
    Serial.println(F("GATE:CLOSED"));
  }
}

void reportGate() {
  Serial.println(gateOpen ? F("GATE:OPEN") : F("GATE:CLOSED"));
}

// ---- Commands from the backend ----
void handleCommand(const char *cmd) {
  if (strcmp(cmd, "ALLOW") == 0) {
    // Only act on a decision we are actually waiting for. A late ALLOW that
    // arrives after the timeout is ignored, so the gate never opens by itself.
    if (waiting) {
      waiting = false;
      startBeeps(1, 150, 0);
      openGate();
    }
  } else if (strcmp(cmd, "DENY") == 0) {
    if (waiting) {
      waiting = false;
      redFlash();
      startBeeps(1, 600, 0);
    }
  } else if (strcmp(cmd, "OPEN") == 0) {        // manual open from dashboard
    startBeeps(1, 100, 0);
    openGate();
  } else if (strcmp(cmd, "CLOSE") == 0) {       // manual close from dashboard
    closeGate();
  } else if (strcmp(cmd, "PING") == 0) {
    Serial.println(F("PONG"));
  } else if (strcmp(cmd, "STATUS") == 0) {
    reportGate();
  }
  // anything else is ignored
}

void readSerial() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\n') {
      inLine[inLen] = '\0';
      // trim trailing spaces
      while (inLen > 0 && inLine[inLen - 1] == ' ') inLine[--inLen] = '\0';
      if (inLen > 0) handleCommand(inLine);
      inLen = 0;
    } else if (c != '\r' && inLen < sizeof(inLine) - 1) {
      inLine[inLen++] = toupper(c);
    }
  }
}

// ---- RFID ----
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
  if (waiting) return;                                  // one scan at a time
  if (!rfid.PICC_IsNewCardPresent()) return;
  if (!rfid.PICC_ReadCardSerial()) return;

  char uid[21];
  uidToHex(uid);
  rfid.PICC_HaltA();
  rfid.PCD_StopCrypto1();

  unsigned long now = millis();
  if (strcmp(uid, lastUid) == 0 && now - lastScanAt < REPEAT_GUARD_MS) return;

  strcpy(lastUid, uid);
  lastScanAt = now;
  strcpy(pendingUid, uid);

  Serial.print(F("SCAN:"));
  Serial.println(uid);
  waiting = true;
  scanSentAt = now;
}

void checkResponseTimeout() {
  if (waiting && millis() - scanSentAt > RESPONSE_TIMEOUT_MS) {
    waiting = false;
    redFlash();                 // fail-secure: gate stays closed
    startBeeps(2, 150, 150);    // two short beeps = "no answer"
    Serial.print(F("TIMEOUT:"));
    Serial.println(pendingUid);
  }
}

// The MFRC522 occasionally stops responding (loose wire, power dip).
// Re-initialise it if its version register reads as 0x00 or 0xFF.
void checkReader() {
  if (waiting || millis() - lastReaderCheck < READER_CHECK_MS) return;
  lastReaderCheck = millis();
  byte v = rfid.PCD_ReadRegister(MFRC522::VersionReg);
  if (v == 0x00 || v == 0xFF) {
    Serial.println(F("INFO:RFID reader not responding, re-initialising"));
    rfid.PCD_Init();
  }
}

void setup() {
  pinMode(LED_GREEN, OUTPUT);
  pinMode(LED_RED, OUTPUT);
  pinMode(BUZZER, OUTPUT);
  digitalWrite(LED_GREEN, LOW);
  digitalWrite(LED_RED, LOW);
  buzzerWrite(false);

  Serial.begin(9600);

  gate.attach(SERVO_PIN);
  gate.write(ANGLE_CLOSED);       // start closed (fail-secure)

  SPI.begin();
  rfid.PCD_Init();
  delay(50);

  byte v = rfid.PCD_ReadRegister(MFRC522::VersionReg);
  if (v == 0x00 || v == 0xFF) {
    Serial.println(F("INFO:RFID reader NOT found - check wiring"));
  } else {
    Serial.print(F("INFO:RFID reader OK, version 0x"));
    Serial.println(v, HEX);
  }

  // short power-on self test: both LEDs + one beep
  digitalWrite(LED_GREEN, HIGH);
  digitalWrite(LED_RED, HIGH);
  buzzerWrite(true);
  delay(150);
  buzzerWrite(false);
  delay(250);
  digitalWrite(LED_GREEN, LOW);
  digitalWrite(LED_RED, LOW);

  Serial.println(F("READY"));
}

void loop() {
  readSerial();                 // 1. commands from backend
  readCard();                   // 2. new card -> SCAN:<UID>
  checkResponseTimeout();       // 3. no answer -> deny
  if (gateOpen && millis() - openedAt >= OPEN_TIME_MS) closeGate();  // 4. auto-close
  updateRedLed();
  updateBuzzer();
  checkReader();
}
