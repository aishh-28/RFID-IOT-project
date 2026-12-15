# IoT-Based Smart Access Control System with Real-Time Monitoring

An RFID smart gate. An **Arduino Uno** reads a card with an **MFRC522** reader and sends the
card's UID over the USB cable to a **Node.js** server on your laptop. The server checks the UID
in a **SQLite** database and replies `ALLOW` or `DENY`. The Arduino then opens the **SG90 servo**
gate (or keeps it closed) and shows the result with LEDs and a buzzer. A **web dashboard** is used
to register cards, grant or revoke access, view the logs, watch scans live and open or close the gate.

```
RFID card → MFRC522 → Arduino Uno ──USB serial──► Node.js server ⇄ SQLite (gate.db)
                          ▲                             │
                          └──── ALLOW / DENY ◄──────────┘──► Web dashboard (Socket.IO live)
                     servo + LEDs + buzzer
```

No UIDs are stored on the Arduino. If the laptop does not answer within 3 seconds, the gate
**stays closed** (fail-secure).

---

## 1. Project files

```
firmware/
  hardware_test/hardware_test.ino   ← upload FIRST to check your wiring
  gate/gate.ino                     ← the real firmware
server/
  index.js        Express + Socket.IO + serial link + access validation
  db.js           SQLite schema and queries
  auth.js         admin login (scrypt password hash, session tokens)
  hash-password.js, list-ports.js   helper scripts
public/           dashboard (index.html, style.css, app.js)
.env.example      settings template → copy to .env
package.json
report/           project report (LaTeX)
```

---

## 2. Components

| Component | Qty | Notes |
|---|---|---|
| Arduino Uno R3 + USB A–B cable | 1 | |
| MFRC522 RFID reader module (13.56 MHz) | 1 | **3.3 V device** |
| RFID cards / key-fob tags | 2 + 2 | usually come with the reader |
| SG90 servo motor | 1 | |
| Green LED, Red LED | 1 + 1 | |
| 220 Ω resistors | 2 | for LEDs |
| 1 kΩ resistors | 4 | voltage dividers for the reader |
| 2 kΩ resistors | 4 | voltage dividers (or two 1 kΩ in series) |
| Buzzer (active 5 V) | 1 | a passive buzzer also works, see §3.5 |
| 470 µF capacitor | 1 | across servo supply |
| External 5 V supply (1–2 A) | 1 | phone charger + cut USB cable, 4×AA pack, or a breadboard power module |
| Breadboard + jumper wires | 1 + ~30 | |
| Laptop with Node.js | 1 | |

---

## 3. Wiring

> ⚠️ Unplug the USB cable while you wire. Check every connection before powering up.

### 3.1 Pin summary

| Arduino Uno pin | Goes to |
|---|---|
| **D10** | MFRC522 **SDA (SS)** — through divider |
| **D13** | MFRC522 **SCK** — through divider |
| **D11** | MFRC522 **MOSI** — through divider |
| **D12** | MFRC522 **MISO** — direct wire |
| **D9**  | MFRC522 **RST** — through divider |
| **3.3V** | MFRC522 **3.3V / VCC** (never 5 V!) |
| **GND** | MFRC522 GND, LED cathodes, buzzer −, servo GND, external supply GND |
| **D6**  | Servo signal (orange/yellow wire) |
| **D4**  | Green LED (+) through 220 Ω |
| **D5**  | Red LED (+) through 220 Ω |
| **D3**  | Buzzer (+) |
| — | MFRC522 **IRQ**: leave unconnected |

### 3.2 MFRC522 RFID reader (with voltage dividers)

The MFRC522 runs on **3.3 V**, but the Uno's pins output **5 V**. As your report explains, the 4
signals *going into* the reader (SDA, SCK, MOSI, RST) should be reduced to ≈3.3 V with a resistor
divider. Build this for **each** of the four:

```
Arduino pin ──[ 1 kΩ ]──┬────────► MFRC522 pin
                        │
                     [ 2 kΩ ]
                        │
                       GND          5 V × 2k/(1k+2k) ≈ 3.3 V
```

