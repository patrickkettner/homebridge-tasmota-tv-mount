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
> Because there is no hardware position feedback, the accessory state is optimistic. Over time, or if power is cut during travel, the physical position may drift slightly from the simulated position. Simply sending a full open or full close command will re-sync the system as the physical motor hits its hardware limit switch.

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
      "timeout": 5000,
      "travelDuration": 54
    }
  ]
}
```

### Configuration Options
- \`name\` (string): The name of the accessory as it appears in the Home app.
- \`ip\` (string) **Required**: The static IP address of the Tasmota device (e.g., \`192.168.1.150\`).
- \`binaryMode\` (boolean): If set to `true`, the mount will behave as a binary accessory. Interacting with the slider will immediately snap the position to 100% (Open/Down) or 0% (Closed/Up) and the travel simulation will be bypassed. Defaults to `false`.
- \`travelDuration\` (integer): The time it takes in seconds for the mount to travel fully from 0% to 100%. Defaults to 54 seconds. This is bypassed if `binaryMode` is true.
- \`timeout\` (integer): Number of milliseconds to wait for the HTTP request to connect. Defaults to 5000ms.
