# IoT-Based Smart Access Control System with Real-Time Monitoring

An RFID smart gate. An **ESP32** reads a card with an **MFRC522 (RC522)** reader and sends the card's
UID over **Wi-Fi** to a **Node.js** server running on your laptop. The server checks the UID in a
**SQLite** database and answers `ALLOW` or `DENY`. The ESP32 then opens the **SG90 servo** gate (or keeps
it closed). A **web dashboard** is used to register cards, grant or revoke access, view the logs, watch
scans live and open or close the gate.

```
RFID card → MFRC522 → ESP32 ──Wi-Fi WebSocket (/device)──► Node.js server ⇄ SQLite (gate.db)
                        ▲                                       │
                        └────── ALLOW / DENY / OPEN / CLOSE ◄───┘──► Web dashboard (REST + Socket.IO)
                   servo (GPIO13)
```

No UIDs are stored on the ESP32. If the server cannot be reached, or does not answer within 3 seconds,
the gate **stays closed** (fail-secure). The laptop is no longer a USB serial bridge: it is only the
server on the same Wi-Fi network.

> The old Arduino Uno + USB-serial version is kept for reference in `legacy_uno_serial/`
> (the project report still describes that version).

---

## 1. What changed from the Arduino Uno version

| Area | Before | Now |
|---|---|---|
| Microcontroller | Arduino Uno (5 V) | **ESP32 DevKit** (3.3 V logic, Wi-Fi) |
| Link to backend | USB serial, `serialport` | **WebSocket over Wi-Fi** (`ws`), path `/device` |
| Device authentication | none (cable) | **`DEVICE_TOKEN`** secret sent on connect |
| Gate state | assumed | **reported by the ESP32** (acknowledged); *unknown* when offline |
| Manual open/close | fire and forget | succeeds only when the ESP32 **confirms** it (else error 504) |
| Gate timing | `millis()` on Uno, 5 s | `millis()` on ESP32, **3 s**, never blocks the network loop |
| Server address | `127.0.0.1` | `0.0.0.0` (so the ESP32 can reach it) |
| Dashboard | Arduino status | ESP32 status + IP, toasts, "scan card to fill UID", mobile layout |

Unchanged: the SQLite schema, the REST API for cards and logs, the admin login, the card/log pages.

---

## 2. Project files

```
firmware/
  esp32_hardware_test/esp32_hardware_test.ino   ← upload FIRST (your tested sketch)
  esp32_gate/
    esp32_gate.ino        the real firmware
    config.example.h      copy to config.h: Wi-Fi, server IP, device token
    feedback.h            green LED, red LED, buzzer (LCD hook, not connected)
server/
  index.js        Express + Socket.IO + ESP32 WebSocket + access validation
  db.js           SQLite schema and queries
  auth.js         admin login (scrypt password hash, session tokens)
  fake-esp32.js   software simulation of the ESP32 (for testing without hardware)
  gen-device-token.js, hash-password.js   helper scripts
  tests/e2e.test.js   automated end-to-end test (uses the simulated ESP32)
public/           dashboard (index.html, style.css, app.js)
.env.example      server settings template → copy to .env
legacy_uno_serial/  old Arduino Uno + serial version (reference only)
report/           project report (LaTeX)
```

---

## 3. Components

| Component | Qty | Notes |
|---|---|---|
| ESP32 DevKit + USB cable | 1 | 3.3 V logic |
| MFRC522 (RC522) RFID reader, 13.56 MHz | 1 | **3.3 V device** |
| RFID cards / key-fob tags | 2 + 2 | |
| SG90 servo motor | 1 | needs 5 V |
| 5 V supply for the servo | 1 | **temporary:** the 5 V pin of an Arduino Uno powered over USB. Later: a proper external 5 V / 1–2 A supply |
| Breadboard + jumper wires | 1 + ~20 | |
| Laptop with Node.js, on the same Wi-Fi as the ESP32 | 1 | |
| Green LED, red LED | 1 + 1 | with 220 Ω resistors |
| Active buzzer | 1 | see §4.3 (transistor if it is weak) |
| *(later)* LCD | | not connected yet, see §9 |

---

## 4. Wiring (confirmed working)

> Unplug USB while wiring and check every connection before powering up.

### 4.1 RC522 → ESP32

| RC522 pin | ESP32 pin |
|---|---|
| SDA / SS | **GPIO 5** (D5) |
| SCK | **GPIO 18** (D18) |
| MOSI | **GPIO 23** (D23) |
| MISO | **GPIO 19** (D19) |
| RST | **GPIO 22** (D22) |
| 3.3V | **3V3** |
| GND | **GND** |
| IRQ | not connected |

The RC522 and the ESP32 are both 3.3 V devices, so no voltage divider is needed (unlike the Arduino Uno).

