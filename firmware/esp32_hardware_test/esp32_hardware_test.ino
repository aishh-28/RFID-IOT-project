/*
 * ESP32 hardware test - the exact sketch that was tested and works.
 * Upload this FIRST to check the wiring. It does not use Wi-Fi.
 *
 *   RC522 -> ESP32 : SDA/SS=GPIO5  SCK=GPIO18  MOSI=GPIO23  MISO=GPIO19  RST=GPIO22  3.3V=3V3  GND=GND  IRQ=not connected
 *   Servo          : signal=GPIO13, power from an external 5 V source, common GND
 *
 * Tap a card: its UID is printed and the servo opens to 90 degrees for 3 s.
 * (This sketch uses delay() - the real firmware in ../esp32_gate does not.)
 */
#include <SPI.h>
#include <MFRC522.h>
#include <ESP32Servo.h>

#define SS_PIN 5
#define RST_PIN 22
#define SERVO_PIN 13

MFRC522 rfid(SS_PIN, RST_PIN);
Servo gateServo;

void setup() {
  Serial.begin(115200);

  SPI.begin(18, 19, 23, 5);
  rfid.PCD_Init();

  gateServo.setPeriodHertz(50);
  gateServo.attach(SERVO_PIN, 500, 2400);
  gateServo.write(0);

  Serial.println("System ready!");
  Serial.println("Scan your RFID card...");
}

void loop() {
  if (!rfid.PICC_IsNewCardPresent())
    return;

  if (!rfid.PICC_ReadCardSerial())
    return;

  Serial.print("Card UID: ");

  for (byte i = 0; i < rfid.uid.size; i++) {
    if (rfid.uid.uidByte[i] < 0x10)
      Serial.print("0");

    Serial.print(rfid.uid.uidByte[i], HEX);
    Serial.print(" ");
  }

  Serial.println();

  rfid.PICC_HaltA();
  rfid.PCD_StopCrypto1();

  Serial.println("Opening gate...");
  gateServo.write(90);

  delay(3000);

  gateServo.write(0);
  Serial.println("Gate closed");
}
