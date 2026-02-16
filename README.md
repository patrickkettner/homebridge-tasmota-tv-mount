# homebridge-tasmota-tv-mount

A custom Homebridge plugin that exposes a Tasmota-controlled motorized TV mount as a **Window Covering** accessory in HomeKit.

This plugin is specifically designed to interface cleanly with the Tasmota HTTP API for single-relay motor controllers, allowing seamless integration with iOS devices and Siri without requiring an MQTT broker.

## How it works

The motorized mount itself operates purely on a binary on/off relay from Tasmota which spins the motor up or down. Because the physical hardware natively lacks position feedback (i.e. it only knows when it hits physical end-stops), this plugin leverages a **Time-Based Position Simulation**.

### Position Simulation Details
- The plugin issues `Power ON` to move the mount down (open = 100%) and `Power OFF` to move the mount up (closed = 0%).
- While the mount is traveling, the plugin calculates its estimated current position based on the configured `travelDuration` and streams this live progress to HomeKit.
- If you interrupt the mount while traveling (e.g. telling it to close while it's halfway open), the plugin accurately recalculates the remaining travel time from its simulated position.

> [!WARNING]
> Because Tasmota motor relays often provide hardware confirmation only in one direction, the plugin handles position tracking with a hybrid approach:
- **Timer-based closing for `Down`/Target=100**: Calculates the position linearly using HomeKit intervals based on your `travelDuration`.
- **Hardware-verified opening for `Up`/Target=0**: The plugin periodically polls `Status 10`. When the physical limit switch is hit (measured by `tuyaHomeKey` matching `tuyaHomeValue`), the plugin instantly stops the timer and snaps the target and current position to `0`.

If the state goes completely out of sync, driving the mount fully to `0%` (Up) forces a hardware calibration lock that aligns HomeKit with truth.

## Installation

This plugin requires **Node.js 20+** and **Homebridge 1.6.0+**.

```bash
npm install -g homebridge-tasmota-tv-mount
```

## Configuration

This plugin supports Homebridge Config UI X for easy setup.

Alternatively, you can manually configure the accessory in your `config.json`:

```json
{
  "accessories": [
    {
      "accessory": "TasmotaTVMount",
      "name": "Living Room TV Mount",
      "ip": "192.168.1.150",
      "openCommand": "TuyaSend4 101,1",
      "closeCommand": "TuyaSend4 101,0",
      "timeout": 5000,
      "travelDuration": 54
    }
  ]
}
```

### Configuration Options
- `name` (string): The name of the accessory as it appears in the Home app.
- `ip` (string) **Required**: The static IP address of the Tasmota device (e.g., `192.168.1.150`).
- `binaryMode` (boolean): If set to `true`, the mount will appear as a standard Window Covering but instantly snap between 0% and 100% on interaction, skipping the timer simulation. Provides immediate physical-toggle feedback in the Home app. Defaults to `false`.
- `travelDuration` (integer): The time it takes in seconds for the mount to travel fully from 0% to 100%. Defaults to 57 seconds.
- `timeout` (integer): Number of milliseconds to wait for the HTTP request to connect. Defaults to 5000ms.
- `tuyaHomeKey` (string): The StatusSNS.TuyaSNS key used to determine if the mount is fully closed (home). Defaults to `DpType4Id101`.
- `tuyaHomeValue` (integer): The value of the tuyaHomeKey that represents the fully closed (home) state. Defaults to `5`.

### Advanced Commands

If you are using direct `TuyaSend` integration rather than basic relays, configure the following:

- `openCommand` (string): Defaults to `Power ON`. Tasmota console command to send when Opening (Down). E.g., `TuyaSend4 101,1`.
- `closeCommand` (string): Defaults to `Power OFF`. Tasmota console command to send when Closing (Up). E.g., `TuyaSend4 101,0`.

> [!NOTE]
> **Interruption Detection with TuyaSend**
> Physical limitations with `TuyaSend` processing imply the motor must be *stopped* before changing direction mid-travel. If the plugin detects that you are using a `TuyaSend*` command and you reverse directions mid-flight, the plugin will automatically fire the command *twice*, internally pausing 200ms to allow the hardware "stop" command to register before re-engaging the new direction.
