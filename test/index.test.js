const index = require('../src/index');
const assert = require('assert');

describe('Plugin Entry Point', () => {
  it('should export a function that registers the accessory', () => {
    assert.strictEqual(typeof index, 'function');
    let registeredName = null;
    let registeredClass = null;
    const mockApi = {
      registerAccessory: (pluginName, accessoryName, accessoryClass) => {
        registeredName = accessoryName;
        registeredClass = accessoryClass;
      }
    };
    index(mockApi);
    assert.strictEqual(registeredName, 'TasmotaTVMount');
    assert.strictEqual(typeof registeredClass, 'function');
  });
});
