const { TasmotaTVMount } = require('./accessory');

const PLUGIN_NAME = 'homebridge-tasmota-tv-mount';
const ACCESSORY_NAME = 'TasmotaTVMount';

/**
 * Registers the standalone accessory with Homebridge.
 */
module.exports = (api) => {
  api.registerAccessory(PLUGIN_NAME, ACCESSORY_NAME, TasmotaTVMount);
};