### 4.2 SG90 servo

| Servo wire | Connect to |
|---|---|
| Orange (PWM signal) | ESP32 **GPIO 13** (D13) |
| Red (VCC) | **5 V**: currently the **Arduino Uno 5V pin** (Uno only used as a power source) |
| Brown (GND) | **common GND** |

**Common ground is required.** Join the GND of the ESP32, the RC522, the servo supply and the Uno (use a
GND rail on the breadboard). Without it the servo signal has no reference and the servo twitches.
The Uno runs no program for this project; it only supplies 5 V. When you replace it with an external
5 V supply, connect that supply's **+** to the servo red wire and its **−** to the common GND. Do not
power the servo from the ESP32's 3V3 pin. Adding a 470 µF capacitor across the servo supply helps against
resets and jitter.

### 4.3 Green LED, red LED and buzzer

| Part | ESP32 pin | Wiring |
|---|---|---|
| Green LED (access granted, gate open) | **GPIO 25** (D25) | GPIO 25 → 220 Ω → LED long leg (+); short leg (−) → GND |
| Red LED (denied / no answer) | **GPIO 26** (D26) | GPIO 26 → 220 Ω → LED long leg (+); short leg (−) → GND |
| Buzzer (active) | **GPIO 27** (D27) | GPIO 27 → buzzer **+**; buzzer **−** → GND |

These GPIOs are free outputs (not used by the RC522 or servo, and not boot-strapping pins). The LEDs and
buzzer are enabled in `config.h` (`ENABLE_LEDS`, `ENABLE_BUZZER`, `PIN_LED_GREEN/RED`, `PIN_BUZZER`);
set an `ENABLE_` flag to `0` to switch a part off.

- **Buzzer:** use an *active* buzzer (it sounds by itself when powered; usually sealed with a sticker). A 5 V
  buzzer can be weak or silent from a 3.3 V pin and draws more current than a GPIO should supply. If so, drive
  it with an NPN transistor (for example 2N2222 or BC547): GPIO 27 → 1 kΩ → base, emitter → GND, buzzer **+**
  to 5 V (or 3.3 V), buzzer **−** → collector. A 3.3 V-rated active buzzer can connect directly.
- **LED behaviour:** green is on while the gate is open; red lights for 1 s on a denied card or when the
  backend does not answer. Buzzer: 1 short beep = granted, 1 long beep = denied, 2 short beeps = no answer.

---

## 5. ESP32 firmware

1. Install **Arduino IDE 2.x** and add ESP32 support: *File → Preferences → Additional boards manager URLs*
   → `https://espressif.github.io/arduino-esp32/package_esp32_index.json`, then *Tools → Board → Boards Manager* →
   install **esp32 by Espressif Systems**.
2. *Tools → Manage Libraries…* → install:
   - **MFRC522** by GithubCommunity (miguelbalboa)
   - **ESP32Servo** by Kevin Harrington
   - **WebSockets** by Markus Sattler (Links2004)
3. Select *Tools → Board → ESP32 Dev Module* and the correct *Port*.

### Step A: test the wiring
4. Open `firmware/esp32_hardware_test/esp32_hardware_test.ino` → **Upload**, open Serial Monitor at
   **115200 baud**. Tap a card: you should see `Card UID: A3 B2 91 0F`, and the servo opens for 3 s.
   Write down the UIDs.

### Step B: configure and upload the real firmware
5. In `firmware/esp32_gate/` copy `config.example.h` to **`config.h`** and edit it:
   ```cpp
   #define WIFI_SSID      "YourWiFiName"       // 2.4 GHz network
   #define WIFI_PASSWORD  "YourWiFiPassword"
   #define SERVER_HOST    "192.168.1.50"       // the laptop's IP address
   #define SERVER_PORT    3000
   #define DEVICE_TOKEN   "<same value as DEVICE_TOKEN in the server's .env>"
   ```
   `config.h` is ignored by git, so your Wi-Fi password and token are not committed.
6. Open `firmware/esp32_gate/esp32_gate.ino` → **Upload**. Serial Monitor (115200) should show:
   ```
   RFID reader OK, version 0x92
   Wi-Fi: connected, IP 192.168.1.37, signal -55 dBm
   Backend: WebSocket connected, authenticating...
   Backend: authenticated
   ```

Behaviour: the gate is closed at start-up; a card is sent as `SCAN:<UID>`; `ALLOW` opens the gate for
3 s (non-blocking, so network messages keep being processed) and `DENY` keeps it closed; the same card is
ignored for 1.5 s, and cards are ignored while the gate is open; Wi-Fi and backend reconnect automatically;
if the backend is offline or silent for 3 s the card is denied.