| Arduino | via divider? | MFRC522 |
|---|---|---|
| D10 | yes (1k + 2k) | SDA |
| D13 | yes (1k + 2k) | SCK |
| D11 | yes (1k + 2k) | MOSI |
| D9  | yes (1k + 2k) | RST |
| D12 | **no**, direct wire | MISO (reader → Arduino; 3.3 V is read as HIGH) |
| 3.3V | direct | 3.3V |
| GND | direct | GND |

> If you have no 2 kΩ resistors, put two 1 kΩ in series. Many hobby builds wire the reader directly
> without dividers and it usually works, but that is outside the chip's rating. Use the dividers if you can.

### 3.3 SG90 servo (gate)

| Servo wire | Connect to |
|---|---|
| Orange / yellow (signal) | Arduino **D6** |
| Red (+5 V) | **External 5 V supply +** |
| Brown / black (GND) | **External supply −** *and* **Arduino GND** |

- **Common ground is required.** Join the external supply's GND to the Arduino's GND, or the servo
  will twitch randomly.
- Put the **470 µF capacitor** across the servo supply: long leg (+) to 5 V, short leg / stripe (−) to GND.
- Don't power the servo from the Arduino's 3.3 V pin, ever. The Arduino 5 V pin is only OK for a quick
  bench test with no load. If the Arduino resets or the reader stops working when the servo moves,
  you need the external supply.

### 3.4 LEDs

```
D4 ──[220 Ω]──►|── GND     Green LED  (long leg = + toward resistor, short leg to GND)
D5 ──[220 Ω]──►|── GND     Red LED
```

### 3.5 Buzzer

```
D3 ──── (+) Buzzer (−) ──── GND
```
- **Active buzzer** (beeps by itself on 5 V, usually sealed bottom/sticker on top): keep
  `BUZZER_IS_ACTIVE = true` in both sketches (the default).
- **Passive buzzer** (open bottom, green PCB visible): set `BUZZER_IS_ACTIVE = false`.

### 3.6 Complete connection diagram

```
                              ARDUINO UNO
                       ┌──────────────────────┐
  Buzzer (+) ◄─────────┤ D3              D10  ├──[1k]─┬──► MFRC522 SDA
  Green LED ◄──[220Ω]──┤ D4                   │      [2k]─GND
  Red LED   ◄──[220Ω]──┤ D5              D13  ├──[1k]─┬──► MFRC522 SCK
  Servo signal ◄───────┤ D6                   │      [2k]─GND
                       │                 D11  ├──[1k]─┬──► MFRC522 MOSI
                       │                      │      [2k]─GND
                       │                 D9   ├──[1k]─┬──► MFRC522 RST
                       │                      │      [2k]─GND
                       │                 D12  ├◄────────── MFRC522 MISO (direct)
                       │                 3.3V ├──────────► MFRC522 3.3V
  GND rail ◄───────────┤ GND             GND  ├──────────► MFRC522 GND
                       └──────────┬───────────┘
                                  │ USB cable → laptop (power + serial)

  GND rail: LED short legs, buzzer (−), MFRC522 GND, servo brown, external supply (−)

  External 5 V (+) ──┬──────────► Servo red
                     ═ 470 µF (+ leg here)
  External 5 V (−) ──┴──────────► Servo brown ──► GND rail  ← common ground with Arduino
```

Tip: use the breadboard's two side rails as a **3.3 V rail** (reader only) and a **GND rail**
(everything). Keep the servo's +5 V on its own separate rail.

---

## 4. Upload the Arduino code

1. Install **Arduino IDE 2.x** from https://www.arduino.cc/en/software
2. Install the RFID library: *Tools → Manage Libraries…* → search **MFRC522** → install
   **"MFRC522" by GithubCommunity** (1.4.x). `SPI` and `Servo` are built in.
3. Plug in the Arduino. Select *Tools → Board → Arduino Uno* and *Tools → Port → COMx* (the one that
   says *Arduino Uno*; clones may show as *USB-SERIAL CH340*, so install the CH340 driver if no port appears).

### Step A: test the wiring
4. Open `firmware/hardware_test/hardware_test.ino` → **Upload**.
5. Open *Tools → Serial Monitor* at **9600 baud**. You should see:
   ```
   MFRC522 version register: 0x92   -> OK
   Green LED... Red LED... Buzzer... Servo 0 -> 90 -> 0...
   Now tap a card or tag on the reader.
   Card UID: A3B2910F   type: MIFARE 1KB
   ```
   Tap each card/tag and **write down the UIDs**. If the version is `0x0` or `0xFF`, the reader is
   miswired (see §8).

