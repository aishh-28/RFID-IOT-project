/*
 * Hardware test sketch - upload this FIRST to check your wiring.
 * It does not need the laptop backend.
 *
 * Open Serial Monitor at 9600 baud. On start it:
 *   - checks the MFRC522 is detected
 *   - blinks green LED, red LED, beeps the buzzer
 *   - swings the servo 0 -> 90 -> 0
 * Then tap any card/tag: its UID is printed, green LED blinks and the servo
 * opens for 2 s. Write the UIDs down - you will register them in the dashboard.
 *
 * Same pins as gate.ino. The MFRC522 is wired directly (no voltage dividers):
 *   SDA->D10  SCK->D13  MOSI->D11  MISO->D12  RST->D9  3.3V->3.3V  GND->GND  IRQ->unconnected
 */

#include <SPI.h>
#include <MFRC522.h>
#include <Servo.h>

const byte SS_PIN = 10, RST_PIN = 9, SERVO_PIN = 6;
const byte LED_GREEN = 4, LED_RED = 5, BUZZER = 3;
const bool BUZZER_IS_ACTIVE = true;   // false for a passive buzzer

MFRC522 rfid(SS_PIN, RST_PIN);
Servo gate;

void beep(int ms) {
  if (BUZZER_IS_ACTIVE) { digitalWrite(BUZZER, HIGH); delay(ms); digitalWrite(BUZZER, LOW); }
  else                  { tone(BUZZER, 2000, ms); delay(ms); }
}

void setup() {
  Serial.begin(9600);
  pinMode(LED_GREEN, OUTPUT);
  pinMode(LED_RED, OUTPUT);
  pinMode(BUZZER, OUTPUT);

  SPI.begin();
  rfid.PCD_Init();
  delay(50);

  Serial.println(F("=== Hardware test ==="));
  byte v = rfid.PCD_ReadRegister(MFRC522::VersionReg);
  Serial.print(F("MFRC522 version register: 0x"));
  Serial.println(v, HEX);
  if (v == 0x00 || v == 0xFF) Serial.println(F("  -> NOT detected! Check SDA/SCK/MOSI/MISO/RST, 3.3V and GND."));
  else                        Serial.println(F("  -> OK (0x91 or 0x92 is a genuine chip, 0x88/0xB2 are clones - also fine)"));

  Serial.println(F("Green LED..."));  digitalWrite(LED_GREEN, HIGH); delay(500); digitalWrite(LED_GREEN, LOW);
  Serial.println(F("Red LED..."));    digitalWrite(LED_RED, HIGH);   delay(500); digitalWrite(LED_RED, LOW);
  Serial.println(F("Buzzer..."));     beep(200);

  Serial.println(F("Servo 0 -> 90 -> 0..."));
  gate.attach(SERVO_PIN);
  gate.write(0);  delay(700);
  gate.write(90); delay(700);
  gate.write(0);  delay(700);

  Serial.println(F("Now tap a card or tag on the reader."));
}

void loop() {
  if (!rfid.PICC_IsNewCardPresent() || !rfid.PICC_ReadCardSerial()) return;

  Serial.print(F("Card UID: "));
  for (byte i = 0; i < rfid.uid.size; i++) {
    if (rfid.uid.uidByte[i] < 0x10) Serial.print('0');
    Serial.print(rfid.uid.uidByte[i], HEX);
  }
  Serial.print(F("   type: "));
  Serial.println(rfid.PICC_GetTypeName(rfid.PICC_GetType(rfid.uid.sak)));

  rfid.PICC_HaltA();
  rfid.PCD_StopCrypto1();

  digitalWrite(LED_GREEN, HIGH);
  beep(100);
  gate.write(90);
  delay(2000);
  gate.write(0);
  digitalWrite(LED_GREEN, LOW);
}
