# wmbus2mqtt

Reads Wireless M-Bus meters (T1 and C1 at 868.95 MHz) through a USB CC1101 receiver and publishes them to MQTT with Home Assistant discovery. It works like zigbee2mqtt with a Zigbee dongle:

- The receiver firmware only does radio work.
- wmbus2mqtt decodes telegrams with [wmbusmeters](https://github.com/wmbusmeters/wmbusmeters) and runs as a Docker container.

```
ESP32-C6 + CC1101 ──USB──▶ wmbus2mqtt container ──▶ MQTT ──▶ Home Assistant
(esp32-mbus firmware)     (wmbusmeters inside)
```

## Receiver

An ESP32-C6 + CC1101 board running the [esp32-mbus](https://github.com/localserverz/esp32-mbus) firmware. That repository covers the pinout, flashing, and serial line protocol.

Tested with the Sub-GHz 855-925 MHz Bridge (ESP32-C6 + CC1101), available from [Elecram](https://elecram.com/products/esp32-c6-wifi-zigbee-to-855-925mhz-wireless?variant=52605637099853) and [Tindie](https://www.tindie.com/products/elecram/subghz-855925-mhz-bridge-esp32c6-wifizigbee/).

## Run

Multi-architecture images (`linux/amd64` and `linux/arm64`) are published to `ghcr.io/localserverz/wmbus2mqtt`. See [docker/docker-compose.example.yml](docker/docker-compose.example.yml). The web UI is on port 8080.

The image runs as user `node` (uid 1000), and a new named volume is owned by that user. If you set `user:` to another uid, give it write access to the volume first, e.g. `chown -R <uid>:<gid>` on the volume directory.

## Build

```sh
docker build -f docker/Dockerfile -t wmbus2mqtt:local .
```

The build runs the type checks and the test suite, including integration tests against the bundled wmbusmeters binary.

## Configuration

`/app/data/configuration.yaml` is created on first start:

```yaml
serial:
  port: /dev/ttyACM0
mqtt:
  server: mqtt://localhost:1883
  user: wmbus2mqtt        # optional
  password: secret        # optional
  base_topic: wmbus2mqtt
homeassistant:
  enabled: true
  discovery_topic: homeassistant
frontend:
  port: 8080
  auth_token: secret      # optional; requires this token for the web UI and /api/*
meters:
  - id: "12345678"
    name: hca_kitchen
    driver: fhkvdataiii
    key: 00112233445566778899AABBCCDDEEFF   # only for encrypted meters
```

`WMBUS2MQTT_<SECTION>_<KEY>` environment variables override settings, e.g. `WMBUS2MQTT_MQTT_SERVER` or `WMBUS2MQTT_FRONTEND_AUTH_TOKEN`. They are not written to the file.

Other environment variables:
- `WMBUS2MQTT_DATA`: data directory (default `/app/data`).
- `WMBUS2MQTT_LOG_LEVEL`: `debug` or `info` (default `info`).
- `WMBUS2MQTT_WMBUSMETERS`: path to the `wmbusmeters` binary (default `wmbusmeters`).

## Web UI

- **Dashboard:** the data path Receiver → Decoder → MQTT → Home Assistant. Each stage is green only when data passed through it recently; otherwise it says what is wrong.
- **Meters:** configured meters with their current value. A meter turns amber when it has been silent for three of its usual intervals. Click one for its detail page:
  - **About:** header data and reception counts.
  - **State:** the latest reading.
  - **Telegrams:** the last 20 raw telegrams, with `wmbusmeters --analyze`.
  - **Settings:** rename, change the driver or key, or remove the meter.
- **Listen:** every meter heard in the last 24 hours, with manufacturer, type, encryption, the driver wmbusmeters picked, and the decoded value for unencrypted meters. To find your meter among many, type the reading shown on its display; the list narrows to meters with a matching value.
- **Logs:** live log, with a level switch for debug output.
- **Settings:** MQTT, serial port, Home Assistant discovery, and frontend port and auth token, saved to `configuration.yaml` with its comments kept. Settings set by environment variables are read-only.

![Dashboard](docs/screenshots/dashboard.png)

![Dashboard (dark)](docs/screenshots/dashboard-dark.png)

![Listen](docs/screenshots/listen.png)

![Meters](docs/screenshots/meters.png)

![Meter detail](docs/screenshots/meter-detail.png)

To add a meter:
1. On **Listen**, click **Add** next to it.
2. Enter a name and the AES key if the meter is encrypted.
3. Click **Test** to check the key against the last telegram.
4. Click **Add** to save it to `configuration.yaml`. The decoder restarts within a second; the container does not restart.

Removing a meter also deletes its retained MQTT messages and its Home Assistant entities. Renaming one moves them to the new name.

## MQTT topics

| Topic | Payload |
|---|---|
| `wmbus2mqtt/bridge/state` | `online` / `offline` (retained, last will) |
| `wmbus2mqtt/bridge/info` | receiver, firmware, MQTT and decoder status, frame counters (retained) |
| `wmbus2mqtt/<meter name>` | wmbusmeters JSON for the meter, including `rssi_dbm` and `timestamp` (retained) |
| `homeassistant/sensor/wmbus2mqtt_<id>/<field>/config` | discovery, one sensor per field the meter reports |

Discovery is built from the fields in the meter's first decoded telegram:
- Units and device classes come from the wmbusmeters field suffix (`_m3`, `_kwh`, `_c`, …).
- Text fields, RSSI and last-seen are diagnostic entities.

## Development

```sh
npm install
npm test          # wmbusmeters integration tests are skipped when the binary is missing
npm run build
WMBUS2MQTT_DATA=./data npm run dev
```

On Windows, run vitest from a path with an upper-case drive letter (`C:/...`); a lower-case `c:` loads vitest twice and every suite fails.

### Testing on Windows

Docker Desktop can't pass a COM port into a container. Instead, [dev/](dev/) forwards the port over TCP:
- [dev/serial_tcp_bridge.py](dev/serial_tcp_bridge.py) exposes the COM port on `127.0.0.1:7000`.
- [dev/Dockerfile](dev/Dockerfile) adds `socat`, which turns that stream back into `/tmp/ttyACM0` inside the container.
- Mosquitto runs alongside as the broker.

1. Build the image from the repository root:
   ```sh
   docker build -f docker/Dockerfile -t wmbus2mqtt:local .
   ```
2. Start the bridge and keep the terminal open. Nothing else may have the COM port open.
   ```sh
   pip install pyserial
   python dev/serial_tcp_bridge.py COM8 7000
   ```
3. Start the stack in a second terminal:
   ```sh
   docker compose -f dev/compose.yml up -d --build
   ```
4. Use it:
   - Web UI: http://127.0.0.1:8080
   - Logs: `docker compose -f dev/compose.yml logs -f wmbus2mqtt`
   - MQTT: `docker compose -f dev/compose.yml exec mosquitto mosquitto_sub -t 'wmbus2mqtt/#' -t 'homeassistant/#' -v`
5. Stop the stack with `docker compose -f dev/compose.yml down`, then Ctrl+C the bridge. Add `-v` to `down` to also delete the data volume and the meters you added.

After changing server code, repeat steps 1 and 3. Stopping the bridge while the stack runs behaves like unplugging the receiver; the bridge reconnects within a few seconds of restarting.

## Credits

- [wmbusmeters](https://github.com/wmbusmeters/wmbusmeters) for Wireless M-Bus telegram decoding and meter drivers.
- [SzczepanLeon/esphome-components](https://github.com/SzczepanLeon/esphome-components) and [Kustonium/homeassistant-wmbus-mqtt-bridge](https://github.com/Kustonium/homeassistant-wmbus-mqtt-bridge) for prior work on separating CC1101 reception from server-side decoding.

## Licenses

- **wmbus2mqtt:** [GPL-3.0-or-later](LICENSE).
- **wmbusmeters:** the image ships the unmodified binary under GPL-3.0-or-later. Its license and source reference are in `/usr/share/licenses/wmbusmeters/`.