### Step B: upload the real firmware
6. Open `firmware/gate/gate.ino` → **Upload**.
7. Optional check without the server: in Serial Monitor (9600 baud, line ending **"Newline"**) tap a
   card. You'll see `SCAN:A3B2910F`. Type `ALLOW` within 3 s and the gate opens, then closes after 5 s.
   Do nothing and you get two beeps plus the red LED (timeout, gate stays closed). `OPEN` / `CLOSE` also work.
8. **Close the Serial Monitor** (and preferably the Arduino IDE). Only one program can use the COM port,
   and the Node.js server needs it.

Settings you can change at the top of `gate.ino`:

| Constant | Default | Meaning |
|---|---|---|
| `ANGLE_CLOSED` / `ANGLE_OPEN` | 0 / 90 | servo angles of the gate arm |
| `OPEN_TIME_MS` | 5000 | auto-close delay |
| `RESPONSE_TIMEOUT_MS` | 3000 | how long to wait for the server's answer |
| `REPEAT_GUARD_MS` | 1500 | ignore the same card re-read within this time |
| `BUZZER_IS_ACTIVE` | true | active vs passive buzzer |

---

## 5. Run the server and dashboard

1. Install **Node.js LTS** (v20.12 or newer) from https://nodejs.org
2. Open a terminal in the project folder and install the packages:
   ```
   npm install
   ```
3. Create your settings file:
   ```
   copy .env.example .env        (Windows)
   cp .env.example .env          (macOS/Linux)
   ```
   - `SERIAL_PATH=auto` finds the Arduino automatically. If it doesn't, run `npm run ports` and put the
     port in `.env`, e.g. `SERIAL_PATH=COM5`.
   - **Set your admin password**:
     ```
     npm run hash-password -- "MyStrongPassword"
     ```
     Paste the printed `ADMIN_PASSWORD_HASH=...` line into `.env` and delete the `ADMIN_PASSWORD=` line.
     (If you leave it, the login is `admin` / `admin123`.)
4. Start the server (Arduino plugged in, Serial Monitor closed):
   ```
   npm start
   ```
   Expected output:
   ```
   [http] Dashboard: http://127.0.0.1:3000
   [serial] Opened COM5 at 9600 baud, waiting for READY...
   [arduino] RFID reader OK, version 0x92
   [serial] Arduino ready on COM5
   ```
5. Open **http://localhost:3000** in a browser and log in.

> To open the dashboard from a phone on the same Wi-Fi, set `HOST=0.0.0.0` in `.env`, restart, and open
> `http://<laptop-IP>:3000` (find the IP with `ipconfig`). Allow Node.js through the Windows firewall when asked.

---

## 6. Using the system

1. **Register a card:** tap a new card on the reader. It is denied, and appears in **Live scans** as
   *Unregistered card* with a **Register** button. Click it, type the holder's name, then click **Add**.
   (You can also type the UID by hand.)
2. **Tap the card again:** green LED, short beep, the gate opens and auto-closes after 5 s. The scan shows
   live on the dashboard and in **Access history**.
3. **Revoke / Grant:** click **Revoke** next to a card. The next tap is denied (red LED, long beep) with
   *Access revoked*. No re-upload of the Arduino code is needed.
4. **Rename / Delete** cards from the same table. Past log entries are kept.
5. **Open gate / Close gate** buttons control the gate manually (logged as *Manual open/close*).
6. **Access history:** filter by result, UID/name and date range.
7. The top bar shows **Arduino connected/disconnected** and **Gate open/closed** live.

Feedback at the gate:

| Event | Green LED | Red LED | Buzzer | Gate |
|---|---|---|---|---|
| Authorised card / manual open | on while open | – | 1 short beep | opens, closes after 5 s |
| Unregistered or revoked card | – | 1 s | 1 long beep | stays closed |
| Server not answering (3 s) | – | 1 s | 2 short beeps | stays closed |
| Power-on | both blink + beep | | | closed |

Data is stored in `gate.db` in the project folder and survives restarts. Back it up by copying that file
while the server is stopped.

---

## 7. Test checklist (Table "Sample system test cases" in the report)

