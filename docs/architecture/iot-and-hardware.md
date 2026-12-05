# IoT and POS hardware

IoT is built in Phase 6 and the POS hardware foundation in Phase 2 (spec §18). This page fixes the boundaries now so the data model does not need to change later.

## 1. Aquarium devices

```mermaid
flowchart LR
  dev[Device<br/>ESP32, gateway] -- MQTT over TLS,<br/>per-device credentials --> broker[[MQTT broker]]
  broker --> gw[device-gateway]
  gw --> auth{device known,<br/>active, assigned?}
  auth -- no --> drop[drop + security log]
  auth -- yes --> val[validate: schema, units,<br/>physical range, clock skew]
  val --> store[(device_telemetry<br/>partitioned by month)]
  val --> rules[rules engine]
  rules --> confirm{confirmed?<br/>repeat readings or<br/>a second sensor}
  confirm -- yes --> alert[tank_alerts + outbox event]
  alert --> notify[notifications]
  api[api] -- authorized command --> cmd[(device_commands)]
  cmd --> gw -- publish --> broker --> dev
  dev -- ack --> broker --> gw --> cmd
```

### Topics
`abos/{tenant_id}/devices/{device_id}/telemetry`, `.../status`, `.../commands`, `.../commands/ack`. The broker's access rules let a device publish and subscribe only under its own id, so a device cannot impersonate another (spec §17).

### Device identity
- A device is registered in a tenant (or a customer account) and gets its own credential: a username and secret, or a client certificate (open decision D-6). Secrets are stored hashed and can be rotated and revoked.
- `POST /devices/:id/telemetry` (spec §9) exists for HTTP-only gateways and uses the same validation path.

### Readings
- Each reading has parameter, value, unit, the device's timestamp and the time received. Units are converted to one canonical unit per parameter on ingest.
- Readings outside physical possibility (a pH of 19) are rejected as sensor faults, not alerts.
- Calibration records (`device_calibrations`) apply offsets, and a sensor past its calibration due date shows as unverified.
- **Freshness**: a device that stops reporting raises a "no data" alert after a configurable interval. Missing data is never treated as normal.
- High-volume telemetry is partitioned by month and rolled up to hourly and daily aggregates; raw data has its own retention (spec §7).

### Alerts never fire on one reading
A threshold alert needs a breach confirmed by N consecutive readings, or by a second sensor, or by a manual test (spec §12). The tank's effective thresholds come from its stocked species ([domain-model.md](domain-model.md) §8).

### Commands
- A command (light schedule, feeder trigger, pump state) is created through the API by a person with `iot.command.send` for that device. AI cannot create commands (spec §13).
- Each device type declares safe limits (for example heater set point 18–32 °C). Commands outside them are refused in the API, and devices are expected to enforce their own limits too.
- Commands carry an idempotency key and an expiry, wait for an acknowledgment, and are marked `failed` when none arrives.
- Every device keeps a manual override: a local switch wins over the cloud, and the device reports the override.
- Automatic rules that act on equipment (for example a pump turning off when a leak is detected) are configured explicitly by a person, show in the device's settings, and are logged.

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
