# IoT and POS hardware

IoT is built in Phase 6 and the POS hardware foundation in Phase 2 (spec §18). Sensing (devices, credentials, telemetry, calibration, confirmed alerts) was built in Milestone 12a (ADR-041); commands, schedules, the leak rule and firmware versions in Milestone 12b (ADR-042).

## 1. Aquarium devices

```mermaid
flowchart LR
  dev[Device<br/>ESP32, gateway] -- MQTT over TLS,<br/>per-device credentials --> broker[[EMQX]]
  broker -. login and topic checks<br/>over HTTP .-> gw
  dev -. HTTP POST .-> api
  broker --> gw[device-gateway]
  gw --> auth{device known,<br/>active, assigned?}
  auth -- no --> drop[drop + security log]
  auth -- yes --> val[validate: schema, units,<br/>physical range, clock skew]
  val --> store[(device_telemetry<br/>partitioned by month)]
  val --> rules[rules engine]
  rules --> confirm{confirmed?<br/>repeat readings, a second<br/>sensor or a water test}
  confirm -- yes --> alert[device_alerts + outbox event]
  alert --> notify[notifications]
  api[api] -- authorized command --> cmd[(device_commands)]
  cmd --> gw -- publish --> broker --> dev
  dev -- ack --> broker --> gw --> cmd
```

### Topics
`abos/{tenant_id}/devices/{device_id}/telemetry`, `.../status`, `.../commands`, `.../commands/ack`. The broker's access rules let a device publish and subscribe only under its own id, so a device cannot impersonate another (spec §17).

### Device identity
- A device is registered in a tenant and gets its own credential (D-6, ADR-041): its id as username and client id, and a secret stored hashed, rotatable and revocable. EMQX asks the device gateway over HTTP to check every login and every publish or subscribe; anything the gateway does not allow is denied. Client certificates for commercial gateways, and devices owned by customers, come later.
- `POST /devices/:id/telemetry` (spec §9, Basic authentication with the device id and secret) exists for HTTP-only gateways and uses the same validation path (`normalizeTelemetry` in contracts, then `app_device_ingest`).

### Readings
- Each reading has parameter, value, unit, the device's timestamp and the time received. Units are converted to one canonical unit per parameter on ingest.
- Readings outside physical possibility (a pH of 19) are rejected as sensor faults, not alerts.
- Calibration records (`device_calibrations`) apply offsets, and a sensor past its calibration due date shows as unverified.
- **Freshness**: a device that stops reporting raises a "no data" alert after a configurable interval. Missing data is never treated as normal.
- High-volume telemetry is partitioned by month and rolled up to hourly and daily aggregates; raw data has its own retention (spec §7).

### Alerts never fire on one reading
A threshold alert needs a breach confirmed by N consecutive readings (default 3), or by a second sensor on the tank within 15 minutes, or by a person's water test within 120 minutes (spec §12; per-tenant settings). Only fresh readings count: under an hour old and the sensor's newest. The tank's effective thresholds for water metrics are the same as for water tests (species ∩ published water profile, or the tank's override; ADR-030); water level, flow and pump power use per-tank equipment limits. Without a range there is no alert. A cleared alert still waits for a person to resolve it with what was done.

### Commands (Milestone 12b, ADR-042)
- A controller device has **outputs**: lights (on/off, brightness), feeders (dispense portions) and pumps (on/off). Heaters are monitored only. Each output has safety limits inside hard limits: a light's highest brightness, a feeder's portions per feeding and per day (scheduled feedings included), a pump's least time between switches. The database refuses any command outside them, whoever sends it.
- A person sends a command through the API with `iot.command.send` and an idempotency key. AI cannot create commands or rules (spec §13).
- MQTT devices receive commands on `…/commands` from the gateway and answer on `…/commands/ack`; HTTP devices poll `GET /devices/:id/commands/pending` and answer `POST /devices/:id/commands/:commandId/ack`. A command with no answer within 30 seconds is marked `failed`; one never collected expires. A newer command for the same output replaces an unsent one.
- A local switch wins over the cloud: while the device reports an override for an output, ABOS sends no person's command to it.
- **Schedules** (light times, feedings) are sent as a versioned configuration and run on the device, so they continue without a connection. The device acknowledges each version; screens show the version it runs.
- The one **automatic action** is a confirmed leak switching off the tank's pumps, when a person has turned the leak rule on for that tank. If the switch-off fails, the people who handle alerts are emailed. Nothing is switched on automatically.
- **Firmware:** the version each device reports is kept as history and compared with the version approved for its manufacturer and model. ABOS does not install firmware.

## 2. POS hardware

| Peripheral | Route |
|---|---|
| USB or Bluetooth barcode scanner (keyboard wedge) | Plain keyboard input in the browser; no driver |
| Camera barcode scanning | Mobile apps and browser camera API |
| Receipt printer (ESC/POS) | WebUSB or WebSerial in Chrome; otherwise the hardware bridge |
| Cash drawer | Kicked through the receipt printer's drawer port |
| Label printer | Hardware bridge (vendor drivers) |
| Weighing scale | WebSerial, or the hardware bridge |

The **hardware bridge** (`apps/hardware-bridge`) is a small local agent installed at the till. It listens only on `127.0.0.1`, pairs with the POS once through a code shown on screen, and accepts signed print and drawer jobs (spec §12, ADR-011). It is a Node service with no dependencies and a Windows tray icon (D-4b, built in Milestone 4b, ADR-023): it listens on port 57700, answers only configured web origins, pairs with a six-digit code shown in the tray, and accepts HMAC-signed print and drawer jobs for printers on a raw TCP port, Windows shared printers or a device path. Its configuration is `%APPDATA%abos-hardware-bridgeconfig.json` (allowed origins and printers). Label printers that need vendor drivers print through a Windows share in raw mode; scales stay on WebSerial.

## 3. Philippine receipt requirements

POS output must meet BIR rules (ADR-012, open decision D-4):

- Sequential, non-resettable invoice numbers per terminal, with blocks allocated in advance for offline use.
- Sales invoice format with the registered business details, TIN, VAT breakdown (VATable, VAT-exempt, zero-rated, VAT amount), and senior citizen and PWD discounts where they apply.
- X-reading and Z-reading (end-of-day) reports, an accumulated grand total that never resets, and an electronic journal.
- Whether ABOS is registered as an accredited POS/CAS or each tenant registers its machines, and how this fits BIR's e-invoicing requirements, needs a decision with a tax adviser before Phase 2 ships.