| ID | Do this | Expected |
|---|---|---|
| T1 | Tap a registered, authorised card | Gate opens, green LED, log GRANTED |
| T2 | Revoke it, tap again | Stays closed, red LED, log DENIED (Access revoked) |
| T3 | Tap an unknown card | DENIED (Unregistered card) |
| T4 | Wait after T1 | Gate closes after 5 s |
| T5 | Stop the server (Ctrl+C), tap a card | 2 beeps + red LED, gate stays closed |
| T6 | Unplug USB while the server runs | Dashboard shows *disconnected*; reconnects within ~3 s after re-plugging |
| T7 | Restart the server | Cards and logs are still there |
| T8 | Register the same UID twice | Error "already registered" |

---

## 8. Troubleshooting

| Problem | Fix |
|---|---|
| `MFRC522 version 0x0 / 0xFF`, cards never read | Check SDA→D10, SCK→D13, MOSI→D11, MISO→D12, RST→D9, VCC on **3.3V**, GND. Check the divider resistors' values and that the module's header pins are soldered. |
| Upload fails "port busy / access denied" | Stop the Node server (`Ctrl+C`) and close other Serial Monitors, then upload. |
| Server says `Cannot open COMx ... Access denied` | The Arduino IDE Serial Monitor is open. Close it. |
| Server says `No Arduino found` | Run `npm run ports`, set `SERIAL_PATH=COMx` in `.env`. Install the CH340 driver for clone boards. |
| Servo jitters / Arduino resets when gate moves | Power the servo from the external 5 V supply, connect **common GND**, add the 470 µF capacitor. |
| Gate opens the wrong way / not far enough | Change `ANGLE_OPEN` / `ANGLE_CLOSED` in `gate.ino`. |
| Buzzer is silent or just clicks | Switch `BUZZER_IS_ACTIVE` (true ↔ false). Check polarity. |
| LED doesn't light | LED reversed: the long leg goes toward the resistor/pin. |
| Every card times out (2 beeps) | The server isn't running or isn't connected. Check the terminal for `Arduino ready`. |
| `npm install` fails building better-sqlite3 / serialport | Use the Node.js **LTS** version. Delete `node_modules`, run `npm install` again. |
| Forgot the admin password | Generate a new hash with `npm run hash-password -- "new"` and update `.env`. |

---

## 9. Serial protocol (9600 baud, 8N1, one message per line ending in `\n`)

| Direction | Message | Meaning |
|---|---|---|
| Arduino → PC | `READY` | firmware started |
| Arduino → PC | `SCAN:A3B2910F` | card read |
| Arduino → PC | `TIMEOUT:A3B2910F` | no answer for that scan within 3 s (logged as *Timeout*) |
| Arduino → PC | `GATE:OPEN` / `GATE:CLOSED` | gate state changed |
| Arduino → PC | `PONG` | reply to `PING` |
| Arduino → PC | `INFO:<text>` | diagnostic message (printed in the server terminal) |
| PC → Arduino | `ALLOW` / `DENY` | decision for the pending scan (ignored if not waiting) |
| PC → Arduino | `OPEN` / `CLOSE` | manual gate control |
| PC → Arduino | `PING` | heartbeat, sent every 5 s |
| PC → Arduino | `STATUS` | asks for current gate state |

## 10. REST API (all except login need `Authorization: Bearer <token>`)

| Method & path | Description |
|---|---|
| `POST /api/login` | `{username, password}` → `{token}` |
| `POST /api/logout` | end session |
| `GET /api/status` | `{connected, port, gate}` |
| `GET /api/cards?q=` | list / search cards |
| `POST /api/cards` | `{uid, holder_name, is_authorized}` register |
| `PATCH /api/cards/:id` | `{holder_name?, is_authorized?}` |
| `DELETE /api/cards/:id` | delete card |
| `GET /api/logs?status=&uid=&from=&to=&page=&limit=` | access history |
| `POST /api/gate/open`, `POST /api/gate/close` | manual control |

Socket.IO events pushed to the dashboard: `scan`, `gate`, `device`, `cards_changed`.

---

## Security note

Basic MIFARE card UIDs are not secret and can be cloned, so this prototype is meant for education and
low-security use (see *Scope and Limits* in the report). Keep `HOST=127.0.0.1` unless you need phone
access, and use a strong admin password.