Settings at the top of `esp32_gate.ino`: `ANGLE_CLOSED/ANGLE_OPEN` (0/90), `OPEN_TIME_MS` (3000),
`RESPONSE_TIMEOUT_MS` (3000), `REPEAT_GUARD_MS` (1500), `WIFI_RETRY_MS`.

---

## 6. Server and dashboard

1. Install **Node.js LTS** (v20.12 or newer) from https://nodejs.org
2. In the project folder: `npm install`
3. Create the settings file: `cp .env.example .env` (Windows: `copy .env.example .env`), then:
   - **Device token** (shared secret between server and ESP32):
     ```
     npm run device-token
     ```
     Paste the printed `DEVICE_TOKEN=...` line into `.env` **and** the same value into `config.h`.
     The server refuses the ESP32 if the token is missing, shorter than 16 characters or still the example value.
   - **Admin password**:
     ```
     npm run hash-password -- "MyStrongPassword"
     ```
     Paste the printed `ADMIN_PASSWORD_HASH=...` line into `.env` and delete the `ADMIN_PASSWORD=` line.
     (If you leave it, the login is `admin` / `admin123`, which is only for quick testing.)
4. Start the server: `npm start`. It prints the laptop's addresses, for example:
   ```
   [http] Dashboard:  http://localhost:3000
   [http] ESP32 should connect to: 192.168.1.50 port 3000 (path /device)
   [device] ESP32 connected from 192.168.1.37
   ```
   Use that IP as `SERVER_HOST` in `config.h`.
5. Open **http://localhost:3000** and log in. The top bar shows **ESP32 connected (IP)** and **Gate open/closed**.

> The server listens on `0.0.0.0` so the ESP32 can reach it. Allow Node.js / port 3000 through the laptop
> firewall when asked (Windows: "Private networks"). Use a strong admin password, and do not expose
> port 3000 to the internet. The laptop's IP can change; give it a fixed address (DHCP reservation) or
> update `SERVER_HOST` and re-upload.

---

## 7. Using the dashboard

1. **Register a card:** click **Scan card to fill UID**, tap the new card on the reader. The UID is filled
   in automatically; type a name and press **Add**. (You can also press **Register** next to an unknown scan
   in *Live scans*, or type the UID by hand.)
2. **Tap the card again:** the gate opens, then closes after 3 s. A green notification appears and the scan
   shows in *Live scans* and *Access history*.
3. **Revoke / Grant / Rename / Delete** from the card table. A revoked card is denied (*Access revoked*) on
   the next tap, with no reprogramming. Past log entries are kept after deleting a card.
4. **Open gate / Close gate** work only while the ESP32 is connected, and report success only after the
   ESP32 confirms the new state.
5. **Access history** can be filtered by result, UID / name and date.
6. Red notifications appear for denied access and for ESP32 disconnects. Tables scroll sideways on phones.

Data is stored in `gate.db` and survives restarts.

---

## 8. Testing

### 8.1 Automated (no hardware needed)
```
npm test
```
Starts the real server with a temporary database and connects a **simulated ESP32** (`server/fake-esp32.js`).
It checks: login required for admin routes; wrong device token refused; unregistered / registered / revoked /
malformed cards; UID normalisation; duplicate scans logged once; auto-close; manual open/close confirmed by
the device; error 504 when the device does not confirm; offline handling (status *unknown*, error 503) and
reconnection.

### 8.2 Simulated device with the dashboard
With the server running: `npm run fake-device` (or `npm run fake-device -- A3B2910F` to also scan a UID).
Use this to try the whole dashboard before the ESP32 is ready.

### 8.3 Checklist with the real hardware (**needs the physical ESP32; not yet verified**)

The firmware could not be compiled or run in the development environment. Please verify these on the board:

| ID | Do this | Expected |
|---|---|---|
| H1 | Upload the hardware test sketch, tap a card | UID printed, servo opens 3 s |
| H2 | Upload `esp32_gate`, start the server | Serial: Wi-Fi connected, *authenticated*; dashboard: ESP32 connected |
| H3 | Tap an unregistered card | Gate stays closed; dashboard: denied, *Unregistered card* |
| H4 | Register it, tap again | Gate opens, closes after 3 s; *Granted* in the log |
| H5 | Revoke it, tap again | Stays closed, *Access revoked* |
| H6 | Hold a card on the reader | Gate opens once, no repeated triggering |
| H7 | Dashboard **Open gate** / **Close gate** | Gate moves; status follows the ESP32 |
| H8 | Stop the server (Ctrl+C), tap a card | Gate stays closed; dashboard shows ESP32 disconnected after ~20 s |
| H9 | Start the server again | ESP32 reconnects by itself within a few seconds |
| H10 | Switch the Wi-Fi router off and on | ESP32 reconnects to Wi-Fi and the server |
| H11 | Wrong `DEVICE_TOKEN` in `config.h` | Server log: *Rejected connection*; ESP32 never authenticates |
| H12 | Move the servo with the Uno 5 V supply | No resets or jitter (add 470 µF if there are) |
| H13 | Granted card / denied card / backend stopped | Green LED + 1 short beep / red LED 1 s + 1 long beep / red LED + 2 short beeps |

---

## 9. LED, buzzer and LCD

The green LED, red LED and buzzer are wired as in section 4.3 and enabled in `config.h`. The code for them is
in `firmware/esp32_gate/feedback.h` (`feedbackGranted`, `feedbackDenied`, `feedbackTimeout`,
`feedbackGateOpened/Closed`, `feedbackShow`). The **LCD is not connected yet**: to add it later, put your LCD
library calls inside `feedbackShow()`, set `ENABLE_LCD` to `1` and avoid GPIOs 5, 13, 18, 19, 22, 23, 25, 26 and 27.

---

## 9b. Protocol and API

WebSocket `ws://<laptop>:3000/device`, text frames. The first message must be `AUTH:<DEVICE_TOKEN>`
(otherwise the server closes the connection after 5 s).

| Direction | Message | Meaning |
|---|---|---|
| ESP32 → server | `AUTH:<token>` | authenticate (first message) |
| server → ESP32 | `AUTHOK` | accepted |
| ESP32 → server | `READY` | firmware ready |
| ESP32 → server | `SCAN:A3B2910F` | card read |
| server → ESP32 | `ALLOW` / `DENY` | decision (ignored by the ESP32 if it is not waiting) |
| ESP32 → server | `TIMEOUT:A3B2910F` | no answer within 3 s (logged as *Timeout*) |
| ESP32 → server | `GATE:OPEN` / `GATE:CLOSED` | actual gate state (also the acknowledgement of `OPEN` / `CLOSE`) |
| server → ESP32 | `OPEN` / `CLOSE` | manual control |
| server → ESP32 | `STATUS` | send the gate state |
| both | `PING` / `PONG`, `INFO:<text>` | keep-alive / diagnostics |

The server also sends WebSocket ping frames every 10 s and drops a silent device after ~20 s.

REST (all except login need `Authorization: Bearer <token>`):

| Method & path | Description |
|---|---|
| `POST /api/login` | `{username, password}` → `{token}` |
| `POST /api/logout` | end session |
| `GET /api/status` | `{connected, ip, since, gate}` (`gate` is `OPEN`, `CLOSED` or `UNKNOWN`) |
| `GET /api/cards?q=` | list / search cards |
| `POST /api/cards` | `{uid, holder_name, is_authorized}` register |
| `PATCH /api/cards/:id` | `{holder_name?, is_authorized?}` |
| `DELETE /api/cards/:id` | delete card |
| `GET /api/logs?status=&uid=&from=&to=&page=&limit=` | access history |
| `POST /api/gate/open`, `POST /api/gate/close` | manual control; 503 if offline, 504 if not confirmed |

Socket.IO events pushed to the dashboard: `scan`, `gate`, `device`, `cards_changed`.

---

## 10. Troubleshooting

| Problem | Fix |
|---|---|
| `RFID reader NOT found` on the ESP32 | Check SDA→5, SCK→18, MOSI→23, MISO→19, RST→22, 3V3 and GND; soldered header pins. |
| Stuck at `Wi-Fi: retrying` | Wrong SSID / password, or a 5 GHz network. The ESP32 supports 2.4 GHz only. |
| `WebSocket connected` never appears | Wrong `SERVER_HOST`, server not running, or firewall blocking port 3000. Open `http://<laptop-ip>:3000` from a phone on the same Wi-Fi to test. |
| Server: `Rejected connection ... bad or missing device token` | `DEVICE_TOKEN` in `config.h` differs from `.env` (re-upload after changing). |
| Server: `DEVICE_TOKEN is missing...` | Run `npm run device-token` and put the value in `.env`. |
| Servo jitters / ESP32 resets when the gate moves | Use a proper 5 V supply, connect the common GND, add a 470 µF capacitor. |
| Every card is denied with no log entry | ESP32 offline: check the dashboard status and the Serial Monitor. |
| Gate opens the wrong way | Change `ANGLE_OPEN` / `ANGLE_CLOSED` in `esp32_gate.ino`. |
| `npm install` fails building better-sqlite3 | Use Node.js **LTS**; delete `node_modules` and run again. |
| Forgot the admin password | `npm run hash-password -- "new"` and update `.env`. |

---

## Security notes

- Basic MIFARE card UIDs are not secret and can be cloned; this prototype is for education and low-security use.
- The ESP32 connection uses plain `ws://` on the local network with a shared secret. For anything beyond a
  home / lab network put the server behind HTTPS/WSS.
- Credentials live in `.env` and `config.h`, both ignored by git. Change the default admin password.
